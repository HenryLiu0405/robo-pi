#!/usr/bin/env python3
"""Render one printed TUI frame (ANSI/SGR text from `robo-pi ... --print --images halfblock`) to a PNG.

Usage: ansi2png.py FRAME.ans OUT.png [--theme light|dark] [--title TEXT] [--font-size 17] [--line-height 22]
                   [--width 1600] [--height 1002] [--cols N] [--rows N] [--title-height 40]

Text is set in DejaVu Sans Mono (Bold for SGR 1, Oblique for SGR 3); glyphs the mono face lacks fall back to
DejaVu Sans, centred in the cell. Foreground and background colours (basic, 256-colour and 24-bit) are honoured;
SGR 2 dims the foreground toward the background, SGR 4 underlines, SGR 7 swaps the two. A half-block camera cell
(the character ▀ with both colours set) is drawn as two colour blocks, the foreground on top. The frame is centred
in a window of --width x --height with a title bar, so it matches the terminal screenshots the site already uses.
Needs Pillow; works with Pillow 5 on Python 3.6.
"""
import argparse
import re
import struct

from PIL import Image, ImageDraw, ImageFont

FONTS = "/usr/share/fonts/dejavu/"
CSI = re.compile(r"\x1b\[([0-9;?]*)([A-Za-z])")
OSC = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
OTHER = re.compile(r"\x1b[^\[\]]")

BASIC = ["#000000", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5",
         "#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#ffffff"]

# Window colours sampled from the existing screenshots in site/public/img/tui/.
THEMES = {
    "dark": {"bg": (22, 25, 30), "fg": (212, 212, 212), "bar": (44, 43, 53), "title": (168, 168, 180)},
    "light": {"bg": (250, 249, 249), "fg": (46, 46, 46), "bar": (222, 220, 227), "title": (78, 78, 90)},
}
LIGHTS = [(255, 95, 87), (254, 188, 46), (40, 200, 64)]


def hex_rgb(s):
    return tuple(int(s[i:i + 2], 16) for i in (1, 3, 5))


def xterm256(n):
    if n < 16:
        return hex_rgb(BASIC[n])
    if n < 232:
        n -= 16
        lv = [0, 95, 135, 175, 215, 255]
        return (lv[n // 36], lv[(n // 6) % 6], lv[n % 6])
    v = 8 + (n - 232) * 10
    return (v, v, v)


def parse_sgr(params, st):
    p = [int(x) if x else 0 for x in params.split(";")] if params else [0]
    i = 0
    while i < len(p):
        c = p[i]
        if c == 0: st.update(fg=None, bg=None, b=False, d=False, i=False, u=False, r=False)
        elif c == 1: st["b"] = True
        elif c == 2: st["d"] = True
        elif c == 3: st["i"] = True
        elif c == 4: st["u"] = True
        elif c == 7: st["r"] = True
        elif c == 22: st["b"] = st["d"] = False
        elif c == 23: st["i"] = False
        elif c == 24: st["u"] = False
        elif c == 27: st["r"] = False
        elif 30 <= c <= 37: st["fg"] = hex_rgb(BASIC[c - 30])
        elif 90 <= c <= 97: st["fg"] = hex_rgb(BASIC[c - 90 + 8])
        elif 40 <= c <= 47: st["bg"] = hex_rgb(BASIC[c - 40])
        elif 100 <= c <= 107: st["bg"] = hex_rgb(BASIC[c - 100 + 8])
        elif c == 39: st["fg"] = None
        elif c == 49: st["bg"] = None
        elif c in (38, 48):
            key = "fg" if c == 38 else "bg"
            if i + 1 < len(p) and p[i + 1] == 2 and i + 4 < len(p):
                st[key] = (p[i + 2], p[i + 3], p[i + 4]); i += 4
            elif i + 1 < len(p) and p[i + 1] == 5 and i + 2 < len(p):
                st[key] = xterm256(p[i + 2]); i += 2
        i += 1


def cells_of(text):
    """Grid of (char, style dict) per line, with escape sequences applied."""
    text = OTHER.sub("", OSC.sub("", text))
    st = dict(fg=None, bg=None, b=False, d=False, i=False, u=False, r=False)
    lines, cur, pos = [], [], 0

    def emit(chunk):
        nonlocal cur
        for ch in chunk:
            if ch == "\n":
                lines.append(cur); cur = []
            elif ch == "\r":
                continue
            else:
                cur.append((ch, dict(st)))

    for m in CSI.finditer(text):
        if m.start() > pos:
            emit(text[pos:m.start()])
        pos = m.end()
        if m.group(2) == "m":
            parse_sgr(m.group(1), st)
    if pos < len(text):
        emit(text[pos:])
    if cur:
        lines.append(cur)
    while lines and not "".join(c for c, _ in lines[-1]).strip():
        lines.pop()
    return lines


def cmap_codepoints(path):
    """Set of code points a TrueType font covers (cmap formats 4 and 12)."""
    data = open(path, "rb").read()
    num = struct.unpack(">H", data[4:6])[0]
    tables = {}
    for i in range(num):
        tag, _, off, length = struct.unpack(">4sIII", data[12 + 16 * i:28 + 16 * i])
        tables[tag.decode("latin1")] = (off, length)
    off, _ = tables["cmap"]
    n = struct.unpack(">H", data[off + 2:off + 4])[0]
    subs = {}
    for i in range(n):
        pid, eid, so = struct.unpack(">HHI", data[off + 4 + 8 * i:off + 12 + 8 * i])
        subs[(pid, eid)] = off + so
    covered = set()
    for key in ((3, 10), (0, 4), (3, 1), (0, 3)):
        if key not in subs:
            continue
        s = subs[key]
        fmt = struct.unpack(">H", data[s:s + 2])[0]
        if fmt == 12:
            groups = struct.unpack(">I", data[s + 12:s + 16])[0]
            for g in range(groups):
                a, b, _ = struct.unpack(">III", data[s + 16 + 12 * g:s + 28 + 12 * g])
                covered.update(range(a, b + 1))
        elif fmt == 4:
            seg = struct.unpack(">H", data[s + 6:s + 8])[0] // 2
            ends = struct.unpack(">%dH" % seg, data[s + 14:s + 14 + 2 * seg])
            starts = struct.unpack(">%dH" % seg, data[s + 16 + 2 * seg:s + 16 + 4 * seg])
            for a, b in zip(starts, ends):
                if a != 0xFFFF:
                    covered.update(range(a, b + 1))
        if covered:
            break
    return covered


def block_regions(lines, cols, rows):
    """Bounding boxes (r0, c0, r1, c1) of each connected group of half-block cells, left to right."""
    cells = {(r, c) for r, line in enumerate(lines[:rows]) for c, (ch, st) in enumerate(line[:cols])
             if ch == "▀" and st["fg"] and st["bg"]}
    boxes = []
    while cells:
        stack = [cells.pop()]
        group = []
        while stack:
            r, c = stack.pop()
            group.append((r, c))
            for n in ((r + 1, c), (r - 1, c), (r, c + 1), (r, c - 1)):
                if n in cells:
                    cells.remove(n); stack.append(n)
        boxes.append((min(r for r, _ in group), min(c for _, c in group), max(r for r, _ in group), max(c for _, c in group)))
    return sorted(boxes, key=lambda b: (b[1], b[0]))


def blend(a, b, t):
    return tuple(round(a[i] * (1 - t) + b[i] * t) for i in range(3))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("frame")
    ap.add_argument("out")
    ap.add_argument("--theme", default="dark", choices=("dark", "light"))
    ap.add_argument("--title", default="robo-pi")
    ap.add_argument("--font-size", type=int, default=17)
    ap.add_argument("--line-height", type=int, default=22)
    ap.add_argument("--width", type=int, default=1600)
    ap.add_argument("--height", type=int, default=1002)
    ap.add_argument("--cols", type=int, default=0)
    ap.add_argument("--rows", type=int, default=0)
    ap.add_argument("--title-height", type=int, default=40)
    ap.add_argument("--camera", action="append", default=[],
                    help="Image to paste over the n-th half-block thumbnail (left to right, top to bottom), "
                         "as a graphics-protocol terminal would show the real frame; repeatable")
    a = ap.parse_args()

    theme = THEMES[a.theme]
    text = open(a.frame, encoding="utf-8", errors="replace").read()
    lines = cells_of(text)
    cols = a.cols or max((len(l) for l in lines), default=0)
    rows = a.rows or len(lines)

    size = a.font_size
    fonts = {
        (False, False): ImageFont.truetype(FONTS + "DejaVuSansMono.ttf", size),
        (True, False): ImageFont.truetype(FONTS + "DejaVuSansMono-Bold.ttf", size),
        (False, True): ImageFont.truetype(FONTS + "DejaVuSansMono-Oblique.ttf", size),
        (True, True): ImageFont.truetype(FONTS + "DejaVuSansMono-BoldOblique.ttf", size),
    }
    fallback = {
        False: ImageFont.truetype(FONTS + "DejaVuSans.ttf", size),
        True: ImageFont.truetype(FONTS + "DejaVuSans-Bold.ttf", size),
    }
    mono_cov = cmap_codepoints(FONTS + "DejaVuSansMono.ttf")
    cw = fonts[(False, False)].getsize("M")[0]
    lh = a.line_height
    x0 = (a.width - cols * cw) // 2
    y0 = a.title_height + (a.height - a.title_height - rows * lh) // 2
    # Vertical offset so the mono glyph box sits centred in the line.
    glyph_h = fonts[(False, False)].getsize("Mg")[1]
    ty = max(0, (lh - glyph_h) // 2)

    im = Image.new("RGB", (a.width, a.height), theme["bg"])
    d = ImageDraw.Draw(im)
    # Title bar with three window lights and a centred title.
    d.rectangle([0, 0, a.width, a.title_height - 1], fill=theme["bar"])
    for i, c in enumerate(LIGHTS):
        cx, cy, r = 22 + 20 * i, a.title_height // 2, 6
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=c)
    tf = ImageFont.truetype(FONTS + "DejaVuSansMono.ttf", 15)
    tw, th = tf.getsize(a.title)
    d.text(((a.width - tw) // 2, (a.title_height - th) // 2 - 1), a.title, font=tf, fill=theme["title"])

    for r, line in enumerate(lines[:rows]):
        y = y0 + r * lh
        for c, (ch, st) in enumerate(line[:cols]):
            x = x0 + c * cw
            fg, bg = st["fg"] or theme["fg"], st["bg"]
            if st["r"]:
                fg, bg = (bg or theme["bg"]), (st["fg"] or theme["fg"])
            if ch == "▀" and st["fg"] and st["bg"]:
                top, bottom = (st["bg"], st["fg"]) if st["r"] else (st["fg"], st["bg"])
                d.rectangle([x, y, x + cw - 1, y + lh // 2 - 1], fill=top)
                d.rectangle([x, y + lh // 2, x + cw - 1, y + lh - 1], fill=bottom)
                continue
            if bg:
                d.rectangle([x, y, x + cw - 1, y + lh - 1], fill=bg)
            if st["d"]:
                fg = blend(fg, bg or theme["bg"], 0.45)
            if st["u"]:
                d.line([x, y + lh - 3, x + cw - 1, y + lh - 3], fill=fg)
            if ch == " " or ch == "\t":
                continue
            if ord(ch) in mono_cov:
                d.text((x, y + ty), ch, font=fonts[(st["b"], st["i"])], fill=fg)
            else:
                f = fallback[st["b"]]
                w = f.getsize(ch)[0]
                d.text((x + max(0, (cw - w) // 2), y + ty), ch, font=f, fill=fg)

    if a.camera:
        for box, path in zip(block_regions(lines, cols, rows), a.camera):
            r0, c0, r1, c1 = box
            px = [x0 + c0 * cw, y0 + r0 * lh, x0 + (c1 + 1) * cw, y0 + (r1 + 1) * lh]
            d.rectangle([px[0], px[1], px[2] - 1, px[3] - 1], fill=theme["bg"])
            cam = Image.open(path).convert("RGB")
            scale = min((px[2] - px[0]) / cam.width, (px[3] - px[1]) / cam.height)
            cam = cam.resize((max(1, round(cam.width * scale)), max(1, round(cam.height * scale))), Image.LANCZOS)
            im.paste(cam, (px[0], px[1]))

    im.save(a.out, "PNG", optimize=True)
    print("%s: %d cols x %d rows, cell %dx%d, origin (%d, %d)" % (a.out, cols, rows, cw, lh, x0, y0))


if __name__ == "__main__":
    main()
