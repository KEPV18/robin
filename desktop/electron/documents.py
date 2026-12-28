"""Read document text, create new Office files and verify the result without launching Office."""
import csv
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from io import BytesIO, StringIO
import math
import os
from pathlib import Path
import re
import zipfile


MAX_BYTES = 12 * 1024**2
MAX_TEXT = 160000
MAX_ROWS = 4000
SECRET = re.compile(r'(?:-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|(?:password|api[_-]?key|access[_-]?token|'
                    r'client[_-]?secret|authorization)\s*["\x27]?\s*[:=]\s*\S|(?:gh[pousr]_|sk-(?:proj-)?)[a-z0-9_-]{16,})', re.I)


def safe_archive(data):
    # Refuse macros, embedded objects and disproportionate archives before using an OOXML library.
    with zipfile.ZipFile(BytesIO(data)) as archive:
        items = archive.infolist()
        if len(items) > 2500 or sum(i.file_size for i in items) > 48 * 1024**2:
            raise ValueError('Document expands beyond the safe size limit.')
        for item in items:
            name = item.filename.lower()
            if (item.flag_bits & 1 or name.startswith(('/', '\\')) or '..' in name.split('/') or
                    (name.endswith('.bin') and not re.fullmatch(r'(?:ppt|xl|word)/printersettings/printersettings[0-9]+\.bin', name)) or
                    name.endswith(('.exe', '.dll', '.vba')) or
                    '/embeddings/' in name or '/externallinks/' in name or '/activex/' in name or
                    item.file_size > 24 * 1024**2 or item.file_size > 500 * max(1, item.compress_size)):
                raise ValueError('This file contains active data or an unsupported attachment.')
            if name.endswith(('.xml', '.rels')):
                xml = archive.read(item)
                if b'<!ENTITY' in xml or b'<!DOCTYPE' in xml:
                    raise ValueError('Unsupported document markup.')


def plain(data):
    if data.startswith((b'\xff\xfe', b'\xfe\xff')):
        return data.decode('utf-16')
    if b'\0' in data:
        raise ValueError('Unsupported text file.')
    return data.decode('utf-8-sig')


def as_text(value):
    return str(value).strip()[:2000] if value is not None else ''


def table_rows(ext, data):
    if ext == '.xlsx':
        from openpyxl import load_workbook
        safe_archive(data)
        book = load_workbook(BytesIO(data), read_only=True, data_only=True, keep_links=False)
        try:
            for sheet in book.worksheets[:20]:
                if sheet.sheet_state != 'visible':
                    continue
                # Broken worksheet dimensions must not allocate rows or columns without bound.
                for index, values in enumerate(sheet.iter_rows(max_row=min(sheet.max_row or MAX_ROWS, MAX_ROWS),
                                                              max_col=min(80, sheet.max_column or 80),
                                                              values_only=True), 1):
                    yield sheet.title, index, list(values)
        finally:
            book.close()
    else:
        reader = csv.reader(StringIO(plain(data)), delimiter='\t' if ext == '.tsv' else ',')
        for index, values in enumerate(reader, 1):
            if index > MAX_ROWS:
                break
            yield 'Table', index, values[:80]


def sections(ext, data):
    if len(data) > MAX_BYTES:
        raise ValueError('The file exceeds 12 MB.')
    if ext in ('.txt', '.md', '.rst'):
        for n, line in enumerate(plain(data).splitlines(), 1):
            yield f'Line {n}', line
    elif ext in ('.csv', '.tsv', '.xlsx'):
        headers = {}
        for sheet, n, values in table_rows(ext, data):
            fields = [as_text(v) for v in values]
            if not any(fields):
                continue
            if sheet not in headers:
                headers[sheet] = fields
                line = ' | '.join(v for v in fields if v)
            else:
                names = headers[sheet]
                line = ' | '.join((names[i] + ' = ' if i < len(names) and names[i] else '') + v
                                  for i, v in enumerate(fields) if v)
            yield f'{sheet} · row {n}', line
    elif ext == '.docx':
        from docx import Document
        safe_archive(data)
        doc = Document(BytesIO(data))
        for n, p in enumerate(doc.paragraphs, 1):
            yield f'Paragraph {n}', p.text
        for n, table in enumerate(doc.tables[:50], 1):
            for row, values in enumerate(table.rows, 1):
                if row > MAX_ROWS:
                    break
                yield f'Table {n} · row {row}', ' | '.join(cell.text for cell in values.cells[:50])
    elif ext == '.pptx':
        from pptx import Presentation
        safe_archive(data)
        for n, slide in enumerate(Presentation(BytesIO(data)).slides, 1):
            if n > 300:
                break
            if slide._element.get('show') in ('0', 'false'):
                continue
            for shape in slide.shapes:
                if shape.has_text_frame:
                    yield f'Slide {n}', shape.text
                elif shape.has_table:
                    for row in shape.table.rows:
                        yield f'Slide {n}', ' | '.join(cell.text for cell in row.cells)
    elif ext == '.pdf':
        from pypdf import PdfReader
        pdf = PdfReader(BytesIO(data), strict=True)
        if pdf.is_encrypted:
            raise ValueError('Protected PDF.')
        for n, page in enumerate(pdf.pages, 1):
            if n > 200:
                break
            yield f'Page {n}', page.extract_text() or ''
    else:
        raise ValueError('Unsupported file type.')


def chunks(ext, data, maximum=60):
    """Keep citations on every passage. Do not index a file containing credential-like text."""
    parts = []
    length = 0
    for label, text in sections(ext, data):
        line = ' '.join(text.split())
        if not line:
            continue
        if SECRET.search(line):
            raise ValueError('Potentially sensitive content.')
        if len(parts) < maximum and length < MAX_TEXT:
            for i in range(0, min(len(line), MAX_TEXT), 430):
                if len(parts) >= maximum:
                    break
                parts.append([label, line[i:i+430]])
        length += len(line)
        if length >= MAX_TEXT:
            break
    return parts


def number(value):
    if isinstance(value, bool) or value is None:
        return None
    raw = str(value).strip()
    if not re.fullmatch(r'[-+]?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]{1,8})?', raw) or len(raw) > 24:
        return None
    try:
        return Decimal(raw.replace(',', ''))
    except InvalidOperation:
        return None


def compare(ext, data, sheet, column):
    if ext not in ('.csv', '.tsv', '.xlsx') or not column:
        raise ValueError('Choose a numeric column in a spreadsheet.')
    previous = latest = None
    index = None
    table = sheet
    for name, row, values in table_rows(ext, data):
        if table and table != name:
            continue
        if index is None:
            choices = [i for i, cell in enumerate(values) if as_text(cell).casefold() == column.casefold()]
            if len(choices) > 1:
                raise ValueError('The column header is ambiguous.')
            if choices:
                index, table = choices[0], name
            continue
        if index < len(values) and (value := number(values[index])) is not None:
            previous, latest = latest, (row, value)
    if previous is None:
        raise ValueError('No matching column with two numeric results in the first 4,000 rows.')
    delta = latest[1]-previous[1]
    percent = None if previous[1] == 0 else round(100*delta/abs(previous[1]), 2)
    return dict(sheet=table, column=column, rows=[previous[0], latest[0]], old=str(previous[1]),
                new=str(latest[1]), difference=str(delta), percent=str(percent) if percent is not None else None)


def create(ext, payload):
    """Only literal cells and text. Never embed scripts, formulas, images, links or remote templates."""
    if ext not in ('.xlsx', '.docx', '.pptx') or not isinstance(payload, dict):
        raise ValueError('Choose Word, Excel or PowerPoint.')
    title = as_text(payload.get('title'))[:150]
    if not title:
        raise ValueError('Add a title.')
    result = BytesIO()
    if ext == '.xlsx':
        from openpyxl import Workbook
        from openpyxl.styles import PatternFill, Font, Alignment
        from openpyxl.utils import get_column_letter
        rows = payload.get('rows')
        if not isinstance(rows, list) or not rows or len(rows) > 1000:
            raise ValueError('Provide one header and up to 999 rows.')
        book = Workbook()
        tab = book.active
        tab.title = 'Report'
        widths = {}
        for n, row in enumerate(rows, 1):
            if not isinstance(row, list) or not 1 <= len(row) <= 50:
                raise ValueError('Use 1 to 50 columns.')
            for i, value in enumerate(row, 1):
                if not isinstance(value, (str, int, float, type(None))) or (type(value) is float and not math.isfinite(value)):
                    raise ValueError('Only text and numbers are supported.')
                cell = tab.cell(n, i)
                if isinstance(value, str):
                    cell.value = value[:2000]
                    cell.data_type = 's'
                else:
                    cell.value = value
                if n == 1:
                    cell.fill = PatternFill('solid', fgColor='163845')
                    cell.font = Font(bold=True, color='FFFFFF')
                elif n % 2:
                    cell.fill = PatternFill('solid', fgColor='EAF5F4')
                cell.alignment = Alignment(vertical='center', wrap_text=True)
                widths[i] = min(54, max(widths.get(i, 14), len(as_text(value))+4))
        for i, width in widths.items():
            tab.column_dimensions[get_column_letter(i)].width = width
        tab.row_dimensions[1].height = 26
        tab.freeze_panes = 'A2'
        tab.auto_filter.ref = tab.dimensions
        book.properties.title = title
        book.save(result)
        expected = next((as_text(cell) for cell in rows[0] if as_text(cell)), '')
        if not expected:
            raise ValueError('Give the sheet column headings.')
    elif ext == '.docx':
        from docx import Document
        from docx.shared import Pt, RGBColor
        doc = Document()
        doc.core_properties.title = title
        doc.core_properties.author = 'Robin'
        doc.add_heading(title, 0)
        doc.styles['Normal'].font.size = Pt(11)
        doc.styles['Heading 1'].font.color.rgb = RGBColor.from_string('146F70')
        paragraphs = payload.get('paragraphs')
        if not isinstance(paragraphs, list) or not paragraphs or len(paragraphs) > 300:
            raise ValueError('Provide 1 to 300 paragraphs.')
        for raw in paragraphs:
            line = as_text(raw)
            if line.startswith('# '):
                doc.add_heading(line[2:], 1)
            elif line.startswith('- '):
                doc.add_paragraph(line[2:], 'List Bullet')
            else:
                doc.add_paragraph(line)
        doc.save(result)
        expected = title
    else:
        from pptx import Presentation
        from pptx.dml.color import RGBColor
        from pptx.util import Inches, Pt
        deck = Presentation()
        deck.slide_width, deck.slide_height = Inches(13.333), Inches(7.5)
        deck.core_properties.title, deck.core_properties.author = title, 'Robin'
        slides = payload.get('slides')
        if not isinstance(slides, list) or not slides or len(slides) > 35:
            raise ValueError('Provide 1 to 35 slides.')
        for n, item in enumerate([dict(title=title, body='')]+slides):
            if not isinstance(item, dict) or not as_text(item.get('title')):
                raise ValueError('Each slide needs a title.')
            label, body = as_text(item.get('title')), as_text(item.get('body'))
            if len(label) > 95 or len(body) > 425 or len(body.splitlines()) > 8:
                raise ValueError('Shorten each title to 95 characters and the body to 425 characters in 8 lines.')
            page = deck.slides.add_slide(deck.slide_layouts[6])
            bg = page.background.fill
            bg.solid()
            bg.fore_color.rgb = RGBColor.from_string('102834' if n == 0 else 'F5FAFA')
            def block(x, y, w, h, line, size, colour, bold=False):
                box = page.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
                frame = box.text_frame
                frame.word_wrap = True
                frame.text = line
                for paragraph in frame.paragraphs:
                    paragraph.font.name = 'Aptos'
                    paragraph.font.size = Pt(size)
                    paragraph.font.bold = bold
                    paragraph.font.color.rgb = RGBColor.from_string(colour)
                    paragraph.space_after = Pt(8)
            block(.8, 2.4 if not n else .78, 11.7, 2.8 if not n else 1.6, label,
                  40 if not n else 30, 'FFFFFF' if not n else '102834', True)
            if n:
                block(.85, 2.42, 11.4, 4.4, body, 17 if len(body)>260 else 21, '244557')
                block(.85, .36, 11, .35, f'{n:02d}    /    {len(slides):02d}', 12, '147578', True)
        deck.save(result)
        expected = title
    data = result.getvalue()
    verify(ext, data, expected)
    return data, expected


def verify(ext, data, expected):
    line = next((text for _, text in sections(ext, data) if text.strip()), '')
    if expected not in line:
        raise ValueError('Document verification failed.')


def write_new(destination, payload):
    file = Path(destination)
    ext = file.suffix.lower()
    data, expected = create(ext, payload)
    # Open exclusively so a save dialog can never silently replace an existing file.
    with file.open('xb') as out:
        out.write(data)
        out.flush()
        os.fsync(out.fileno())
    with file.open('rb') as src:
        stored = src.read(MAX_BYTES+1)
    if stored != data:
        raise ValueError('The file changed during verification.')
    verify(ext, stored, expected)
    return dict(name=file.name, size=len(data), sha256=sha256(stored).hexdigest(), verified=True)
