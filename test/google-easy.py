"""Simple Sheets commands against a pretend spreadsheet: right cells, confirmed writes, safe refusals."""
import re
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop/electron'))
import google_easy as g

SHEET = 'https://docs.google.com/spreadsheets/d/'+'a'*44+'/edit'
rows = [['Tracker'], ['Task ID', 'Owner', 'Status'], ['f06dcd56-aa', 'Sam', '3. Submitted'], ['d7e0ffe4-bb', 'Lee', '3. Submitted'], ['99999999-cc', 'Sam']]
writes, lie = [], []


def done(value):
    return SimpleNamespace(execute=lambda: value)


def place(a1):
    col, row = re.search(r'!([A-Z]+)(\d+)$', a1).groups()
    return int(row)-1, ord(col)-65


class Values:
    def get(self, **_):
        return done({'values': [list(r) for r in rows]})

    def batchUpdate(self, spreadsheetId, body):
        for d in body['data']:
            writes.append(d['range'])
            r, c = place(d['range'])
            rows[r] += ['']*(c+1-len(rows[r]))
            if not lie:
                rows[r][c] = d['values'][0][0]
        return done({})

    def batchGet(self, spreadsheetId, ranges):
        return done({'valueRanges': [{'values': [[rows[place(r)[0]][place(r)[1]]]]} for r in ranges]})


sheets = SimpleNamespace(get=lambda **_: done({'sheets': [{'properties': {'title': 'Tasks'}}]}), values=Values)
api = SimpleNamespace(spreadsheets=lambda: sheets)
run = lambda method, **params: g.run('sheets', method, {'sheet': SHEET, **params}, api)

assert run('read', columns=['Task ID'])['rows'][0] == {'row': 3, 'Task ID': 'f06dcd56-aa'} and run('read')['rows'][2]['Owner'] == 'Sam' and run('read', where={'Owner': 'Lee'})['matches'] == 1 and run('find').get('error')
found = run('find', where={'task id': ['f06dcd56', 'd7e0ffe4']})
assert found['matches'] == 2 and found['rows'][0]['row'] == 3 and found['rows'][1]['Owner'] == 'Lee', found
assert 'matches' in run('set', where={'Owner': 'Sam'}, set={'Status': 'x'}, expect=1) and not writes
assert run('set', set={'Status': 'x'}, expect=5).get('error') and not writes
assert run('set', where={'Task ID': 'nope'}, set={'Status': 'x'}, expect=1)['error'] == 'No row matches.'
assert run('find', where={'Nothing': '1'}).get('error')
changed = run('set', where={'Task ID': ['f06dcd56', 'd7e0ffe4']}, set={'Status': '8. Acceptance 2'}, expect=2)
assert changed['confirmed'] and writes == ["'Tasks'!C3", "'Tasks'!C4"] and rows[2][2] == '8. Acceptance 2', changed
lie.append(1)
assert run('set', where={'Task ID': 'f06dcd56'}, set={'Status': 'z'}, expect=1)['confirmed'] is False
assert g.column_name(0) == 'A' and g.column_name(26) == 'AA' and g.column_name(51) == 'AZ'
rows[:] = [['Full name', 'Score'], [], ['Sara Ashraf Mostafa', '46'], ['Abdallah Ali Nour', '50'], ['Abdallah Ashraf Farouk Ali ', '52'], ['Mohamed Hazem', '56'], ['أحمد خالد', '40']]
score = lambda who: [r['Score'] for r in run('find', where={'Full name': who}).get('rows', [])]
assert score('Abdullah Ashraf Farouk Ali') == ['52'] and score('Abdullah Ashraf') == ['52'] and score('عبدالله اشرف فاروق') == ['52']
assert score('Mohammed Hazem') == ['56'] and score('Ahmed Khaled') == ['40'] and score('Ashraf') == ['46', '52'] and score('Nobody Here') == []
assert run('find', where={'Full name': 'Abdullah Ashraf'})['similar'] is True
assert run('set', where={'Full name': 'Abdullah Ashraf'}, set={'Score': '1'}, expect=1)['error'] == 'No row matches.', 'a write needs the exact value'
print('Easy Sheets commands: rows found by value, wrong counts refused, writes read back.')
