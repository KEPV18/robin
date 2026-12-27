"""Exercise the Windows input adapter without operating the test runner's mouse or keyboard."""
import ctypes
from pathlib import Path
import sys
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "desktop/electron"))
import win_control as win

screens = [{"name": "side", "width": 1024, "height": 768, "x": -1024, "y": 0, "scale": 1.5,
            "origin": {"x": -1536, "y": 0}}]
assert win.physical(screens, -924, 200) == (-1386, 300)
try:
    win.physical(screens, 1, 20)
    raise AssertionError("accepted an unselected screen")
except ValueError:
    pass
if sys.platform == "win32":
    import win32api
    assert ctypes.sizeof(win.Input) == 40
    assert win.keys("ctrl+c", ctypes.windll.user32.MapVirtualKeyW)[-1][0] == ord("C")

device = MagicMock()
gui = MagicMock()
gui.GetWindowRect.return_value = (0, 0, 800, 600)
device.GetCursorPos.return_value = (0, 10)
with patch.dict(sys.modules, win32api=device, win32gui=gui), patch.object(ctypes, "windll", create=True) as native:
    def act(method, **params):
        return win.execute({"method": method, "params": {**params, "prepareMs": 50}, "screens": screens})

    for method, params in [("click", {}), ("type", {"text": "demo"}), ("key", {"keys": "enter"})]:
        assert "error" in win.execute({"method": method, "params": {**params, "prepareMs": 50},
                                       "screens": screens, "restrictToSelection": True})
    assert "error" in act("click", count=50)
    try:
        act("key", keys="unrecognised")
        raise AssertionError("accepted an unknown key")
    except ValueError:
        pass
    device.mouse_event.assert_not_called()
    device.keybd_event.assert_not_called()
    assert act("click", x=100, y=200, screen="side")["ok"]
    device.SetCursorPos.assert_called_once_with((-1386, 300))
    assert device.mouse_event.call_count == 2
    native.user32.SendInput.return_value = 2
    assert act("type", text="روبن")["ok"]
    assert native.user32.SendInput.call_count == 4
print("Windows screen coordinates, input validation and Unicode passed.")
