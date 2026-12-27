"""One approved desktop action. Reuse the same validation and limits as Linux."""
import ctypes
from ctypes import wintypes
import json
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import control


def physical(screens, x, y):
    for screen in screens:
        dx, dy = x - screen["x"], y - screen["y"]
        if 0 <= dx < screen["width"] and 0 <= dy < screen["height"]:
            return (screen["origin"]["x"] + round(dx * screen["scale"]),
                    screen["origin"]["y"] + round(dy * screen["scale"]))
    raise ValueError("Point is outside the available screens")


def selected(screens, x, y):
    return any(0 <= x - s["origin"]["x"] < round(s["width"] * s["scale"]) and
               0 <= y - s["origin"]["y"] < round(s["height"] * s["scale"]) for s in screens)


def keys(combo, lookup):
    parts = [p.strip().lower() for p in combo.split("+") if p.strip()]
    # Most of the shared keyboard map uses PC scan codes. Extended keys have their own VKs.
    extended = {97: 0xA3, 100: 0xA5, 102: 0x24, 103: 0x26, 104: 0x21, 105: 0x25,
                106: 0x27, 107: 0x23, 108: 0x28, 109: 0x22, 110: 0x2D, 111: 0x2E,
                125: 0x5B, 126: 0x5C, 127: 0x5D, 99: 0x2C}
    mods = [control.MODIFIERS[p] for p in parts if p in control.MODIFIERS]
    key = next(p for p in parts if p not in control.MODIFIERS)
    if key in control.NAMED:
        code = control.NAMED[key]
    else:
        code, shift = control.CHAR_MAP[key]
        if shift:
            mods.append(42)
    result = [(extended.get(n) or lookup(n, 3), n in extended) for n in [*mods, code]]
    if not all(vk for vk, _ in result):
        raise ValueError("Unsupported key")
    return result


class KeyboardInput(ctypes.Structure):
    _fields_ = [("vk", wintypes.WORD), ("scan", wintypes.WORD), ("flags", wintypes.DWORD),
                ("time", wintypes.DWORD), ("extra", ctypes.c_size_t)]


class Input(ctypes.Structure):
    # INPUT has an aligned 32-byte union on x64. Only the keyboard variant is needed.
    _fields_ = [("type", wintypes.DWORD), ("keyboard", KeyboardInput), ("padding", ctypes.c_uint64)]


def type_text(text):
    # Unicode packets preserve Egyptian Arabic and leave the owner's clipboard alone.
    raw = text.encode("utf-16-le")
    for index in range(0, len(raw), 2):
        unit = int.from_bytes(raw[index:index+2], "little")
        events = (Input * 2)(Input(1, KeyboardInput(0, unit, 4)), Input(1, KeyboardInput(0, unit, 6)))
        if ctypes.windll.user32.SendInput(2, events, ctypes.sizeof(Input)) != 2:
            raise OSError("Windows refused keyboard input")


def execute(request):
    import win32api as api
    ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    screens = request["screens"]
    check = control.execute(request, dry=True, box={"screens": screens})
    if "error" in check:
        return check
    plan, params = check["plan"], request["params"]
    method = plan["method"]
    time.sleep(max(.05, min(1.5, float(params.get("prepareMs", 850)) / 1000)))
    if request.get("restrictToSelection"):
        if method in ("type", "key"):
            import win32gui
            hwnd = win32gui.GetForegroundWindow()
            if not hwnd:
                return {"error": "No window is focused."}
            left, top, right, bottom = win32gui.GetWindowRect(hwnd)
            if not selected(screens, (left + right) // 2, (top + bottom) // 2):
                return {"error": "The focused window is outside the selected displays."}
        elif method in ("click", "scroll") and plan.get("x") is None:
            if not selected(screens, *api.GetCursorPos()):
                return {"error": "Move the pointer onto a selected display first."}
    if plan.get("x") is not None:
        api.SetCursorPos(physical(screens, plan["x"], plan["y"]))
    if method in ("click", "drag"):
        down = {"left": 2, "right": 8, "middle": 32}[plan["button"]]
        if method == "drag":
            start, end = physical(screens, *plan["from"]), physical(screens, *plan["to"])
            steps = max(8, plan["durationMs"] // 30)
            points = [tuple(round(a + (b-a)*i/steps) for a, b in zip(start, end)) for i in range(1, steps + 1)]
            if any(not selected(screens, *point) for point in points):
                return {"error": "The drag crosses an unavailable display."}
            api.SetCursorPos(start)
        for _ in range(plan.get("count", 1)):
            api.mouse_event(down, 0, 0)
            try:
                if method == "drag":
                    for point in points:
                        api.SetCursorPos(point)
                        time.sleep(plan["durationMs"] / 1000 / steps)
            finally:
                api.mouse_event(down * 2, 0, 0)
            time.sleep(.06)
    elif method == "scroll":
        for flag, distance in [(0x800, -plan["dy"]), (0x1000, plan["dx"])]:
            if distance:
                api.mouse_event(flag, 0, 0, distance * 120, 0)
    elif method == "type":
        type_text(params.get("text", request.get("target")))
    elif method == "key":
        for combo in [keys(item, ctypes.windll.user32.MapVirtualKeyW) for item in plan["keys"]]:
            held = []
            try:
                for vk, extended in combo:
                    api.keybd_event(vk, 0, int(extended), 0)
                    held.append((vk, extended))
            finally:
                for vk, extended in reversed(held):
                    api.keybd_event(vk, 0, int(extended) | 2, 0)
    return {"ok": True, "action": method}


if __name__ == "__main__":
    try:
        print(json.dumps(execute(json.load(sys.stdin))))
    except Exception as error:
        print(json.dumps({"error": str(error)}))
