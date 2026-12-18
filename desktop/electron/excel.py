"""Read an uploaded Excel file for the sheet preview. Google's Sheets API refuses these files."""
from datetime import datetime, timedelta
import io
import re
from xml.etree import ElementTree
import zipfile

LIMIT = 15_000_000
TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
REL = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'


def _kind(code):
    plain = re.sub(r'"[^"]*"|\\.|\[[^\]]*\]', '', code or '')
    return 'percent' if '%' in plain else 'date' if re.search(r'[ymdhs]', plain, re.I) and plain.lower() != 'general' else ''


def _number(text, kind):
    value = float(text)
    if kind == 'percent':
        return f'{round(value * 100, 2):g}%'
    if kind == 'date' and 0 <= value < 2958466:
        moment = datetime(1899, 12, 30) + timedelta(days=value)
        return moment.strftime('%H:%M' if value < 1 else '%Y-%m-%d' if value == int(value) else '%Y-%m-%d %H:%M')
    return str(int(value)) if value == int(value) and abs(value) < 1e15 else f'{value:.10g}'


def preview(content, gid=None, page=0):
    """``(tabs, chosen tab, first row, rows, more)`` for 50 rows in columns A-Z."""
    with zipfile.ZipFile(io.BytesIO(content)) as book:
        def tree(name):
            # The size after unpacking is checked too: a small file can expand without limit.
            if book.getinfo(name).file_size > 8 * LIMIT:
                raise ValueError('too large')
            root = ElementTree.fromstring(book.read(name))
            for node in root.iter():
                if node.tag.startswith('{http://schemas.openxmlformats.org/spreadsheetml') or 'purl.oclc.org' in node.tag:
                    node.tag = node.tag.split('}')[1]
            return root

        names = set(book.namelist())
        links = {r.get('Id'): r.get('Target') for r in tree('xl/_rels/workbook.xml.rels')}
        sheets = []
        for node in tree('xl/workbook.xml').iter('sheet'):
            target = links.get(node.get(REL) or node.get(REL.replace('schemas.openxmlformats.org', 'purl.oclc.org/ooxml')), '')
            path = target.lstrip('/') if target.startswith('/') else 'xl/' + target
            if path in names and node.get('state') in (None, 'visible'):
                sheets.append((int(node.get('sheetId')), node.get('name'), path))
        # Google numbers the tabs of an uploaded file its own way, so an unknown number means the first tab.
        chosen = next((s for s in sheets if str(s[0]) == str(gid)), sheets[0])
        strings = []
        if 'xl/sharedStrings.xml' in names:
            strings = [''.join(t.text or '' for t in item.iter('t')) for item in tree('xl/sharedStrings.xml').iter('si')]
        kinds = []
        if 'xl/styles.xml' in names:
            styles = tree('xl/styles.xml')
            codes = {int(n.get('numFmtId')): n.get('formatCode') for n in styles.iter('numFmt')}
            built_in = {9: 'percent', 10: 'percent', **{n: 'date' for n in (*range(14, 23), 45, 46, 47)}}
            formats = styles.find('cellXfs')
            for node in (formats if formats is not None else []):
                number = int(node.get('numFmtId') or 0)
                kinds.append(_kind(codes[number]) if number in codes else built_in.get(number, ''))
        start = page * 50 + 1
        rows, more, at = {}, False, 0
        for row in tree(chosen[2]).iter('row'):
            at = int(row.get('r') or at + 1)
            if at < start:
                continue
            if at >= start + 50:
                more = True
                break
            cells, column = {}, 0
            for cell in row.iter('c'):
                letters = re.match(r'[A-Z]+', cell.get('r') or '')
                if letters:
                    column = 0
                    for letter in letters[0]:
                        column = column * 26 + ord(letter) - 64
                else:
                    column += 1
                if column > 26:
                    break
                value, kind = cell.findtext('v') or '', cell.get('t')
                if kind == 's' and value:
                    value = strings[int(value)]
                elif kind == 'inlineStr':
                    value = ''.join(t.text or '' for t in cell.iter('t'))
                elif kind == 'b':
                    value = 'TRUE' if value == '1' else 'FALSE'
                elif kind in (None, 'n') and value:
                    style = int(cell.get('s') or 0)
                    value = _number(value, kinds[style] if style < len(kinds) else '')
                if value:
                    cells[column] = value[:2000]
            if cells:
                rows[at] = [cells.get(i, '') for i in range(1, max(cells) + 1)]
    values = [rows.get(i, []) for i in range(start, max(rows, default=start - 1) + 1)]
    return [(s[0], s[1]) for s in sheets], chosen, start, values, more
