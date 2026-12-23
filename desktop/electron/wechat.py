"""The owner's own WeChat window, read and used through the desktop accessibility bus.
One request on stdin, one JSON answer on stdout. Clicks go to that window alone: the mouse and the keyboard focus stay with the owner.
Nothing is read from WeChat's files."""
import ctypes as C
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import unicodedata

import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi  # noqa: E402

SCREEN = Atspi.CoordType.SCREEN
APP = Path.home() / 'Applications' / 'WeChat.AppImage'


class Problem(Exception):
    pass


def flat(text):
    return re.sub(r'\s+', ' ', re.sub('[​-‏‪-‮⁦-⁩￼]', '', text or '')).strip()


def key(text):
    return unicodedata.normalize('NFKC', flat(text)).casefold()


# ---- The window, by X events.
class Event(C.Structure):
    _fields_ = [('type', C.c_int), ('serial', C.c_ulong), ('sent', C.c_int), ('display', C.c_void_p), ('window', C.c_ulong),
                ('root', C.c_ulong), ('child', C.c_ulong), ('time', C.c_ulong), ('x', C.c_int), ('y', C.c_int), ('rx', C.c_int),
                ('ry', C.c_int), ('state', C.c_uint), ('detail', C.c_uint), ('same', C.c_int)]


class Message(C.Structure):
    _fields_ = [('type', C.c_int), ('serial', C.c_ulong), ('sent', C.c_int), ('display', C.c_void_p), ('window', C.c_ulong),
                ('kind', C.c_ulong), ('format', C.c_int), ('data', C.c_long * 5)]


class Any(C.Union):
    _fields_ = [('e', Event), ('m', Message), ('pad', C.c_long * 24)]


class Window:
    def __init__(self):
        x = self.x = C.CDLL('libX11.so.6')
        for name, kind in (('XOpenDisplay', C.c_void_p), ('XDefaultRootWindow', C.c_ulong), ('XStringToKeysym', C.c_ulong),
                           ('XKeysymToKeycode', C.c_ubyte)):
            getattr(x, name).restype = kind
        x.XOpenDisplay.argtypes = [C.c_char_p]
        x.XInternAtom.restype = C.c_ulong
        self.d = C.c_void_p(x.XOpenDisplay(None))
        self.root = x.XDefaultRootWindow(self.d)

    def all(self):
        """WeChat's windows with their size in pixels."""
        found = []
        listed = subprocess.run(['xprop', '-root', '_NET_CLIENT_LIST'], capture_output=True, text=True).stdout
        for one in re.findall(r'0x[0-9a-f]+', listed):
            if 'wechat' in subprocess.run(['xprop', '-id', one, 'WM_CLASS'], capture_output=True, text=True).stdout.lower():
                w, root, n = int(one, 16), C.c_ulong(), [C.c_uint() for _ in range(6)]
                self.x.XGetGeometry(self.d, C.c_ulong(w), C.byref(root), *[C.byref(v) for v in n])
                found.append((w, n[2].value, n[3].value))
        return found

    def send(self, window, kind, mask, x=0, y=0, detail=0, state=0):
        any_ = Any()
        any_.e = Event(kind, 0, 1, self.d, window, self.root, 0, int(time.monotonic() * 1000) & 0xffffffff, x, y, x, y, state, detail, 1)
        self.x.XSendEvent(self.d, C.c_ulong(window), 0, C.c_long(mask), C.byref(any_))
        self.x.XFlush(self.d)
        time.sleep(.03)

    def click(self, window, x, y):
        self.send(window, 6, 64, x, y)
        self.send(window, 4, 4, x, y, 1)
        self.send(window, 5, 8, x, y, 1, 256)

    def key(self, window, name):
        code = self.x.XKeysymToKeycode(self.d, C.c_ulong(self.x.XStringToKeysym(name.encode())))
        self.send(window, 2, 1, detail=code)
        self.send(window, 3, 2, detail=code)

    def close(self, window):
        """As the owner's X button does it: WeChat goes back to the tray and keeps running."""
        atom = lambda name: self.x.XInternAtom(self.d, name, 0)
        any_ = Any()
        any_.m = Message(33, 0, 1, self.d, window, atom(b'WM_PROTOCOLS'), 32, (C.c_long * 5)(atom(b'WM_DELETE_WINDOW'), 0, 0, 0, 0))
        self.x.XSendEvent(self.d, C.c_ulong(window), 0, C.c_long(0), C.byref(any_))
        self.x.XFlush(self.d)


# ---- What is on it.
def walk(node):
    yield node
    for i in range(node.get_child_count()):
        child = node.get_child_at_index(i)
        if child:
            yield from walk(child)


def shown(node):
    return node.get_extents(SCREEN).width > 0


class WeChat:
    pressed = False  # Send was pressed: from here on nobody may say that nothing went out
    signed = False

    def __init__(self):
        self.window = Window()

    def app(self):
        Atspi.init()
        desk = Atspi.get_desktop(0)
        for i in range(desk.get_child_count()):
            one = desk.get_child_at_index(i)
            if one and one.get_name() == 'wechat':
                return one
        return None

    def frames(self):
        app = self.app()
        return [f for f in (app.get_child_at_index(i) for i in range(app.get_child_count())) if f and shown(f)] if app else []

    def find(self, role, name=None, within=None, visible=True):
        for frame in [within] if within else self.frames():
            for node in walk(frame):
                if node.get_role_name() == role and (name is None or node.get_name() == name) and (not visible or shown(node)):
                    return node
        return None

    def wait(self, test, seconds=8):
        end = time.monotonic() + seconds
        while True:
            try:
                got = test()
            except Exception:
                got = None  # the tree changed while it was read
            if got or time.monotonic() > end:
                return got
            time.sleep(.25)

    def place(self, node):
        """The X window of a part, how much the screen scales it, and where the window starts."""
        frame = node
        while frame.get_parent() and frame.get_parent().get_role_name() != 'application':
            frame = frame.get_parent()
        f = frame.get_extents(SCREEN)
        # The screen may be scaled; the window's real size against its described size tells by how much.
        target = min(self.window.all(), key=lambda w: abs(w[1] / w[2] - f.width / f.height) * 1000 + (w[1] < f.width) * 1e6, default=None)
        if not target:
            raise Problem('The WeChat window was not found.')
        return target[0], target[1] / f.width, f

    def press(self, node):
        window, scale, f = self.place(node)
        r = node.get_extents(SCREEN)
        self.window.click(window, round((r.x - f.x + r.width / 2) * scale), round((r.y - f.y + r.height / 2) * scale))

    # ---- Ready: running, readable and signed in.
    def ready(self):
        running = subprocess.run(['pgrep', '-x', 'wechat'], capture_output=True, text=True).stdout.split()
        if running and not self.wait(self.app, 5):
            raise Problem('WeChat was started without access for Robin. Ask the owner to quit it fully (tray icon, Quit) and open it again.')
        if running and not self.frames():
            self.show()
        elif not running:
            if not APP.is_file():
                raise Problem('WeChat is not installed in Applications.')
            subprocess.Popen(['systemd-run', '--user', '--quiet', '--collect', '-E', 'QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1', '-E', 'QT_QPA_PLATFORM=xcb',
                              '-E', 'DISPLAY=' + os.environ.get('DISPLAY', ':0'), str(APP)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if not self.wait(self.frames, 40):
                raise Problem('WeChat did not open.')
        chats = lambda: self.find('list', 'Chats')
        entry = lambda: self.find('button', 'Open WeChat') or self.find('button', 'Log In')
        first = self.wait(lambda: chats() or entry() or self.find('button', 'WeChat'), 15)
        if first and first.get_role_name() == 'button' and first.get_name() != 'WeChat':
            self.press(first)
            if not self.wait(chats, 30):
                raise Problem('WeChat is waiting for a confirmation on the phone. Confirm it there, then ask again.')
        if not chats():
            tab = self.find('button', 'WeChat')
            if tab:
                self.press(tab)
            if not self.wait(chats, 6):
                raise Problem('WeChat needs a sign-in: its window is open, scan the code with the phone.')

    def show(self):
        """A closed window lives on in the tray."""
        call = lambda *a: subprocess.run(['busctl', '--user', *a], capture_output=True, text=True).stdout
        item = 'org.kde.StatusNotifierItem'
        for address in re.findall(r'"([^"]+)"', call('get-property', 'org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher',
                                                    'org.kde.StatusNotifierWatcher', 'RegisteredStatusNotifierItems')):
            name, _, path = address.partition('/')
            if '"wechat"' in call('get-property', name, '/' + path, item, 'Id'):
                call('call', name, '/' + path, item, 'Activate', 'ii', '0', '0')
        if not self.wait(self.frames, 10):
            raise Problem('WeChat is running but its window did not open. Ask the owner to click its tray icon.')

    def popup(self):
        app = self.app()
        return next((c for c in (app.get_child_at_index(i) for i in range(app.get_child_count()))
                     if c and c.get_role_name() != 'frame' and shown(c)), None)

    def search(self, text):
        """People and groups with this name, from WeChat's own search. Web results are left out."""
        box = self.find('text', 'Search')
        if not box:
            return []
        away = self.composer()
        if away:
            self.press(away)  # the results open only when the box is entered again
            time.sleep(.4)
        Atspi.EditableText.set_text_contents(box, text)
        time.sleep(.4)
        self.press(box)
        if not self.wait(self.popup, 5):
            return []
        time.sleep(1.5)
        found, part = [], ''
        for node in walk(self.popup()):
            if node.get_role_name() == 'list item' and shown(node):
                name = node.get_name()
                if node.get_extents(SCREEN).height < 40:
                    part = name
                elif part in ('Contacts', 'Group Chats', 'Most Used', 'Functions') and name != 'Search WeChat ID':
                    found.append(node)
        return found

    def leave_search(self):
        box = self.find('text', 'Search')
        if box and self.text(box):
            Atspi.EditableText.set_text_contents(box, '')
            if self.composer():
                self.press(self.composer())

    def rows(self, name='Chats'):
        box = self.find('list', name)
        return [n for n in walk(box) if n.get_role_name() == 'list item'] if box else []

    def title(self):
        """The writing box carries the name of the open chat."""
        box = self.composer()
        return flat(box.get_name()) if box else ''

    def composer(self):
        boxes = [n for f in self.frames() for n in walk(f) if n.get_role_name() == 'text' and shown(n) and n.get_name() != 'Search']
        return max(boxes, key=lambda n: n.get_extents(SCREEN).width, default=None)

    @staticmethod
    def text(node):
        return Atspi.Text.get_text(node, 0, -1)

    def messages(self, count):
        return [t for t in (n.get_name().strip() for n in self.rows('Messages')) if t][-count:]

    def told(self, count):
        """Messages with their side. WeChat names no writer, so the green bubble on the right tells the owner's own."""
        rows = [(n.get_name().strip(), n.get_extents(SCREEN)) for n in self.rows('Messages')]
        box = self.find('list', 'Messages')
        area = box.get_extents(SCREEN)
        window, scale, f = self.place(box)
        size = next(w for w in self.window.all() if w[0] == window)
        picture = subprocess.run(['import', '-silent', '-window', hex(window), '-depth', '8', 'rgb:-'], capture_output=True).stdout
        out = []
        for text, r in rows:
            if not text:
                continue
            if re.fullmatch(r'(?:[^\n]{0,24} )?\d{1,2}:\d{2}(?: [AP]M)?', text):
                out.append({'time': text})
                continue
            line = {'text': text[:1500]}
            top, bottom = max(r.y, area.y), min(r.y + r.height, area.y + area.height)
            if len(picture) == size[1] * size[2] * 3 and bottom - top > 8:
                green = 0
                for i in range(1, 6):
                    y = round((top + (bottom - top) * i / 6 - f.y) * scale)
                    for x in range(round((r.x - f.x + r.width * .12) * scale), round((r.x - f.x + r.width * .92) * scale), 4):
                        at = (y * size[1] + x) * 3
                        red, g, blue = picture[at:at + 3]
                        green += g > 120 and g > red + 35 and g > blue + 25
                line['from'] = 'me' if green > 8 else 'them'
            out.append(line)
        return out[-count:]


def chat_row(text):
    parts = [flat(p) for p in text.split('\n')]
    return {'name': parts[0], 'last': ' · '.join(p for p in parts[1:] if p)[:200]}


def main(request):
    we = WeChat()
    away = not we.frames()
    try:
        return act(we, request)
    except Exception as error:
        if not we.pressed:
            raise
        return {'unknown': True, 'error': 'Send was pressed, then WeChat could not be read (' + type(error).__name__ + '). Check the chat. Do not send again.'}
    finally:
        if away and we.signed and request.get('tidy'):  # it was in the tray before, so it goes back there
            for frame in we.frames():
                try:
                    we.window.close(we.place(frame)[0])
                except Problem:
                    pass


def act(we, request):
    we.ready()
    we.signed = True
    method, target = request.get('method'), request.get('target') or ''
    if method == 'status':
        return {'signedIn': True}
    if method == 'tree':  # for repair work: the shape of the window, with texts cut short
        out = []
        for frame in we.frames():
            for n in walk(frame):
                if shown(n) and n.get_role_name() != 'filler':
                    r = n.get_extents(SCREEN)
                    out.append([n.get_role_name(), n.get_name()[:int(request.get('cut', 8))], r.x, r.y, r.width, r.height])
        return {'tree': out}
    if method == 'chats':
        return {'untrusted': [chat_row(r.get_name()) for r in we.rows()][:30], 'note': 'Only the chats visible in the list.'}
    if key(we.title()) != key(target):
        wanted = key(target)
        rows = we.rows()
        whole = [r for r in rows if key(chat_row(r.get_name())['name']) == wanted]
        part = [r for r in rows if wanted in key(chat_row(r.get_name())['name'])]
        pick = whole if request.get('exact') else whole or part
        if not pick:
            found = we.search(target)
            whole = [r for r in found if key(chat_row(r.get_name())['name']) == wanted]
            pick = whole or [r for r in found if wanted in key(r.get_name()) and not request.get('exact')]
        if len(pick) != 1:
            names = [chat_row(r.get_name())['name'] for r in pick or rows]
            we.leave_search()
            return {'error': 'Several chats match. Ask the owner which one.' if pick else 'No WeChat contact or group has that name. These are the recent chats; if one is clearly meant, use its exact name.', 'matches': names[:20]}
        name = chat_row(pick[0].get_name())['name']
        we.press(pick[0])
        opened = we.wait(lambda: key(we.title()) == key(name))
        we.leave_search()
        if not opened:
            return {'error': 'That chat did not open. Nothing was done.'}
    title = we.title()
    if method == 'open':
        return {'chat': title, 'draft': flat(we.text(we.composer()))}
    if method == 'read':
        time.sleep(.8)
        return {'chat': title, 'untrusted': we.told(max(1, min(40, int(request.get('count') or 15)))),
                'note': 'Only what is on screen. In a group WeChat does not say here which member wrote a line.'}
    if method != 'send':
        return {'error': 'Use method status, chats, read or send.'}
    text = request['text']
    box = we.composer()
    if flat(we.text(box)):
        return {'error': 'There is already an unsent message in that chat. The owner must send or clear it first.'}
    before = we.messages(1000)
    if not request.get('again') and any(key(text) == key(m) for m in before):
        return {'alreadySent': True, 'chat': title, 'note': 'The same message is already in the chat. Ask the owner before sending it again (params again:true).'}
    Atspi.EditableText.set_text_contents(box, text)
    if not we.wait(lambda: key(we.text(box)) == key(text) and key(we.title()) == key(title), 4):
        Atspi.EditableText.set_text_contents(box, '')
        return {'error': 'The text did not arrive in the box exactly. Nothing was sent.'}
    button = we.find('button', 'Send')
    if not button:
        Atspi.EditableText.set_text_contents(box, '')
        return {'error': 'The send button was not found. Nothing was sent.'}
    we.pressed = True
    we.press(button)
    if not we.wait(lambda: not flat(we.text(box)), 6):
        return {'error': 'Send was pressed but the text is still in the box. Not sent.'}
    seen = we.wait(lambda: any(key(text)[:200] in key(m) for m in we.messages(1000)[-3:]), 8)
    return {'sent': True, 'chat': title} if seen else {'unknown': True, 'chat': title, 'error': 'Send was pressed but the message was not seen in the chat. Check the screen. Do not send again.'}


if __name__ == '__main__':
    try:
        answer = main(json.loads(sys.stdin.readline()))
    except Problem as problem:
        answer = {'error': str(problem)}
    except Exception as error:
        answer = {'error': 'WeChat could not be used: ' + type(error).__name__}
        if os.environ.get('ROBIN_DEBUG'):
            raise
    print(json.dumps(answer, ensure_ascii=False))
