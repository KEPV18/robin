#!/usr/bin/python3
"""Linux/KDE bridge for Dive's Pilot mode: one-shot JSON stdin/stdout helper.

Adapted for Robin from OpenUltron's Pilot desktop_control design
(Apache-2.0, https://github.com/codeWithNitish01/OpenUltron): controls are read
from the accessibility tree, numbered in page order, and checked against the
real window geometry before anything is clicked.

Windows UI Automation is replaced with AT-SPI (gi.repository.Atspi) and KWin's
WindowsRunner D-Bus service for the window list and focusing. AT-SPI SCREEN
coordinates are preferred; when an app only reports window-local coordinates
their KWin frame origin supplies the screen origin. When an app does not expose
an accessibility tree, window metadata is returned with an empty element list
so the caller can degrade gracefully instead of crashing (Pilot then works from
vision screenshots).
"""
from __future__ import annotations

import base64
import io
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

MAX_ELEMENTS = 120
MAX_NODES = 480
MAX_TEXT = 15
MAX_MARKS = 150
PASSWORD_NAME = re.compile(r"pass(word|code)|\bpin\b|otp|cvv|card number", re.I)

ROLE_MAP = {
    "push button": "Button",
    "button": "Button",
    "toggle button": "Button",
    "link": "Link",
    "menu item": "MenuItem",
    "check menu item": "MenuItem",
    "radio menu item": "MenuItem",
    "menu": "Menu",
    "menu bar": "MenuBar",
    "tab": "TabItem",
    "page tab": "TabItem",
    "page tab list": "TabList",
    "list item": "ListItem",
    "tree item": "TreeItem",
    "check box": "CheckBox",
    "radio button": "RadioButton",
    "combo box": "ComboBox",
    "entry": "Edit",
    "text": "Edit",
    "password text": "Edit",
    "document web": "Document",
    "document text": "Document",
    "document frame": "Document",
    "spin button": "Spinner",
    "slider": "Slider",
    "heading": "Heading",
    "label": "Text",
    "paragraph": "Text",
    "caption": "Text",
    "status bar": "Text",
    "tool tip": "Text",
    "list": "List",
    "table": "Table",
    "cell": "Cell",
    "column header": "Header",
    "row header": "Header",
}
CLICKABLE_TYPES = {
    "Button", "Link", "MenuItem", "TabItem", "ListItem", "TreeItem",
    "CheckBox", "RadioButton", "ComboBox", "Edit", "Document",
    "Spinner", "Slider", "Menu",
}


def _json_out(value):
    print(json.dumps(value, ensure_ascii=False))


def _safe(fn, default=None):
    try:
        return fn()
    except Exception:
        return default


# ---------------------------------------------------------------- KWin bridge


def _session_bus():
    from gi.repository import Gio

    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    if bus is None:
        raise RuntimeError("Session bus is unavailable")
    return bus


def _kwin_call(path, interface, method, params=None, reply_type=None, timeout=4000):
    """One synchronous KWin D-Bus call, returning the unpacked reply."""
    from gi.repository import Gio, GLib

    bus = _session_bus()
    reply = bus.call_sync(
        "org.kde.KWin",
        path,
        interface,
        method,
        params,
        reply_type,
        Gio.DBusCallFlags.NONE,
        timeout,
        None,
    )
    if reply is None:
        return None
    unpacked = reply.unpack()
    if isinstance(unpacked, tuple):
        return unpacked[0] if len(unpacked) == 1 else unpacked
    return unpacked


def _window_info(uuid):
    """Metadata for one window from KWin's getWindowInfo (never queryWindowInfo)."""
    from gi.repository import GLib

    try:
        info = _kwin_call(
            "/KWin",
            "org.kde.KWin",
            "getWindowInfo",
            GLib.Variant("(s)", (uuid,)),
            GLib.VariantType.new("(a{sv})"),
            3000,
        )
    except Exception:
        return None
    return info if isinstance(info, dict) else None


def _clean_title(value):
    text = str(value or "")
    # KWin captions may carry bidi isolates around RTL titles.
    for ch in ("\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069"):
        text = text.replace(ch, "")
    return text.strip()


def _match_rows():
    """KWin WindowsRunner.Match('') rows, shapes a(sssuda{sv})."""
    from gi.repository import GLib

    rows = _kwin_call(
        "/WindowsRunner",
        "org.kde.krunner1",
        "Match",
        GLib.Variant("(s)", ("",)),
        GLib.VariantType.new("(a(sssida{sv}))"),
        4000,
    )
    return rows if isinstance(rows, list) else []


SYSTEM_CLASSES = {
    "plasmashell", "kwin", "kwin_wayland", "kwin_x11", "ksmserver", "kded6",
    "kaccess", "gmenudbusmenuproxy", "xembedsniproxy", "polkit-kde-authentication-agent-1",
}
SYSTEM_TITLE_PREFIXES = ("desktop @", "desktop —", "desktop -")


def _kwin_windows(exclude_pids=(), exclude_titles=()):
    """List normal top-level windows through KWin D-Bus (no KWin scripts)."""
    pids = set()
    for p in exclude_pids or ():
        try:
            pids.add(int(p))
        except Exception:
            pass
    titles = {str(t).strip().lower() for t in (exclude_titles or ()) if str(t).strip()}
    own_pid = os.getpid()
    rows = []
    seen = set()
    try:
        match = _match_rows()
    except Exception as error:
        return {"ok": False, "error": str(error), "windows": [], "active": None, "cursor": None}
    for row in match:
        if not isinstance(row, (list, tuple)) or len(row) < 2:
            continue
        raw_id = str(row[0] or "")
        if not raw_id.startswith("0_"):
            continue
        uuid = raw_id[2:]
        if not uuid or uuid in seen:
            continue
        seen.add(uuid)
        info = _window_info(uuid)
        if not isinstance(info, dict):
            continue
        title = _clean_title(info.get("caption") or row[1] or "")
        if not title:
            continue
        if title.lower() in titles:
            continue
        try:
            pid = int(info.get("pid") or 0)
        except Exception:
            pid = 0
        if pid in pids or pid == own_pid:
            continue
        app = str(info.get("resourceClass") or info.get("resourceName") or "")
        klass = str(info.get("desktopFile") or info.get("resourceName") or "")
        low_app = app.strip().lower()
        low_klass = klass.strip().lower()
        if low_app in SYSTEM_CLASSES or low_klass in SYSTEM_CLASSES:
            continue
        if title.lower().startswith(SYSTEM_TITLE_PREFIXES):
            continue
        if bool(info.get("minimized")):
            continue
        try:
            x = int(round(float(info.get("x") or 0)))
            y = int(round(float(info.get("y") or 0)))
            width = int(round(float(info.get("width") or 0)))
            height = int(round(float(info.get("height") or 0)))
        except Exception:
            continue
        if width < 40 or height < 30:
            continue
        rows.append({
            "id": str(info.get("uuid") or uuid),
            "uuid": str(info.get("uuid") or uuid),
            "title": title,
            "app": app,
            "class": klass,
            "pid": pid,
            "x": x, "y": y, "width": width, "height": height,
            "clientX": x, "clientY": y, "clientWidth": width, "clientHeight": height,
            "minimized": False,
            "type": int(info.get("type") or 0),
            "output": str(info.get("output") or ""),
            "active": False,
        })
    if rows:
        # KWin's D-Bus window API exposes no active flag; its row order is the
        # best available stack order, so use the topmost usable window.
        rows[0]["active"] = True
        rows[0]["activeFallback"] = True
    active = rows[0]["id"] if rows else None
    return {"ok": True, "windows": rows, "active": active, "cursor": None}


def _atspi_focus(window_id):
    """Best-effort AT-SPI grab_focus fallback for a KWin window id."""
    Atspi = _atspi()
    if Atspi is None:
        return False
    kwin = _kwin_windows()
    window = next(
        (w for w in kwin.get("windows") or [] if str(w.get("id")) == str(window_id)),
        None,
    )
    if not window:
        return False
    rows = _atspi_windows(Atspi, time.monotonic() + 2.5)
    matched = _match_accessible_window(rows, window)
    if not matched:
        return False
    return bool(_safe(lambda: matched["accessible"].grab_focus(), False))


def _kwin_focus(window_id):
    from gi.repository import GLib

    wanted = str(window_id or "").strip()
    if wanted.startswith("0_"):
        wanted = wanted[2:]
    if not wanted:
        return {"ok": False, "error": "No window to focus."}
    try:
        _kwin_call(
            "/WindowsRunner",
            "org.kde.krunner1",
            "Run",
            GLib.Variant("(ss)", ("0_" + wanted, "")),
            None,
            2500,
        )
        return {"ok": True, "active": wanted}
    except Exception as error:
        # AT-SPI grab_focus is a fallback when WindowsRunner.Run fails.
        try:
            if _atspi_focus(wanted):
                return {"ok": True, "active": wanted, "fallback": "atspi"}
        except Exception:
            pass
        return {"ok": False, "error": str(error)}


# ---------------------------------------------------------------- AT-SPI


def _ensure_a11y():
    """KDE disables the AT-SPI bridge unless org.a11y.Status.IsEnabled is true."""
    try:
        from gi.repository import Gio, GLib

        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        if bus is None:
            return
        try:
            current = bus.call_sync(
                "org.a11y.Bus",
                "/org/a11y/bus",
                "org.freedesktop.DBus.Properties",
                "Get",
                GLib.Variant("(ss)", ("org.a11y.Status", "IsEnabled")),
                GLib.VariantType.new("(v)"),
                Gio.DBusCallFlags.NONE,
                2000,
                None,
            ).unpack()[0]
        except Exception:
            current = False
        if not current:
            bus.call_sync(
                "org.a11y.Bus",
                "/org/a11y/bus",
                "org.freedesktop.DBus.Properties",
                "Set",
                GLib.Variant(
                    "(ssv)",
                    ("org.a11y.Status", "IsEnabled", GLib.Variant("b", True)),
                ),
                None,
                Gio.DBusCallFlags.NONE,
                2000,
                None,
            )
    except Exception:
        pass


def _atspi():
    _ensure_a11y()
    try:
        import gi

        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi

        return Atspi
    except Exception:
        return None


def _info(acc, Atspi, origin=None):
    name = _safe(lambda: acc.get_name() or "", "")
    role = _safe(lambda: acc.get_role_name() or "", "")
    state_set = _safe(lambda: acc.get_state_set(), None)
    showing = _safe(
        lambda: bool(
            state_set
            and (
                state_set.contains(Atspi.StateType.SHOWING)
                or state_set.contains(Atspi.StateType.VISIBLE)
            )
        ),
        True,
    )
    editable = _safe(
        lambda: bool(state_set and state_set.contains(Atspi.StateType.EDITABLE)), False
    )
    focused = _safe(
        lambda: bool(state_set and state_set.contains(Atspi.StateType.FOCUSED)), False
    )
    rect = None
    for coord in (Atspi.CoordType.SCREEN, Atspi.CoordType.WINDOW):
        value = _safe(lambda c=coord: acc.get_extents(c), None)
        if value is not None:
            try:
                x, y, w, h = int(value.x), int(value.y), int(value.width), int(value.height)
            except Exception:
                continue
            if w > 0 and h > 0:
                if coord == Atspi.CoordType.WINDOW and origin is not None:
                    x += int(origin[0])
                    y += int(origin[1])
                rect = (x, y, w, h)
                break
    return {
        "name": str(name),
        "role": str(role),
        "showing": showing,
        "editable": editable,
        "focused": focused,
        "rect": rect,
    }


def _type_for(role, editable):
    if role == "text":
        return "Edit" if editable else "Text"
    if role == "password text":
        return "Edit"
    if role in ("label", "paragraph", "caption", "status bar", "tool tip"):
        return "Text"
    if role == "heading":
        return "Heading"
    return ROLE_MAP.get(role, role.title().replace(" ", "") if role else "Unknown")


def _children(acc, cap=60):
    count = _safe(lambda: int(acc.get_child_count()), 0) or 0
    out = []
    for index in range(min(count, cap)):
        child = _safe(lambda i=index: acc.get_child_at_index(i), None)
        if child is not None:
            out.append(child)
    return out


def _atspi_windows(Atspi, deadline=None):
    desktop = _safe(lambda: Atspi.get_desktop(0), None)
    if desktop is None:
        return []
    rows = []
    apps = _children(desktop, 80)
    for app in apps:
        if deadline and time.monotonic() > deadline:
            break
        app_name = _safe(lambda a=app: a.get_name() or "", "")
        pid = _safe(lambda a=app: int(a.get_process_id()), 0) or 0
        for win in _children(app, 20):
            if deadline and time.monotonic() > deadline:
                break
            info = _info(win, Atspi, origin=None)
            info["app"] = str(app_name)
            info["pid"] = pid
            info["accessible"] = win
            rows.append(info)
    return rows


def _match_accessible_window(rows, window):
    """Find the AT-SPI top-level window that corresponds to a KWin window."""
    if not rows:
        return None
    if not window:
        # No KWin metadata: choose a showing frame/dialog with content.
        for row in rows:
            if row["showing"] and row["role"] not in ("application", "desktop frame"):
                return row
        return rows[0]
    title = str(window.get("title") or "").lower().strip()
    app = str(window.get("app") or "").lower().strip()
    klass = str(window.get("class") or "").lower().strip()
    want_w = int(window.get("clientWidth") or window.get("width") or 0)
    want_h = int(window.get("clientHeight") or window.get("height") or 0)
    best = None
    best_rank = -1
    for row in rows:
        if row["role"] in ("application", "desktop frame"):
            continue
        name = row["name"].lower().strip()
        rapp = row.get("app", "").lower().strip()
        rank = 0
        if title and name:
            if name == title:
                rank = 5
            elif title in name or name in title:
                rank = 4
        if app and rapp:
            if rapp == app or rapp in app or app in rapp:
                rank = max(rank, 3)
            elif klass and (rapp == klass or klass in rapp or rapp in klass):
                rank = max(rank, 3)
        if klass and rapp and (rapp == klass or klass in rapp or rapp in klass):
            rank = max(rank, 3)
        if rank and row["rect"] and want_w and want_h:
            _, _, w, h = row["rect"]
            if abs(w - want_w) <= 40 and abs(h - want_h) <= 60:
                rank += 1
        if rank > best_rank:
            best_rank = rank
            best = row
    return best if best_rank > 0 else None


def _snapshot(accessible_window, window, Atspi, unnamed=False, limit=MAX_ELEMENTS):
    origin = None
    if window:
        origin = (
            window.get("clientX", window.get("x", 0)),
            window.get("clientY", window.get("y", 0)),
        )
    bounds = None
    if window:
        bounds = (
            int(window.get("x") or 0),
            int(window.get("y") or 0),
            int(window.get("width") or 0),
            int(window.get("height") or 0),
        )
    elements, texts, seen_text = [], [], set()
    element_names = set()
    has_password = False
    visited = 0
    stack = [(accessible_window, 0)]
    while stack and visited < MAX_NODES:
        if len(elements) >= limit and len(texts) >= MAX_TEXT:
            break
        acc, depth = stack.pop()
        visited += 1
        info = _info(acc, Atspi, origin)
        name, role = info["name"].strip(), info["role"]
        editable, showing, rect = info["editable"], info["showing"], info["rect"]
        kind = _type_for(role, editable)
        is_heading = role == "heading" or kind == "Heading"
        clickable = kind in CLICKABLE_TYPES
        password = role == "password text" or (
            kind in ("Edit", "Document") and bool(PASSWORD_NAME.search(name))
        )
        if password:
            has_password = True
        on_screen = False
        if rect:
            x, y, w, h = rect
            cx, cy = x + w // 2, y + h // 2
            if bounds and bounds[2] > 0 and bounds[3] > 0:
                bx, by, bw, bh = bounds
                on_screen = (
                    w > 0
                    and h > 0
                    and bx - 2 <= cx <= bx + bw + 2
                    and by - 2 <= cy <= by + bh + 2
                )
            else:
                on_screen = w > 0 and h > 0
        if showing and on_screen and rect:
            x, y, w, h = rect
            cx, cy = x + w // 2, y + h // 2
            if (name or (unnamed and clickable)) and (
                clickable or is_heading or password or (unnamed and False)
            ):
                if not (kind == "Document" and not name):
                    element = {
                        "name": name[:160],
                        "type": "Heading" if is_heading else kind,
                        "x": cx,
                        "y": cy,
                        "w": w,
                        "h": h,
                        "password": bool(password),
                    }
                    if unnamed and element["type"] == "Heading":
                        pass
                    else:
                        duplicate = False
                        if elements and elements[-1]["name"] == element["name"] and element["name"]:
                            if element["type"] in ("Link", "Button", "Edit") and elements[-1]["type"] in ("ListItem", "Heading", "Text"):
                                elements[-1] = element
                                duplicate = True
                            elif elements[-1]["type"] == element["type"]:
                                duplicate = True
                        if not duplicate and len(elements) < limit:
                            elements.append(element)
                            if element["name"]:
                                element_names.add(element["name"])
            if (
                not unnamed
                and not editable
                and role in ("label", "text", "paragraph", "caption")
                and 0 < len(name) <= 120
                and any(ch.isalnum() for ch in name)
                and name not in seen_text
                and name not in element_names
            ):
                seen_text.add(name)
                if len(texts) < MAX_TEXT:
                    texts.append(name)
        if depth < 22:
            kids = _children(acc, 80)
            for kid in reversed(kids):
                stack.append((kid, depth + 1))
    return {
        "elements": elements,
        "text": texts,
        "has_password": has_password,
    }


def _window_for_app(windows, app):
    want = str(app or "").strip().lower()
    if want in ("", "active", "current", "this"):
        return next((w for w in windows if w.get("active")), windows[0] if windows else None)
    want = want.removesuffix(".exe")
    best, best_rank = None, 0
    for win in windows:
        title = str(win.get("title") or "").lower()
        wapp = str(win.get("app") or "").lower()
        klass = str(win.get("class") or "").lower()
        app_hit = bool(want and (want in wapp or wapp in want or want in klass or klass in want))
        if app_hit and want in title:
            rank = 4
        elif title == want:
            rank = 3
        elif app_hit:
            rank = 2
        elif want in title:
            rank = 1
        else:
            rank = 0
        if rank > best_rank or (rank == best_rank and rank and win.get("active")):
            best, best_rank = win, rank
    return best


def _elements_action(req):
    exclude_pids = req.get("excludePids") or []
    exclude_titles = req.get("excludeTitles") or ["Robin Agent", "Robin Dive", "Robin Dive Overlay"]
    kwin = _kwin_windows(exclude_pids, exclude_titles)
    windows = kwin.get("windows") or []
    want = str(req.get("app") or "").strip()
    wanted_id = str(req.get("windowId") or "").strip()
    if wanted_id:
        window = next((w for w in windows if str(w.get("id")) == wanted_id), None)
        if window is None:
            return {"ok": False, "error": "I can't see that window anymore."}
    else:
        window = _window_for_app(windows, want)
    if window is None:
        if want:
            titles = ", ".join(str(w.get("title") or "?")[:50] for w in windows[:6]) or "none"
            return {
                "ok": False,
                "error": f"I can't see a window for {want}. Visible windows: {titles}.",
            }
        return {"ok": False, "error": "I can't see an active window."}
    Atspi = _atspi()
    if Atspi is None:
        return {
            "ok": True,
            "window": window,
            "elements": [],
            "text": [],
            "accessibility": False,
            "note": "Accessibility is unavailable; use point by sight or ask the owner.",
        }
    deadline = time.monotonic() + 4.0
    rows = _atspi_windows(Atspi, deadline)
    matched = _match_accessible_window(rows, window)
    if matched is None:
        return {
            "ok": True,
            "window": window,
            "elements": [],
            "text": [],
            "accessibility": False,
            "note": "This app does not expose an accessibility tree.",
        }
    snap = _snapshot(matched["accessible"], window, Atspi, unnamed=False)
    return {
        "ok": True,
        "window": window,
        "elements": snap["elements"],
        "text": snap["text"],
        "accessibility": True,
        "password": snap["has_password"],
    }


def _focused_action(req):
    Atspi = _atspi()
    if Atspi is None:
        return {"ok": True, "focused": None, "accessibility": False}
    kwin = _kwin_windows(
        req.get("excludePids") or [],
        req.get("excludeTitles") or ["Robin Agent", "Robin Dive", "Robin Dive Overlay"],
    )
    windows = kwin.get("windows") or []
    deadline = time.monotonic() + 3.5
    rows = _atspi_windows(Atspi, deadline)
    found = None
    assumed = None
    visited = 0
    for row in rows:
        if time.monotonic() > deadline or visited > 700:
            break
        if not row["showing"]:
            continue
        # Match KWin geometry for this accessible window when possible.
        window = None
        for win in windows:
            if str(win.get("title") or "").lower() == row["name"].lower() and row["name"]:
                window = win
                break
            if str(win.get("app") or "").lower() == row.get("app", "").lower() and win.get("active"):
                window = win
                break
        origin = None
        if window:
            origin = (window.get("clientX", window.get("x", 0)), window.get("clientY", window.get("y", 0)))
        stack = [(row["accessible"], 0)]
        while stack and visited < 800 and found is None:
            acc, depth = stack.pop()
            visited += 1
            info = _info(acc, Atspi, origin)
            if info["focused"]:
                kind = _type_for(info["role"], info["editable"])
                found = {
                    "name": info["name"][:160],
                    "type": kind,
                    "password": info["role"] == "password text"
                    or (kind in ("Edit", "Document") and bool(PASSWORD_NAME.search(info["name"]))),
                    "window": row["name"],
                    "app": row.get("app", ""),
                }
                if info["rect"]:
                    x, y, w, h = info["rect"]
                    found.update({"x": x + w // 2, "y": y + h // 2, "w": w, "h": h})
                break
            # KDE Wayland often does not expose the FOCUSED state over AT-SPI.
            # Keep the first editable control as a safe candidate for the caller.
            if info["editable"] and assumed is None and info["showing"]:
                kind = _type_for(info["role"], True)
                if kind in ("Edit", "Document"):
                    assumed = {
                        "name": info["name"][:160],
                        "type": kind,
                        "password": info["role"] == "password text"
                        or bool(PASSWORD_NAME.search(info["name"])),
                        "window": row["name"],
                        "app": row.get("app", ""),
                        "assumed": True,
                    }
                    if info["rect"]:
                        x, y, w, h = info["rect"]
                        assumed.update({"x": x + w // 2, "y": y + h // 2, "w": w, "h": h})
            if depth < 22:
                for kid in reversed(_children(acc, 80)):
                    stack.append((kid, depth + 1))
        if found:
            break
    if found is None and assumed is not None:
        found = assumed
    return {"ok": True, "focused": found, "accessibility": True}


def _marks_action(req):
    exclude_pids = req.get("excludePids") or []
    exclude_titles = req.get("excludeTitles") or ["Robin Agent", "Robin Dive", "Robin Dive Overlay"]
    kwin = _kwin_windows(exclude_pids, exclude_titles)
    windows = kwin.get("windows") or []
    window_id = req.get("windowId")
    window = next((w for w in windows if str(w.get("id")) == str(window_id)), None) if window_id else None
    if window is None:
        window = _window_for_app(windows, req.get("app") or "")
    if window is None:
        return {"ok": False, "error": "I can't see that window anymore."}
    screen = req.get("screen") if isinstance(req.get("screen"), dict) else None
    if not screen or not screen.get("name"):
        return {"ok": False, "error": "A selected screen is needed for a screenshot."}
    Atspi = _atspi()
    if Atspi is None:
        return {"ok": False, "error": "Accessibility is unavailable, so I can't mark controls."}
    rows = _atspi_windows(Atspi, time.monotonic() + 4.0)
    matched = _match_accessible_window(rows, window)
    if matched is None:
        return {"ok": False, "error": "This app does not expose controls I can mark."}
    snap = _snapshot(matched["accessible"], window, Atspi, unnamed=True, limit=MAX_MARKS)
    if snap["has_password"]:
        return {
            "ok": False,
            "error": "password",
            "message": "A password field is on screen, so I won't send a picture of it. Click it yourself.",
        }
    marks = [e for e in snap["elements"] if e["type"] != "Heading"][:MAX_MARKS]
    if not marks:
        return {"ok": False, "error": "I couldn't find any controls to mark in that window."}
    try:
        from PIL import Image, ImageDraw, ImageFont
        import screens
    except Exception as error:
        return {"ok": False, "error": f"Screenshot tools are unavailable: {error}"}
    try:
        native_w, native_h, stride, raw, fmt = screens.capture(str(screen["name"]))
        if fmt in (16, 17, 18, 19):
            image = Image.frombytes("RGBA", (native_w, native_h), raw, "raw", "RGBA", stride, 1)
        elif fmt in (4, 6):
            image = Image.frombytes("RGBA", (native_w, native_h), raw, "raw", "BGRA", stride, 1)
        else:
            image = Image.frombytes("RGBA", (native_w, native_h), raw, "raw", "RGBA", stride, 1)
        image = image.convert("RGB")
        logical_w = int(screen.get("width") or native_w)
        logical_h = int(screen.get("height") or native_h)
        if image.size != (logical_w, logical_h):
            image = image.resize((logical_w, logical_h), Image.Resampling.LANCZOS)
    except Exception as error:
        return {"ok": False, "error": f"Could not capture the screen: {error}"}
    sx, sy = int(screen.get("x") or 0), int(screen.get("y") or 0)
    # Crop to the window inside this selected screen.
    wx, wy = int(window.get("x") or 0), int(window.get("y") or 0)
    ww, wh = int(window.get("width") or 0), int(window.get("height") or 0)
    left, top = max(wx, sx), max(wy, sy)
    right, bottom = min(wx + ww, sx + logical_w), min(wy + wh, sy + logical_h)
    if right - left < 8 or bottom - top < 8:
        return {"ok": False, "error": "That window is not on the selected screen."}
    crop = image.crop((left - sx, top - sy, right - sx, bottom - sy))
    draw = ImageDraw.Draw(crop)
    font = None
    for path in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        if os.path.exists(path):
            try:
                font = ImageFont.truetype(path, 15)
                break
            except Exception:
                font = None
    if font is None:
        font = ImageFont.load_default()
    for index, mark in enumerate(marks, 1):
        x = int(mark["x"] - mark["w"] // 2 - left)
        y = int(mark["y"] - mark["h"] // 2 - top)
        x = max(0, min(crop.width - 18, x))
        y = max(0, min(crop.height - 18, y))
        label = str(index)
        try:
            tw = int(draw.textlength(label, font=font))
        except Exception:
            tw = 7 * len(label)
        draw.rectangle((x, y, x + tw + 5, y + 17), fill=(220, 0, 0))
        draw.text((x + 2, y + 1), label, fill="white", font=font)
    if crop.width > 1600:
        factor = 1600 / crop.width
        crop = crop.resize(
            (1600, max(1, round(crop.height * factor))), Image.Resampling.LANCZOS
        )
    buffer = io.BytesIO()
    crop.save(buffer, "JPEG", quality=85)
    return {
        "ok": True,
        "window": window,
        "image": "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii"),
        "width": crop.width,
        "height": crop.height,
        "marks": [
            {
                "n": index,
                "name": mark["name"],
                "type": mark["type"],
                "x": mark["x"],
                "y": mark["y"],
                "w": mark["w"],
                "h": mark["h"],
            }
            for index, mark in enumerate(marks, 1)
        ],
    }


def _selftest():
    exclude_titles = ["Robin Agent", "Robin Dive", "Robin Dive Overlay"]
    kwin = _kwin_windows([os.getpid()], exclude_titles)
    Atspi = _atspi()
    atspi_info = {"ok": False, "apps": 0, "windows": 0}
    if Atspi is not None:
        rows = _atspi_windows(Atspi, time.monotonic() + 3.0)
        atspi_info = {
            "ok": True,
            "apps": _safe(lambda: int(Atspi.get_desktop(0).get_child_count()), 0) or 0,
            "windows": len(rows),
        }
    focused = _focused_action({"excludeTitles": exclude_titles})
    return {
        "ok": True,
        "kwin": {
            "ok": bool(kwin.get("ok")),
            "windows": len(kwin.get("windows") or []),
            "active": kwin.get("active"),
            "cursor": kwin.get("cursor"),
            **({"error": kwin.get("error")} if kwin.get("error") else {}),
        },
        "atspi": atspi_info,
        "focused": focused.get("focused"),
    }


def main():
    args = sys.argv[1:]
    if "--selftest" in args:
        try:
            _json_out(_selftest())
            return 0
        except Exception as error:
            _json_out({"ok": False, "error": str(error)})
            return 1
    try:
        raw = sys.stdin.read()
        req = json.loads(raw) if raw.strip() else {}
        if not isinstance(req, dict):
            raise ValueError("Request must be a JSON object.")
        action = str(req.get("action") or "").strip().lower()
        if action == "windows":
            exclude_titles = req.get("excludeTitles") or ["Robin Agent", "Robin Dive", "Robin Dive Overlay"]
            result = _kwin_windows(req.get("excludePids") or [], exclude_titles)
        elif action == "focus":
            result = _kwin_focus(req.get("windowId") or req.get("window") or "")
        elif action == "elements":
            result = _elements_action(req)
        elif action == "focused":
            result = _focused_action(req)
        elif action == "marks":
            result = _marks_action(req)
        elif action == "cursor":
            kwin = _kwin_windows(
                req.get("excludePids") or [],
                req.get("excludeTitles") or ["Robin Agent", "Robin Dive", "Robin Dive Overlay"],
            )
            result = {"ok": bool(kwin.get("ok")), "cursor": kwin.get("cursor"), **({"error": kwin.get("error")} if kwin.get("error") else {})}
        else:
            result = {"ok": False, "error": "Unknown desktop action."}
    except Exception as error:
        result = {"ok": False, "error": str(error)}
    _json_out(result)
    return 0 if result.get("ok", True) else 1


if __name__ == "__main__":
    sys.exit(main())
