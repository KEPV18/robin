"""Real, disposable Office documents, encrypted retrieval and local multilingual inference."""
from pathlib import Path
from tempfile import TemporaryDirectory
import csv
import os
import shutil
import sys
import uuid
import zipfile
import io

app=Path(os.getenv('ROBIN_TEST_APP',Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(app/'desktop/electron'))
import documents as docs
import library


def rejected(fn):
    try:
        fn()
    except (ValueError, OSError):
        return
    raise AssertionError('expected refusal')


with TemporaryDirectory(prefix='robin-library-') as root:
    base=Path(root).resolve()
    files=base/'Fixtures'
    files.mkdir()
    data=base/'profile'
    modeldir=data/'models/search'
    modeldir.mkdir(parents=True)
    semantic=os.environ.get('ROBIN_TEST_SEMANTIC')=='1'
    if semantic:
        for name in ('model_quantized.onnx','tokenizer.json'):
            src=Path(os.environ['ROBIN_DATA'])/'models/search'/name
            try:os.link(src,modeldir/name)
            except OSError:shutil.copyfile(src,modeldir/name)
    payload=dict(title='Quarterly review', rows=[['Week','Revenue','Region'],['April',250,'London'],['May',315,'London']],
                 paragraphs=['# Travel','The automobile requires maintenance at the garage.','- Check tyre pressure.'],
                 slides=[dict(title='Team',body='Laila owns the new product launch.')])
    for ext in ('.docx','.pptx','.xlsx'):
        file=files/('quarterly'+ext)
        proof=docs.write_new(file,payload)
        assert proof['verified'] and proof['size']>3000
        assert library.run(data,dict(action='verify',destination=str(file),sha256=proof['sha256']))['verified']
        rejected(lambda:docs.write_new(file,payload))
        assert list(docs.sections(ext,file.read_bytes()))
    sheet=(files/'quarterly.xlsx').read_bytes()
    comparison=docs.compare('.xlsx',sheet,'Report','Revenue')
    assert comparison['difference']=='65' and comparison['percent']=='26.00' and comparison['rows']==[2,3]
    assert docs.compare('.csv',b'Amount\n0\n-50\n','','Amount')['percent'] is None
    rejected(lambda:docs.compare('.csv',b'Cost,Cost\n5,1\n6,2\n','','Cost'))
    check=docs.create('.xlsx',dict(title='Literal',rows=[['Test'],['=4+4']]))[0]
    from openpyxl import load_workbook
    assert load_workbook(io.BytesIO(check)).active['A2'].data_type=='s'
    aborted=io.BytesIO()
    with zipfile.ZipFile(aborted,'w') as malicious:
        malicious.writestr('word/vbaProject.bin','dummy')
    rejected(lambda:docs.safe_archive(aborted.getvalue()))
    print('Word, slides, spreadsheet, literal cell, no overwrite, active content and difference checks passed.',flush=True)
    (files/'notes.md').write_text('Oranges and bananas are delicious fruit.\nThe robin is a small bird.',encoding='utf8')
    (files/'private.md').write_text('api_key = example-string',encoding='utf8')
    (files/'passwords.txt').write_text('ignored',encoding='utf8')
    (files/'.hidden').mkdir()
    (files/'.hidden'/'note.txt').write_text('ignored',encoding='utf8')
    outside=base/'not-indexed.txt'
    outside.write_text('top secret sample',encoding='utf8')
    os.link(outside,files/'linked.txt')
    rejected(lambda:library.approved(files,'../not-indexed.txt',True))
    rejected(lambda:library.approved(files,'linked.txt',True))
    grant=dict(id=str(uuid.uuid4()),path=str(files),semantic=semantic)
    def call(action,**params):return library.run(data,dict(action=action,roots=[grant],**params))
    stats=call('refresh')
    assert stats['files']==4,stats
    assert call('refresh')['unchanged']==4
    match=call('search',query='Laila launch')['matches'][0]
    assert match['location']=='Slide 2' and match['name']=='quarterly.pptx',match
    result=call('search',query='315')['matches'][0]
    assert 'row 3' in result['location'] and call('compare',ref=result['ref'],column='Revenue')['new']=='315'
    if semantic:
        hit=call('search',query='My car needs repairs')['matches'][0]
        assert 'automobile' in hit['excerpt'] and hit['semantic'],hit
        print('Semantic match without literal overlap',hit['score'],hit['location'],flush=True)
    assert not any(h['name']=='linked.txt' for h in call('search',query='top secret')['matches'])
    for file in (data/'library'/grant['id']).iterdir():
        raw=file.read_bytes()
        assert all(x not in raw for x in [b'quarterly.xlsx',b'Laila',b'automobile',b'315 London'])
    (files/'quarterly.xlsx').write_bytes(docs.create('.xlsx',{**payload,'rows':[['Revenue'],[1],[2]]})[0])
    rejected(lambda:call('compare',ref=result['ref'],column='Revenue'))
    assert call('watch',ref=result['ref'],column='Revenue')['new']=='2'
    (files/'quarterly.pptx').unlink()
    assert not any('Laila' in h['excerpt'] for h in call('search',query='Laila')['matches'])
    rejected(lambda:call('reveal',ref=match['ref']))
    (files/'notes.md').write_text('New note replaced the previous one.',encoding='utf8')
    assert call('refresh')['removed']==1
    assert all('Oranges' not in h['excerpt'] for h in call('search',query='Oranges')['matches'])
    print('Encrypted indexing, sensitive files, hard links, citations, deleted and changed files passed.')
