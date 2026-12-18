"""Names and phone numbers of the chosen rows of a sheet, read by code so no digit passes through the model."""
import re

from google_easy import key_of, matches, pick_tab, quote, same


def phone(value):
    """International digits. 01…, 1… and +20… are the same Egyptian number; other countries need + or 00."""
    text = str(value).translate(str.maketrans('٠١٢٣٤٥٦٧٨٩', '0123456789')).strip()
    digits = re.sub(r'\D', '', text)
    if text.startswith('+') or digits.startswith('00'):
        digits = digits.removeprefix('00')
        return digits if re.fullmatch(r'20(1[0125]\d{8})|(?!20)[1-9]\d{8,14}', digits) else None
    found = re.fullmatch(r'(?:20|0)?(1[0125]\d{8})', digits)
    return '20'+found[1] if found else None


def people(params, sheets):
    key = key_of(params.get('sheet'))
    where = params.get('where')
    if not key or not isinstance(where, dict) or not where:
        return {'error': 'params needs sheet (the link) and where, such as {"Status":"Waiting list"}.'}
    tab, names = pick_tab(sheets, key, params)
    if tab is None:
        return {'error': 'No such tab.', 'tabs': names}
    rows = sheets.values().get(spreadsheetId=key, range=quote(tab)+'!A1:AZ5000').execute().get('values', [])
    top = next((i for i, row in enumerate(rows[:15]) if all(sum(same(c, n) for c in row) == 1 for n in where)), None)
    if top is None:
        return {'error': 'These columns were not found once in one header row: '+', '.join(where), 'tab': tab}
    head = rows[top]
    places = {n: next(i for i, c in enumerate(head) if same(c, n)) for n in where}

    def columns(given, pattern):
        if given:
            return [i for n in (given if isinstance(given, list) else [given]) for i, c in enumerate(head) if same(c, n)]
        return [i for i, c in enumerate(head) if re.search(pattern, str(c), re.I) and '?' not in str(c)]
    # A form may hold the same question twice, so the first filled answer counts. WhatsApp comes before other phones.
    name_at = columns(params.get('name'), r'\bname\b|الاسم')
    phone_at = columns(params.get('phone'), r'phone|whats|mobile|رقم|موبايل|واتس')
    if not params.get('phone'):
        phone_at.sort(key=lambda i: not re.search('whats|واتس', head[i], re.I))
    if not name_at or not phone_at:
        return {'error': 'Say which columns hold the name and the phone.', 'columns': [c for c in head if c]}

    chosen, others, problems, total = {}, {}, [], 0
    for line, row in enumerate(rows[top+1:], top+2):
        if not matches(row, where, places):
            continue
        total += 1
        names, numbers = ([str(row[i]).strip() for i in at if i < len(row) and str(row[i]).strip()] for at in (name_at, phone_at))
        name = ' '.join(names[0].split()) if names else ''
        valid = list(dict.fromkeys(phone(v) for v in numbers if phone(v)))
        number = valid[0] if valid else None
        if not name or not number:
            problems.append({'row': line, 'name': name, 'problem': 'no valid phone number: '+', '.join(numbers)[:60] if name else 'no name'})
        elif number not in chosen:
            chosen[number] = name
            if len(valid) > 1:
                others[number] = valid[1]
        elif not same(chosen[number], name):
            problems.append({'row': line, 'name': name, 'problem': 'same number as '+chosen[number]})
    if not total:
        return {'error': 'No row matches.', 'tab': tab, 'searchedRows': len(rows)-top-1}
    return {'tab': tab, 'matchingRows': total, 'people': [{'name': n, 'phone': p, **({'other': others[p]} if p in others else {})} for p, n in chosen.items()], 'problems': problems}
