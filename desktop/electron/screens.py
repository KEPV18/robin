#!/usr/bin/python3
"""Capture every enabled monitor through KWin's ScreenShot2 service.

No arguments prints a JSON list:
  [{"name", "label", "width", "height", "image": "data:image/jpeg;base64,..."}, ...]
Each capture is taken at native resolution, then reduced to at most 1920 px wide for the preview.

Single-screen mode (--screen NAME, or any of --grid/--max-width/--quality) prints one JSON object
with logical geometry, a JPEG preview and, with --grid N, a clean coordinate grid drawn every N
logical pixels so a vision model can read local x,y coordinates directly.
"""
import argparse
import base64
import io
import json
import os
import select
import subprocess
import sys
import time

MAX_WIDTH = 1920
JPEG_QUALITY = 84
GRID_MAX_WIDTH = 1280
GRID_QUALITY = 82
READ_TIMEOUT = 12.0


def outputs():
    out = subprocess.check_output(["kscreen-doctor", "-j"], timeout=8)
    data = json.loads(out)
    rows = []
    for output in data.get("outputs", []):
        if not output.get("enabled") or not output.get("connected"):
            continue
        name = output.get("name")
        if not name:
            continue
        pos = output.get("pos") or {}
        size = output.get("size") or {}
        scale = float(output.get("scale") or 1) or 1.0
        logical = (max(1, round(size.get("width", 1) / scale)), max(1, round(size.get("height", 1) / scale)))
        x, y = int(pos.get("x") or 0), int(pos.get("y") or 0)
        rows.append({
            "name": name,
            "label": f"{name} · {logical[0]}×{logical[1]} at {x},{y}",
            "priority": int(output.get("priority") or 0),
            "id": int(output.get("id") or 0),
            "x": x,
            "y": y,
            "logicalWidth": logical[0],
            "logicalHeight": logical[1],
        })
    rows.sort(key=lambda r: (r["priority"], r["id"]))
    return rows


def capture(name):
    import gi
    gi.require_version("Gio", "2.0")
    gi.require_version("GLib", "2.0")
    from gi.repository import Gio, GLib

    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    read_fd, write_fd = os.pipe()
    os.set_blocking(read_fd, False)
    try:
        fds = Gio.UnixFDList.new()
        fds.append(write_fd)
        options = {"native-resolution": GLib.Variant("b", True)}
        res, out_fd_list = bus.call_with_unix_fd_list_sync(
            "org.kde.KWin",
            "/org/kde/KWin/ScreenShot2",
            "org.kde.KWin.ScreenShot2",
            "CaptureScreen",
            GLib.Variant("(sa{sv}h)", (name, options, 0)),
            GLib.VariantType.new("(a{sv})"),
            Gio.DBusCallFlags.NONE,
            5000,
            fds,
            None,
        )
        meta = res.unpack()[0]
        width, height = int(meta["width"]), int(meta["height"])
        stride = int(meta.get("stride") or width * 4)
        if width <= 0 or height <= 0 or stride < width * 4:
            raise RuntimeError("KWin returned an empty screen")
        needed = stride * height
        chunks, total, deadline = [], 0, time.monotonic() + READ_TIMEOUT
        while total < needed:
            left = deadline - time.monotonic()
            if left <= 0:
                raise TimeoutError("Timed out reading the screenshot")
            ready, _, _ = select.select([read_fd], [], [], left)
            if not ready:
                raise TimeoutError("Timed out reading the screenshot")
            chunk = os.read(read_fd, min(1 << 20, needed - total))
            if not chunk:
                raise RuntimeError("Screenshot pipe closed early")
            chunks.append(chunk)
            total += len(chunk)
        raw = b"".join(chunks)
    finally:
        os.close(write_fd)
        os.close(read_fd)
    return width, height, stride, raw, int(meta.get("format") or 16)


def pil_image(width, height, stride, raw, fmt):
    from PIL import Image
    # KWin sends RGBX/RGBA in 8-bit channels; the alpha byte is unused for a monitor capture.
    if fmt in (4, 6):
        image = Image.frombytes("RGBA", (width, height), raw, "raw", "BGRA", stride, 1)
    else:
        image = Image.frombytes("RGBA", (width, height), raw, "raw", "RGBA", stride, 1)
    return image.convert("RGB")


def draw_grid(image, logical_width, logical_height, step):
    """Label a coordinate grid on the preview in local logical pixel coordinates."""
    from PIL import Image, ImageDraw, ImageFont

    step = max(16, int(step))
    logical_width = max(1, int(round(logical_width)))
    logical_height = max(1, int(round(logical_height)))
    overlay = Image.new("RGBA", image.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    sx = image.width / logical_width
    sy = image.height / logical_height
    xs = list(range(0, logical_width, step))
    ys = list(range(0, logical_height, step))
    line = (255, 64, 64, 150)
    for x in xs:
        px = int(round(x * sx))
        draw.line([(px, 0), (px, image.height - 1)], fill=line, width=1)
    for y in ys:
        py = int(round(y * sy))
        draw.line([(0, py), (image.width - 1, py)], fill=line, width=1)

    font = None
    for path in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        if os.path.exists(path):
            try:
                font = ImageFont.truetype(path, 12)
                break
            except Exception:
                font = None
    if font is None:
        font = ImageFont.load_default()
    for x in xs:
        for y in ys:
            px = int(round(x * sx)) + 2
            py = int(round(y * sy)) + 2
            label = f"{x},{y}"
            try:
                tw = int(draw.textlength(label, font=font))
            except Exception:
                tw = 7 * len(label)
            if px + tw + 4 > image.width:
                px = max(2, int(round(x * sx)) - tw - 6)
            if py + 16 > image.height:
                py = max(2, int(round(y * sy)) - 16)
            draw.rectangle((px - 1, py - 1, px + tw + 2, py + 13), fill=(0, 0, 0, 170))
            draw.text((px, py), label, fill=(255, 238, 170, 255), font=font)
    merged = Image.alpha_composite(image.convert("RGBA"), overlay)
    return merged.convert("RGB")


def encode(width, height, stride, raw, fmt, *, max_width=MAX_WIDTH, quality=JPEG_QUALITY,
           logical=None, grid=0):
    from PIL import Image
    image = pil_image(width, height, stride, raw, fmt)
    logical_w, logical_h = (int(logical[0]), int(logical[1])) if logical else (width, height)
    if image.size != (logical_w, logical_h):
        image = image.resize((logical_w, logical_h), Image.Resampling.LANCZOS)
    if image.width > max_width:
        target = (max_width, max(1, round(image.height * max_width / image.width)))
        image = image.resize(target, Image.Resampling.LANCZOS)
    grid_info = None
    if grid and int(grid) > 0:
        step = max(16, int(grid))
        image = draw_grid(image, logical_w, logical_h, step)
        grid_info = {
            "step": step,
            "width": logical_w,
            "height": logical_h,
            "cols": (logical_w + step - 1) // step,
            "rows": (logical_h + step - 1) // step,
        }
    buffer = io.BytesIO()
    image.save(buffer, "JPEG", quality=max(20, min(95, int(quality))), optimize=True)
    out = {
        "width": image.width,
        "height": image.height,
        "imageWidth": image.width,
        "imageHeight": image.height,
        "image": "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii"),
    }
    if grid:
        out["grid"] = grid_info
    return out


def single(row, *, grid=0, max_width=None, quality=None):
    width, height, stride, raw, fmt = capture(row["name"])
    logical = (row["logicalWidth"], row["logicalHeight"])
    shot = encode(
        width, height, stride, raw, fmt,
        max_width=max_width or (GRID_MAX_WIDTH if grid else MAX_WIDTH),
        quality=quality or (GRID_QUALITY if grid else JPEG_QUALITY),
        logical=logical,
        grid=grid or 0,
    )
    return {
        "ok": True,
        "name": row["name"],
        "label": row["label"],
        "x": row["x"],
        "y": row["y"],
        "width": row["logicalWidth"],
        "height": row["logicalHeight"],
        "logicalWidth": row["logicalWidth"],
        "logicalHeight": row["logicalHeight"],
        **shot,
    }


def main():
    parser = argparse.ArgumentParser(add_help=True)
    parser.add_argument("--screen")
    parser.add_argument("--grid", type=int)
    parser.add_argument("--max-width", type=int)
    parser.add_argument("--quality", type=int)
    args = parser.parse_args()
    single_mode = any(value is not None for value in (args.screen, args.grid, args.max_width, args.quality))
    try:
        rows = outputs()
    except Exception as error:
        print(json.dumps({"ok": False, "error": f"Could not list monitors: {error}"}, ensure_ascii=False))
        return 1
    if single_mode:
        if not rows:
            print(json.dumps({"ok": False, "error": "No enabled monitor was found."}, ensure_ascii=False))
            return 1
        row = rows[0]
        if args.screen:
            wanted = str(args.screen).strip()
            row = next((r for r in rows if r["name"] == wanted), None)
            if row is None:
                names = ", ".join(r["name"] for r in rows)
                print(json.dumps({"ok": False, "error": f"Screen {wanted} was not found. Screens: {names}."}, ensure_ascii=False))
                return 1
        try:
            print(json.dumps(single(row, grid=args.grid, max_width=args.max_width, quality=args.quality), ensure_ascii=False))
            return 0
        except Exception as error:
            print(json.dumps({"ok": False, "error": f"Could not capture {row['name']}: {error}"}, ensure_ascii=False))
            return 1

    result, errors = [], []
    for row in rows:
        try:
            width, height, stride, raw, fmt = capture(row["name"])
            shot = encode(width, height, stride, raw, fmt)
            label = row["label"] + f" · preview {shot['width']}×{shot['height']}"
            result.append({**row, **shot, "label": label})
        except Exception as error:
            errors.append(f"{row['name']}: {error}")
    if not result:
        detail = "; ".join(errors[:4]) or "no enabled monitor"
        print(json.dumps({"error": f"No screen captured ({detail})"}, ensure_ascii=False))
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
