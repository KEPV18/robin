"""People from a pretend sheet: the tab of the link, a status far to the right, the right number for each name."""
import sys
from pathlib import Path
from types import SimpleNamespace as N

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop/electron'))
import google_people
import google_easy as g

NUMBERS = {'01012345678': '201012345678', '1000000009': '201000000009', '+20 101 234 5678': '201012345678', '00201012345678': '201012345678',
           '٠١٠١٢٣٤٥٦٧٨': '201012345678', '+966501234567': '966501234567', '0': None, '0101234567': None, '+2010123': None, '': None}
for raw, want in NUMBERS.items():
    assert google_people.phone(raw) == want, (raw, google_people.phone(raw))


def done(value):
    return N(execute=lambda: value)


def row(name, primary, whatsapp, second, status):
    return [name, primary, whatsapp, second, 'Yes', *['']*23, status]


head = row('Full Name', 'Primary Phone Number (for calls)', 'WhatsApp Phone Number', 'Full Name', 'Status')
head[4] = 'Is your WhatsApp number the same as the phone number above?'
book = [head, row('Amr  Ali', '01000000001', '', '', 'Waiting list'), row('', '01000000002', '01000000003', 'Mona Sami', 'waiting list '),
        row('Out', '01000000009', '', '', 'NOT ACTIVE'), row('Bad', '0', '', '', 'Waiting list'), row('Twin', '01000000001', '', '', 'Waiting list'),
        row('Known', '01000000004', '', '', 'Waiting list'), row('Other', '01000000005', '', '', 'Waiting list')]
asked = []


def get_values(spreadsheetId, range):
    asked.append(range)
    return done({'values': book})


tabs = {'sheets': [{'properties': {'title': 'First', 'sheetId': 1}}, {'properties': {'title': 'Responses', 'sheetId': 77}}]}
sheets = N(spreadsheets=lambda: N(get=lambda **_: done(tabs), values=lambda: N(get=get_values)))
LINK = 'https://docs.google.com/spreadsheets/d/'+'a'*44+'/edit?gid=77#gid=77'


result = g.run('people', 'fromSheet', {'sheet': LINK, 'where': {'Status': 'Waiting list'}}, None, lambda: sheets)
assert asked[-1].startswith("'Responses'!"), asked
assert [(p['name'], p['phone']) for p in result['people']] == [('Amr Ali', '201000000001'), ('Mona Sami', '201000000003'), ('Known', '201000000004'),
                                                         ('Other', '201000000005')], result
assert result['people'][1]['other'] == '201000000002' and 'other' not in result['people'][0], result
assert result['matchingRows'] == 6 and [p['row'] for p in result['problems']] == [5, 6], result
assert 'searchedRows' in g.run('people', 'fromSheet', {'sheet': LINK, 'where': {'Status': 'Nobody'}}, None, lambda: sheets)
found = g.run('sheets', 'find', {'sheet': LINK, 'where': {'Status': 'Waiting list'}, 'columns': ['Full Name']}, sheets)
assert found['matches'] == 6 and found['rows'][1] == {'row': 3, 'Full Name': 'Mona Sami'}, found
print('People from a sheet: right tab, hidden status column, bad and repeated numbers reported.')
