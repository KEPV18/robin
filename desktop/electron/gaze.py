"""Tells Robin's eyes where the mouse is on the whole desktop. Position only; it stays on this computer.

On Wayland only the window manager knows the pointer outside a window, so a small KWin script reports it here.
Prints "x y width height", relative to Robin's window. Ends, and removes the script, when stdin closes.
"""
import os
import sys
import tempfile

from gi.repository import Gio, GLib

PID = int(sys.argv[1])
NAME = f'org.robin.Gaze{PID}'
XML = "<node><interface name='org.robin.Gaze'><method name='At'><arg type='s' direction='in'/></method></interface></node>"
SCRIPT = """
let last = 0, win = null;
function tell() {
  const now = Date.now();
  if (now - last < 40) return;
  last = now;
  if (!win) win = workspace.windowList().find(w => w.pid === %d && w.normalWindow) || null;
  if (!win || win.minimized) return;
  const c = workspace.cursorPos, g = win.frameGeometry;
  callDBus('%s', '/', 'org.robin.Gaze', 'At', [c.x - g.x, c.y - g.y, g.width, g.height].map(Math.round).join(' '));
}
workspace.windowRemoved.connect(w => { if (w === win) win = null; });
workspace.cursorPosChanged.connect(tell);
tell();
""" % (PID, NAME)


def called(_bus, _sender, _path, _interface, _method, args, reply):
    print(args.unpack()[0], flush=True)
    reply.return_value(None)


def kwin(method, path='/Scripting', interface='org.kde.kwin.Scripting', args=None):
    return bus.call_sync('org.kde.KWin', path, interface, method, args, None, Gio.DBusCallFlags.NONE, 4000, None)


bus = Gio.bus_get_sync(Gio.BusType.SESSION)
loop = GLib.MainLoop()
bus.register_object('/', Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0], called, None, None)
Gio.bus_own_name_on_connection(bus, NAME, Gio.BusNameOwnerFlags.NONE, None, None)
with tempfile.NamedTemporaryFile('w', suffix='.js', prefix='robin-gaze-', delete=False) as f:
    f.write(SCRIPT)
try:
    number = kwin('loadScript', args=GLib.Variant('(ss)', (f.name, NAME))).unpack()[0]
    kwin('run', f'/Scripting/Script{number}', 'org.kde.kwin.Script')
    GLib.io_add_watch(sys.stdin.fileno(), GLib.PRIORITY_DEFAULT, GLib.IOCondition.IN | GLib.IOCondition.HUP,
                      lambda fd, _why: bool(os.read(fd, 64)) or loop.quit() or False)
    loop.run()
finally:
    os.unlink(f.name)
    kwin('unloadScript', args=GLib.Variant('(s)', (NAME,)))
