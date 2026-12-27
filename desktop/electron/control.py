#!/usr/bin/python3
"""One approved mouse/keyboard action through a temporary /dev/uinput device.

Reads one JSON request on stdin, prints one JSON result on stdout. Devices disappear when the
process exits, so nothing stays attached to the owner's desktop.
"""
import json
import os
import struct
import subprocess
import sys
import time

if sys.platform != "win32":
    import fcntl

UI_DEV_CREATE = 0x5501
UI_DEV_DESTROY = 0x5502
UI_SET_EVBIT = 0x40045564
UI_SET_KEYBIT = 0x40045565
UI_SET_RELBIT = 0x40045566
UI_SET_ABSBIT = 0x40045567

EV_SYN, EV_KEY, EV_REL, EV_ABS = 0, 1, 2, 3
SYN_REPORT = 0
REL_X, REL_Y, REL_HWHEEL, REL_WHEEL = 0, 1, 6, 8
ABS_X, ABS_Y = 0, 1
BTN_LEFT, BTN_RIGHT, BTN_MIDDLE = 0x110, 0x111, 0x112

MODIFIERS = {
    "ctrl": 29, "control": 29, "leftctrl": 29, "rightctrl": 97,
    "shift": 42, "leftshift": 42, "rightshift": 54,
    "alt": 56, "option": 56, "leftalt": 56, "rightalt": 100,
    "meta": 125, "super": 125, "win": 125, "cmd": 125, "command": 125, "leftmeta": 125, "rightmeta": 126,
}

NAMED = {
    "enter": 28, "return": 28, "esc": 1, "escape": 1, "tab": 15, "space": 57,
    "backspace": 14, "delete": 111, "del": 111, "insert": 110, "ins": 110,
    "home": 102, "end": 107, "pageup": 104, "pgup": 104, "pagedown": 109, "pgdn": 109,
    "up": 103, "down": 108, "left": 105, "right": 106,
    "capslock": 58, "numlock": 69, "printscreen": 99, "print": 99, "menu": 127,
    "minus": 12, "equal": 13, "bracketleft": 26, "bracketright": 27, "backslash": 43,
    "semicolon": 39, "apostrophe": 40, "grave": 41, "comma": 51, "period": 52, "slash": 53,
    "f1": 59, "f2": 60, "f3": 61, "f4": 62, "f5": 63, "f6": 64,
    "f7": 65, "f8": 66, "f9": 67, "f10": 68, "f11": 87, "f12": 88,
}
LETTERS = "qwertyuiopasdfghjklzxcvbnm"
LETTER_CODES = {
    'q': 16, 'w': 17, 'e': 18, 'r': 19, 't': 20, 'y': 21, 'u': 22, 'i': 23, 'o': 24, 'p': 25,
    'a': 30, 's': 31, 'd': 32, 'f': 33, 'g': 34, 'h': 35, 'j': 36, 'k': 37, 'l': 38,
    'z': 44, 'x': 45, 'c': 46, 'v': 47, 'b': 48, 'n': 49, 'm': 50,
}
DIGIT_CODES = {'1': 2, '2': 3, '3': 4, '4': 5, '5': 6, '6': 7, '7': 8, '8': 9, '9': 10, '0': 11}
PLAIN_CHARS = {
    '-': 12, '=': 13, '[': 26, ']': 27, '\\': 43, ';': 39, "'": 40, '`': 41,
    ',': 51, '.': 52, '/': 53, ' ': 57,
}
SHIFT_CHARS = {
    '!': 2, '@': 3, '#': 4, '$': 5, '%': 6, '^': 7, '&': 8, '*': 9, '(': 10, ')': 11,
    '_': 12, '+': 13, '{': 26, '}': 27, '|': 43, ':': 39, '"': 40, '~': 41,
    '<': 51, '>': 52, '?': 53,
}
CHAR_MAP = {}
for _ch in LETTERS:
    CHAR_MAP[_ch] = (LETTER_CODES[_ch], False)
    CHAR_MAP[_ch.upper()] = (LETTER_CODES[_ch], True)
for _ch, _code in DIGIT_CODES.items():
    CHAR_MAP[_ch] = (_code, False)
for _ch, _code in PLAIN_CHARS.items():
    CHAR_MAP[_ch] = (_code, False)
for _ch, _code in SHIFT_CHARS.items():
    CHAR_MAP[_ch] = (_code, True)
CHAR_MAP['\n'] = (28, False)
CHAR_MAP['\r'] = (28, False)
CHAR_MAP['\t'] = (15, False)

BUTTONS = {"left": BTN_LEFT, "right": BTN_RIGHT, "middle": BTN_MIDDLE}


class UInput:
    def __init__(self, name, events, keys=(), rels=(), absmax=None):
        self.fd = os.open('/dev/uinput', os.O_WRONLY | os.O_NONBLOCK)
        try:
            for event in events:
                fcntl.ioctl(self.fd, UI_SET_EVBIT, event)
            for key in keys:
                fcntl.ioctl(self.fd, UI_SET_KEYBIT, key)
            for rel in rels:
                fcntl.ioctl(self.fd, UI_SET_RELBIT, rel)
            for axis, maximum in (absmax or {}).items():
                fcntl.ioctl(self.fd, UI_SET_ABSBIT, axis)
            abs_max = [0] * 64
            for axis, maximum in (absmax or {}).items():
                abs_max[axis] = int(maximum)
            zeros = [0] * 64
            payload = struct.pack(
                '80sHHHHI' + '64i' * 4,
                name.encode('utf-8')[:80], 3, 0x1234, 0x5678, 1, 0,
                *abs_max, *zeros, *zeros, *zeros,
            )
            os.write(self.fd, payload)
            fcntl.ioctl(self.fd, UI_DEV_CREATE)
        except Exception:
            os.close(self.fd)
            raise

    def emit(self, etype, code, value):
        os.write(self.fd, struct.pack('@llHHi', 0, 0, etype, code, value))

    def syn(self):
        self.emit(EV_SYN, SYN_REPORT, 0)

    def close(self):
        try:
            fcntl.ioctl(self.fd, UI_DEV_DESTROY)
        except OSError:
            pass
        try:
            os.close(self.fd)
        except OSError:
            pass


def layout():
    raw = subprocess.check_output(['kscreen-doctor', '-j'], timeout=8)
    data = json.loads(raw)
    screens = []
    for output in data.get('outputs', []):
        if not output.get('enabled') or not output.get('connected') or not output.get('name'):
            continue
        pos, size = output.get('pos') or {}, output.get('size') or {}
        scale = float(output.get('scale') or 1) or 1.0
        width = max(1, round((size.get('width') or 1) / scale))
        height = max(1, round((size.get('height') or 1) / scale))
        screens.append({
            'name': output['name'],
            'x': int(round(pos.get('x') or 0)), 'y': int(round(pos.get('y') or 0)),
            'width': width, 'height': height,
        })
    if not screens:
        raise RuntimeError('No enabled monitors were found')
    min_x = min(s['x'] for s in screens)
    min_y = min(s['y'] for s in screens)
    max_x = max(s['x'] + s['width'] for s in screens)
    max_y = max(s['y'] + s['height'] for s in screens)
    return {
        'minX': min_x, 'minY': min_y, 'width': max_x - min_x, 'height': max_y - min_y,
        'screens': screens,
    }


class Mouse:
    def __init__(self, box):
        self.box = box
        self.max_x = box['width'] - 1
        self.max_y = box['height'] - 1
        self.last = (0, 0)
        self.device = UInput(
            'Robin Control Mouse %d' % os.getpid(),
            [EV_SYN, EV_KEY, EV_ABS],
            keys=[BTN_LEFT, BTN_RIGHT, BTN_MIDDLE],
            absmax={ABS_X: self.max_x, ABS_Y: self.max_y},
        )

    def _point(self, x, y):
        ax = int(round(float(x) - self.box['minX']))
        ay = int(round(float(y) - self.box['minY']))
        ax = max(0, min(self.max_x, ax))
        ay = max(0, min(self.max_y, ay))
        return ax, ay

    def _raw(self, ax, ay):
        self.device.emit(EV_ABS, ABS_X, ax)
        self.device.emit(EV_ABS, ABS_Y, ay)
        self.device.syn()

    def move(self, x, y):
        ax, ay = self._point(x, y)
        if (ax, ay) == self.last:
            # The kernel drops an unchanged axis value; step one pixel away first so the move lands.
            self._raw(1 if ax == 0 else ax - 1, 1 if ay == 0 else ay - 1)
            time.sleep(0.02)
        self._raw(ax, ay)
        self.last = (ax, ay)
        time.sleep(0.04)
        return x, y

    def button(self, name, down):
        code = BUTTONS.get(str(name or 'left').lower())
        if code is None:
            raise ValueError('Unknown mouse button: %s' % name)
        self.device.emit(EV_KEY, code, 1 if down else 0)
        self.device.syn()

    def click(self, button='left', count=1):
        for i in range(count):
            self.button(button, True)
            time.sleep(0.055)
            self.button(button, False)
            if i + 1 < count:
                time.sleep(0.075)

    def close(self):
        self.device.close()


class Wheel:
    def __init__(self):
        self.device = UInput(
            'Robin Control Wheel %d' % os.getpid(),
            [EV_SYN, EV_REL],
            rels=[REL_X, REL_Y, REL_WHEEL, REL_HWHEEL],
        )

    def scroll(self, dx, dy):
        for _ in range(abs(int(dy))):
            self.device.emit(EV_REL, REL_WHEEL, -1 if dy > 0 else 1)
            self.device.syn()
            time.sleep(0.025)
        for _ in range(abs(int(dx))):
            self.device.emit(EV_REL, REL_HWHEEL, 1 if dx > 0 else -1)
            self.device.syn()
            time.sleep(0.025)

    def close(self):
        self.device.close()


class Keyboard:
    def __init__(self):
        keys = set(MODIFIERS.values()) | set(NAMED.values()) | set(LETTER_CODES.values()) | set(DIGIT_CODES.values()) | set(PLAIN_CHARS.values())
        keys |= {41, 43, 51, 52, 53, 14, 15, 57}
        self.device = UInput('Robin Control Keyboard %d' % os.getpid(), [EV_SYN, EV_KEY], keys=sorted(keys))

    def tap(self, code, modifiers=()):
        for mod in modifiers:
            self.device.emit(EV_KEY, mod, 1)
        self.device.emit(EV_KEY, code, 1)
        self.device.syn()
        time.sleep(0.012)
        self.device.emit(EV_KEY, code, 0)
        for mod in reversed(modifiers):
            self.device.emit(EV_KEY, mod, 0)
        self.device.syn()
        time.sleep(0.008)

    def combo(self, text):
        parts = [p.strip().lower() for p in str(text).split('+') if p.strip()]
        if not parts:
            raise ValueError('Empty key combination')
        mods = []
        key_code = None
        for part in parts:
            if part in MODIFIERS:
                mods.append(MODIFIERS[part])
                continue
            if key_code is not None:
                raise ValueError('Only one key per combination: %s' % text)
            if part in NAMED:
                key_code = NAMED[part]
            elif len(part) == 1 and part in CHAR_MAP:
                code, shifted = CHAR_MAP[part]
                key_code = code
                if shifted:
                    mods.append(MODIFIERS['shift'])
            else:
                raise ValueError('Unknown key: %s' % part)
        if key_code is None:
            raise ValueError('A key is needed after modifiers: %s' % text)
        self.tap(key_code, mods)

    def close(self):
        self.device.close()


def us_layout():
    """Switch to the US layout while injecting ASCII, returning the previous layout index."""
    try:
        from gi.repository import Gio, GLib
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        current = bus.call_sync('org.kde.keyboard', '/Layouts', 'org.kde.KeyboardLayouts', 'getLayout',
                                None, None, Gio.DBusCallFlags.NONE, 1500, None).unpack()[0]
        layouts = bus.call_sync('org.kde.keyboard', '/Layouts', 'org.kde.KeyboardLayouts', 'getLayoutsList',
                                None, None, Gio.DBusCallFlags.NONE, 1500, None).unpack()[0]
        us = next((i for i, item in enumerate(layouts) if item and item[0] == 'us'), None)
        if us is None or us == current:
            return current if us is not None else None
        bus.call_sync('org.kde.keyboard', '/Layouts', 'org.kde.KeyboardLayouts', 'setLayout',
                      GLib.Variant('(u)', (us,)), None, Gio.DBusCallFlags.NONE, 1500, None)
        time.sleep(0.12)
        return current
    except Exception:
        return None


def restore_layout(index):
    if index is None:
        return
    try:
        from gi.repository import Gio, GLib
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        bus.call_sync('org.kde.keyboard', '/Layouts', 'org.kde.KeyboardLayouts', 'setLayout',
                      GLib.Variant('(u)', (index,)), None, Gio.DBusCallFlags.NONE, 1500, None)
        time.sleep(0.06)
    except Exception:
        pass


def set_clipboard(text):
    try:
        from gi.repository import Gio, GLib
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        bus.call_sync('org.kde.klipper', '/klipper', 'org.kde.klipper.klipper', 'setClipboardContents',
                      GLib.Variant('(s)', (text,)), None, Gio.DBusCallFlags.NONE, 2000, None)
        time.sleep(0.08)
        return
    except Exception:
        pass
    # Fallback: GTK can own the clipboard itself while this short process runs.
    import gi
    gi.require_version('Gdk', '4.0')
    from gi.repository import Gdk, GLib
    display = Gdk.Display.get_default()
    if not display:
        raise RuntimeError('Clipboard is unavailable')
    clipboard = display.get_clipboard()
    clipboard.set(text)
    context = GLib.MainContext.default()
    end = time.monotonic() + 0.25
    while time.monotonic() < end:
        context.iteration(False)
        time.sleep(0.01)


def ascii_typable(text):
    return all(ch in CHAR_MAP for ch in text)


def parse_point(params, xkey='x', ykey='y'):
    if xkey not in params or ykey not in params:
        return None
    try:
        x, y = float(params[xkey]), float(params[ykey])
    except (TypeError, ValueError):
        raise ValueError('%s and %s must be numbers' % (xkey, ykey))
    if x != x or y != y or x in (float('inf'), float('-inf')) or y in (float('inf'), float('-inf')):
        raise ValueError('Coordinates must be finite')
    return x, y


def execute(request, dry=False, box=None):
    method = str(request.get('method') or '').strip().lower()
    params = request.get('params') if isinstance(request.get('params'), dict) else {}
    # Allow direct top-level arguments too.
    merged = {k: v for k, v in request.items() if k not in ('method', 'params', 'target')}
    merged.update(params)
    target = request.get('target')
    if method not in ('move', 'click', 'drag', 'scroll', 'type', 'key'):
        return {'error': 'Unknown control method. Use move, click, drag, scroll, type or key.'}
    box = box or layout()
    screen_names = {s['name']: s for s in box['screens']}
    try:
        delay = float(merged.get('prepareMs', 850)) / 1000.0
    except (TypeError, ValueError):
        return {'error': 'prepareMs must be a number'}
    delay = max(0.05, min(1.5, delay))

    def point(xkey, ykey):
        screen = merged.get('screen')
        pt = parse_point(merged, xkey, ykey)
        if pt is None:
            return None
        x, y = pt
        if screen:
            chosen = screen_names.get(str(screen))
            if not chosen:
                raise ValueError('Unknown screen: %s' % screen)
            x, y = x + chosen['x'], y + chosen['y']
        return x, y

    if method == 'move':
        pt = point('x', 'y')
        if pt is None:
            return {'error': 'move needs x and y in desktop logical pixels'}
        plan = {'method': 'move', 'x': pt[0], 'y': pt[1]}
        if dry:
            return {'ok': True, 'dryRun': True, 'plan': plan}
        mouse = Mouse(box)
        try:
            time.sleep(delay)
            actual = mouse.move(*pt)
        finally:
            mouse.close()
        return {'ok': True, 'moved': actual}

    if method == 'click':
        pt = point('x', 'y')
        button = str(merged.get('button') or 'left').lower()
        if button not in BUTTONS:
            return {'error': 'button must be left, right or middle'}
        try:
            count = int(merged.get('count', merged.get('clicks', 1)) or 1)
        except (TypeError, ValueError):
            return {'error': 'count must be a number'}
        if count < 1 or count > 5:
            return {'error': 'count must be between 1 and 5'}
        plan = {'method': 'click', 'x': pt[0] if pt else None, 'y': pt[1] if pt else None, 'button': button, 'count': count}
        if dry:
            return {'ok': True, 'dryRun': True, 'plan': plan}
        mouse = Mouse(box)
        try:
            time.sleep(delay)
            if pt:
                mouse.move(*pt)
                time.sleep(0.06)
            mouse.click(button, count)
        finally:
            mouse.close()
        return {'ok': True, 'action': 'click', **plan}

    if method == 'drag':
        start = point('fromX', 'fromY') or point('x', 'y')
        end = point('toX', 'toY') or point('x2', 'y2')
        if start is None or end is None:
            return {'error': 'drag needs fromX, fromY, toX, toY'}
        button = str(merged.get('button') or 'left').lower()
        if button not in BUTTONS:
            return {'error': 'button must be left, right or middle'}
        try:
            duration = max(120, min(4000, int(merged.get('durationMs', 450))))
        except (TypeError, ValueError):
            return {'error': 'durationMs must be a number'}
        plan = {'method': 'drag', 'from': start, 'to': end, 'button': button, 'durationMs': duration}
        if dry:
            return {'ok': True, 'dryRun': True, 'plan': plan}
        mouse = Mouse(box)
        try:
            time.sleep(delay)
            mouse.move(*start)
            time.sleep(0.06)
            mouse.button(button, True)
            time.sleep(0.06)
            steps = max(8, duration // 35)
            for i in range(1, steps + 1):
                t = i / steps
                mouse.move(start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t)
                time.sleep(duration / 1000 / steps)
            time.sleep(0.05)
            mouse.button(button, False)
        finally:
            mouse.close()
        return {'ok': True, 'action': 'drag', **plan}

    if method == 'scroll':
        pt = point('x', 'y')
        direction = str(merged.get('direction') or '').lower()
        try:
            amount = int(merged.get('amount', merged.get('clicks', 3)) or 3)
            dx = int(merged.get('dx', 0) or 0)
            dy = int(merged.get('dy', 0) or 0)
        except (TypeError, ValueError):
            return {'error': 'scroll amounts must be numbers'}
        if direction == 'down':
            dy = abs(amount)
        elif direction == 'up':
            dy = -abs(amount)
        elif direction == 'right':
            dx = abs(amount)
        elif direction == 'left':
            dx = -abs(amount)
        if not direction and dx == 0 and dy == 0:
            dy = amount
        dx = max(-20, min(20, dx))
        dy = max(-20, min(20, dy))
        plan = {'method': 'scroll', 'x': pt[0] if pt else None, 'y': pt[1] if pt else None, 'dx': dx, 'dy': dy}
        if dry:
            return {'ok': True, 'dryRun': True, 'plan': plan}
        mouse = Mouse(box) if pt else None
        wheel = Wheel()
        try:
            time.sleep(delay)
            if mouse and pt:
                mouse.move(*pt)
                time.sleep(0.06)
            wheel.scroll(dx, dy)
        finally:
            wheel.close()
            if mouse:
                mouse.close()
        return {'ok': True, 'action': 'scroll', **plan}

    if method == 'type':
        text = merged.get('text', target if isinstance(target, str) else '')
        if not isinstance(text, str):
            return {'error': 'type needs text as a string'}
        if len(text) > 2000:
            return {'error': 'Text is too long to type in one action'}
        if not text:
            return {'error': 'No text to type'}
        use_keys = ascii_typable(text)
        plan = {'method': 'type', 'length': len(text), 'via': 'keyboard' if use_keys else 'clipboard'}
        if dry:
            return {'ok': True, 'dryRun': True, 'plan': plan}
        if not use_keys:
            set_clipboard(text)
        keyboard = Keyboard()
        previous = None
        try:
            time.sleep(delay)
            previous = us_layout()
            if use_keys:
                for ch in text:
                    code, shift = CHAR_MAP[ch]
                    keyboard.tap(code, [MODIFIERS['shift']] if shift else ())
            else:
                keyboard.tap(LETTER_CODES['v'], [MODIFIERS['ctrl']])
                time.sleep(0.4)
        finally:
            restore_layout(previous)
            keyboard.close()
        return {'ok': True, 'action': 'type', **plan}

    if method == 'key':
        raw = merged.get('keys', merged.get('key', merged.get('combo', target if isinstance(target, str) else '')))
        combos = raw if isinstance(raw, list) else [raw]
        combos = [str(c) for c in combos if str(c).strip()]
        if not combos:
            return {'error': 'key needs a combination such as ctrl+c or enter'}
        if len(combos) > 20:
            return {'error': 'Too many key combinations in one action'}
        # Validate all combinations before creating a device.
        keyboard_check = []
        for combo in combos:
            parts = [p.strip().lower() for p in combo.split('+') if p.strip()]
            if not parts:
                raise ValueError('Empty key combination')
            mods, key_code = [], None
            for part in parts:
                if part in MODIFIERS:
                    mods.append(part)
                elif key_code is None:
                    if part in NAMED:
                        key_code = part
                    elif len(part) == 1 and part in CHAR_MAP:
                        key_code = part
                    else:
                        raise ValueError('Unknown key: %s' % part)
                else:
                    raise ValueError('Only one key per combination: %s' % combo)
            if key_code is None:
                raise ValueError('A key is needed after modifiers: %s' % combo)
            keyboard_check.append(combo)
        if dry:
            return {'ok': True, 'dryRun': True, 'plan': {'method': 'key', 'keys': keyboard_check}}
        keyboard = Keyboard()
        previous = None
        try:
            time.sleep(delay)
            previous = us_layout()
            for combo in keyboard_check:
                keyboard.combo(combo)
        finally:
            restore_layout(previous)
            keyboard.close()
        return {'ok': True, 'action': 'key', 'keys': keyboard_check}

    return {'error': 'Unsupported action'}


def selftest():
    box = layout()
    devices = []
    try:
        mouse = UInput('Robin SelfTest Mouse', [EV_SYN, EV_KEY, EV_ABS],
                       keys=[BTN_LEFT, BTN_RIGHT, BTN_MIDDLE],
                       absmax={ABS_X: box['width'] - 1, ABS_Y: box['height'] - 1})
        devices.append(mouse)
        keyboard = UInput('Robin SelfTest Keyboard', [EV_SYN, EV_KEY],
                          keys=sorted(set(MODIFIERS.values()) | set(NAMED.values()) | set(LETTER_CODES.values())))
        devices.append(keyboard)
        return {
            'ok': True, 'selfTest': True, 'devices': len(devices),
            'layout': box,
            'keyMap': {'a': CHAR_MAP['a'], 'A': CHAR_MAP['A'], '?': CHAR_MAP['?'], 'enter': NAMED['enter']},
        }
    finally:
        for device in devices:
            device.close()


def main():
    if '--layout' in sys.argv:
        try:
            print(json.dumps(layout(), ensure_ascii=False))
            return 0
        except Exception as error:
            print(json.dumps({'error': str(error)}, ensure_ascii=False))
            return 1
    if '--selftest' in sys.argv:
        try:
            print(json.dumps(selftest(), ensure_ascii=False))
            return 0
        except Exception as error:
            print(json.dumps({'error': str(error)}, ensure_ascii=False))
            return 1
    dry = '--dry' in sys.argv
    try:
        raw = sys.stdin.read()
        request = json.loads(raw) if raw.strip() else {}
        result = execute(request, dry=dry)
    except Exception as error:
        result = {'error': str(error)}
    print(json.dumps(result, ensure_ascii=False))
    return 0 if 'error' not in result else 1


if __name__ == '__main__':
    sys.exit(main())
