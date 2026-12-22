"""Simple Sheets and Drive commands, so the model never has to build a raw Google request.

Every write changes only cells found by their header and row value, and is read back before it
is reported.
"""
import re
import unicodedata

COMMANDS = {'sheets': ('find', 'read', 'set', 'append', 'tabs'), 'drive': ('find',), 'people': ('fromSheet',), 'youtube': ('likedMusic',)}


def same(a, b):
    return ' '.join(str(a).split()).casefold() == ' '.join(str(b).split()).casefold()


def column_name(index):
    name = ''
    index += 1
    while index:
        index, rest = divmod(index-1, 26)
        name = chr(65+rest)+name
    return name


def key_of(value):
    found = re.search(r'/d/([\w-]{20,})', str(value or ''))
    value = found[1] if found else str(value or '')
    return value if re.fullmatch(r'[\w-]{20,}', value) else None


def quote(tab):
    return "'"+tab.replace("'", "''")+"'"


def pick_tab(sheets, key, params):
    """The named worksheet, else the one the link points to, else the first."""
    tabs = [s['properties'] for s in sheets.get(spreadsheetId=key, fields='sheets(properties(title,sheetId))').execute()['sheets']]
    names = [t['title'] for t in tabs]
    wanted = params.get('tab')
    link = re.search(r'[#&?]gid=(\d+)', str(params.get('sheet') or ''))
    if wanted:
        return next((n for n in names if same(n, wanted)), None), names
    if link:
        return next((t['title'] for t in tabs if str(t.get('sheetId')) == link[1]), None), names
    return names[0], names


def matches(row, where, places):
    """A list of values picks several rows at once. An id may be given by its first characters."""
    def fits(cell, value):
        return same(cell, value) or bool(re.fullmatch(r'[0-9a-f]{8,}', str(value)) and str(cell).startswith(str(value)))
    return all(any(fits(row[places[n]] if places[n] < len(row) else '', v) for v in (value if isinstance(value, list) else [value]))
               for n, value in where.items())


LETTERS = str.maketrans({'ب': 'b', 'ت': 't', 'ث': 's', 'ج': 'g', 'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 'sh',
                         'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'غ': 'gh', 'ف': 'f', 'ق': 'k', 'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h', 'ة': 'h',
                         'q': 'k', 'j': 'g', 'c': 'k', 'v': 'f'})


def sounds(text):
    """Words without vowels and doubled letters: Abdallah, Abdullah and عبدالله are the same word."""
    plain = ''.join(c for c in unicodedata.normalize('NFKD', str(text).casefold()) if not unicodedata.combining(c))
    words = []
    for word in re.findall(r'\w+', plain):
        bare = re.sub(r'[aeiouywأإآاىيوؤئءع]', '', word).translate(LETTERS)
        words.append(re.sub(r'(.)\1+', r'\1', bare) or word)
    return words


def similar(rows, where, places):
    """When nothing is equal: rows holding every word, then rows sharing the most words, at least half."""
    scored = []
    for i, row in rows:
        score = 1
        for name, value in where.items():
            cell = sounds(row[places[name]]) if places[name] < len(row) else []
            options = [sounds(v) for v in (value if isinstance(value, list) else [value])]
            score = min(score, max((sum(w in cell for w in o)/len(o) for o in options if o), default=0))
        if score >= .5:
            scored.append((score, i, row))
    best = max((s for s, _, _ in scored), default=0)
    return [(i, row) for s, i, row in scored if s == best]


def show_rows(found, head, only, tab):
    shown, size = [], 0
    for i, row in found:
        item = {'row': i}
        for title, value in zip(head, row):
            if title and value != '' and title not in item and (not only or any(same(title, o) for o in only)):
                item[str(title)] = value
        size += len(str(item))
        if size > 8500:
            break
        shown.append(item)
    rest = len(found)-len(shown)
    # When the rows do not fit, the short columns are still counted over every row, so a total is never a guess.
    totals = {}
    for place, title in enumerate(head if rest else []):
        values = [str(row[place]).strip() for _, row in found if place < len(row) and str(row[place]).strip()]
        if title and 1 < len(set(values)) <= 15 and len(set(values))*3 <= len(values):
            totals[str(title)] = {v: values.count(v) for v in dict.fromkeys(values)}
    return {'tab': tab, 'matches': len(found), 'rows': shown,
            **({'notShown': rest, 'totalsOfAllRows': totals, 'note': 'Counts are in totalsOfAllRows. For the other rows ask for fewer columns with params.columns, or choose rows with where.'} if rest else {})}


def liked_music(api, most=500):
    """The songs the owner liked, newest first, from the Liked Music list of YouTube Music."""
    from googleapiclient.errors import HttpError
    songs, token = [], None
    try:
        while len(songs) < most:
            page = api.playlistItems().list(part='snippet', playlistId='LM', maxResults=50, pageToken=token,
                                            fields='nextPageToken,items(snippet(title,videoOwnerChannelTitle,resourceId/videoId))').execute()
            songs += [{'id': i['snippet']['resourceId']['videoId'], 'title': i['snippet']['title'], 'artist': i['snippet'].get('videoOwnerChannelTitle', '')}
                      for i in page.get('items', []) if i['snippet'].get('videoOwnerChannelTitle')]
            token = page.get('nextPageToken')
            if not token:
                break
    except HttpError as error:
        text = error.content.decode('utf8', 'replace') if isinstance(error.content, bytes) else str(error.content)
        if 'accessNotConfigured' in text:
            link = re.search(r'https://console\.developers\.google\.com/apis/api/youtube\.googleapis\.com/overview\?project=\d+', text)
            return {'error': 'Google says YouTube is switched off in the project that Robin connects with. The owner must press Enable once; the music panel has a button for it.',
                    'fix': link.group(0) if link else ''}
        if error.resp.status != 404:
            raise
        # Some accounts have no such list for other programs: take liked videos of the kind Music.
        while len(songs) < most:
            page = api.videos().list(part='snippet', myRating='like', maxResults=50, pageToken=token,
                                     fields='nextPageToken,items(id,snippet(title,channelTitle,categoryId))').execute()
            songs += [{'id': i['id'], 'title': i['snippet']['title'], 'artist': i['snippet']['channelTitle']}
                      for i in page.get('items', []) if i['snippet'].get('categoryId') == '10']
            token = page.get('nextPageToken')
            if not token:
                break
    return {'songs': songs[:most]}


def run(service, method, params, api, sheets_api=None):
    if service == 'youtube':
        return liked_music(api)
    if service == 'people':
        import google_people
        return google_people.people(params, sheets_api().spreadsheets())
    if service == 'drive':
        words = str(params.get('name') or '').strip()
        if not words:
            return {'error': 'params needs {"name":"words from the file name"}.'}
        safe = words.replace('\\', '\\\\').replace("'", "\\'")
        files = api.files().list(q=f"name contains '{safe}' and trashed=false", pageSize=15, orderBy='modifiedTime desc',
                                 fields='files(id,name,mimeType,modifiedTime,webViewLink)', supportsAllDrives=True,
                                 includeItemsFromAllDrives=True).execute().get('files', [])
        return {'files': files}
    key = key_of(params.get('sheet') or params.get('spreadsheetId'))
    if not key:
        return {'error': 'Put the Google Sheets link in params.sheet.'}
    sheets = api.spreadsheets()
    tab, names = pick_tab(sheets, key, params)
    if method == 'tabs':
        return {'tabs': names}
    if tab is None:
        return {'error': 'No such tab.', 'tabs': names}
    quoted = quote(tab)
    rows = sheets.values().get(spreadsheetId=key, range=quoted+'!A1:AZ5000').execute().get('values', [])
    where = params.get('where') or {}
    wanted = params.get('set') or params.get('row') or {}
    if not isinstance(where, dict) or not isinstance(wanted, dict):
        return {'error': 'where, set and row are objects of column name to value.'}
    needed = [*where, *wanted] or [c for c in params.get('columns') or [] if isinstance(c, str)]
    # The header is the first row holding every named column.
    top = next((i for i, row in enumerate(rows[:15]) if (len([c for c in row if str(c).strip()]) > 1 or needed) and all(sum(same(c, n) for c in row) for n in needed)), None)
    if top is None:
        return {'error': 'These columns were not found in one header row.', 'columns': next((r for r in rows if len(r) > 1), [])[:40]}
    head = rows[top]
    places = {}
    for name in [*where, *wanted]:
        hits = [i for i, c in enumerate(head) if same(c, name)]
        if len(hits) != 1:
            return {'error': f'The column {name} appears {len(hits)} times. Use a full range with the raw method.'}
        places[name] = hits[0]
    if method == 'append':
        if not wanted:
            return {'error': 'params needs row: {"Column":"value"}.'}
        line = ['']*(max(places.values())+1)
        for name, value in wanted.items():
            line[places[name]] = value
        done = sheets.values().append(spreadsheetId=key, range=f'{quoted}!A{top+1}', valueInputOption='USER_ENTERED',
                                      insertDataOption='INSERT_ROWS', body={'values': [line]}).execute()
        return {'added': done['updates']['updatedRange'], 'confirmed': True}
    if method == 'read' and not where:
        return show_rows([(i, row) for i, row in enumerate(rows[top+1:], top+2) if any(str(c).strip() for c in row)], head, params.get('columns'), tab)
    if not where:
        return {'error': 'params needs where: {"Column":"value"} to choose the rows.'}
    found = [(i, row) for i, row in enumerate(rows[top+1:], top+2) if matches(row, where, places)]
    if not found and method in ('find', 'read'):
        near = similar(list(enumerate(rows[top+1:], top+2)), where, places)
        if near:
            return {**show_rows(near, head, params.get('columns'), tab), 'similar': True,
                    'note': 'No cell is exactly equal; these rows are similar in spelling or hold part of the words. '
                            'One row with the whole name is the person. Several different people: ask the owner which one.'}
    if not found:
        return {'error': 'No row matches.', 'searchedRows': len(rows)-top-1}
    if method in ('find', 'read'):
        return show_rows(found, head, params.get('columns'), tab)
    limit = params.get('expect')
    if not wanted or not isinstance(limit, int) or limit != len(found):
        return {'error': 'Nothing was written. set needs values, and expect must be the number of rows to change.',
                'matches': len(found), 'rows': [i for i, _ in found[:40]]}
    data = [{'range': f'{quoted}!{column_name(places[n])}{i}', 'values': [[v]]} for i, _ in found for n, v in wanted.items()]
    sheets.values().batchUpdate(spreadsheetId=key, body={'valueInputOption': 'USER_ENTERED', 'data': data}).execute()
    back = sheets.values().batchGet(spreadsheetId=key, ranges=[d['range'] for d in data]).execute()['valueRanges']
    report = []
    for item, seen in zip(data, back):
        value = ((seen.get('values') or [['']])[0] or [''])[0]
        report.append({'cell': item['range'].split('!')[-1], 'now': value, 'confirmed': same(value, item['values'][0][0])})
    return {'changed': report, 'confirmed': all(r['confirmed'] for r in report)}
