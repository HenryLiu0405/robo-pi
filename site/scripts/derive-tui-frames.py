#!/usr/bin/env python3
"""Turn printed TUI frames (ANSI text from `robo-pi watch --play --step N --print --images halfblock`)
into JSON the site animates.

Usage: derive-tui-frames.py FRAMES_DIR TRIAL_RESOURCES_DIR OUT_DIR
Reads FRAMES_DIR/{light,dark}-NNN.ans and writes OUT_DIR/{light,dark}.json:
  {"cols": C, "rows": R, "css": ".c1{color:#..}...", "lines": [html, ...],
   "frames": [{"step": N, "l": [line index, ...], "cam": {"row", "rows", "col", "cols", "src"}}]}
Lines are shared between frames, each distinct style is one class, and the half-block camera thumbnail
is blanked and replaced by the recorded JPEG (cam.src) the site overlays at the same cells.
"""
import html, json, os, re, sys

CSI = re.compile(r"\x1b\[([0-9;?]*)([A-Za-z])")
OSC = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
OTHER = re.compile(r"\x1b[^\[\]]")
TAG = re.compile(r"<[^>]+>")
RECEIPT = re.compile(r"RECEIPT\s+([0-9a-f]{4})…([0-9a-f]{4})")

BASIC = ["#000000", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5",
         "#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#ffffff"]
PLAIN = (None, None, False, False, False, False, False)


def xterm256(n):
    if n < 16:
        return BASIC[n]
    if n < 232:
        n -= 16
        lv = [0, 95, 135, 175, 215, 255]
        return "#%02x%02x%02x" % (lv[n // 36], lv[(n // 6) % 6], lv[n % 6])
    v = 8 + (n - 232) * 10
    return "#%02x%02x%02x" % (v, v, v)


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
        elif 30 <= c <= 37: st["fg"] = BASIC[c - 30]
        elif 90 <= c <= 97: st["fg"] = BASIC[c - 90 + 8]
        elif 40 <= c <= 47: st["bg"] = BASIC[c - 40]
        elif 100 <= c <= 107: st["bg"] = BASIC[c - 100 + 8]
        elif c == 39: st["fg"] = None
        elif c == 49: st["bg"] = None
        elif c in (38, 48):
            key = "fg" if c == 38 else "bg"
            if i + 1 < len(p) and p[i + 1] == 2 and i + 4 < len(p):
                st[key] = "#%02x%02x%02x" % (p[i + 2], p[i + 3], p[i + 4]); i += 4
            elif i + 1 < len(p) and p[i + 1] == 5 and i + 2 < len(p):
                st[key] = xterm256(p[i + 2]); i += 2
        i += 1


def key_of(st):
    return (st["fg"], st["bg"], st["b"], st["d"], st["i"], st["u"], st["r"])


def runs(text):
    """Yield (style key, text) runs for one frame, with cursor/OSC sequences dropped."""
    text = OTHER.sub("", OSC.sub("", text))
    st = dict(fg=None, bg=None, b=False, d=False, i=False, u=False, r=False)
    pos = 0
    for m in CSI.finditer(text):
        if m.start() > pos:
            yield key_of(st), text[pos:m.start()]
        pos = m.end()
        if m.group(2) == "m":
            parse_sgr(m.group(1), st)
    if pos < len(text):
        yield key_of(st), text[pos:]


def frame_lines(text, classes):
    """Return (html lines, plain lines) for one frame; half-block cells become plain spaces."""
    html_lines, plain_lines = [], []
    cur_html, cur_plain, cur_key = [], [], None
    def close():
        nonlocal cur_key
        if cur_key is not None:
            cur_html.append("</i>"); cur_key = None
    def emit(k, s):
        nonlocal cur_key
        if k != cur_key:
            close()
            if k != PLAIN:
                cur_html.append('<i class="c%d">' % classes.setdefault(k, len(classes) + 1)); cur_key = k
        cur_html.append(html.escape(s, quote=False))
        cur_plain.append(s)
    for k, chunk in runs(text):
        if "▀" in chunk:
            k, chunk = PLAIN, chunk.replace("▀", " ")
        parts = chunk.split("\n")
        for j, part in enumerate(parts):
            if j:
                close(); html_lines.append("".join(cur_html)); plain_lines.append("".join(cur_plain))
                cur_html, cur_plain = [], []
            if part:
                emit(k, part)
    close()
    if cur_html or cur_plain:
        html_lines.append("".join(cur_html)); plain_lines.append("".join(cur_plain))
    while html_lines and not plain_lines[-1].strip():
        html_lines.pop(); plain_lines.pop()
    return html_lines, plain_lines


def block_region(text):
    """Rows and columns of the half-block thumbnail, from the raw frame."""
    plain = CSI.sub("", OTHER.sub("", OSC.sub("", text))).split("\n")
    rows = [(r, l.index("▀"), l.rindex("▀")) for r, l in enumerate(plain) if "▀" in l]
    if not rows:
        return None
    return {"row": rows[0][0], "rows": len(rows), "col": min(r[1] for r in rows), "cols": max(r[2] for r in rows) - min(r[1] for r in rows) + 1}


def css_for(classes):
    out = []
    for (fg, bg, b, d, i, u, r), n in classes.items():
        if r: fg, bg = bg, fg
        decl = []
        if fg: decl.append("color:%s" % fg)
        if bg: decl.append("background:%s" % bg)
        if b: decl.append("font-weight:700")
        if d: decl.append("opacity:.6")
        if i: decl.append("font-style:italic")
        if u: decl.append("text-decoration:underline")
        out.append(".c%d{%s}" % (n, ";".join(decl)))
    return "".join(out)


def receipt_steps(resources):
    """request_id -> control steps of the observation its receipt returned."""
    obs = {}
    for line in open(os.path.join(resources, "observations.jsonl")):
        d = json.loads(line)
        obs[d["id"]] = d.get("meta", {}).get("control_steps")
    out = {}
    for line in open(os.path.join(resources, "receipts.jsonl")):
        d = json.loads(line)
        if d.get("observation") in obs and d.get("request_id"):
            out[d["request_id"][:4] + d["request_id"][-4:]] = obs[d["observation"]]
    return out


def main(src, resources, dst):
    os.makedirs(dst, exist_ok=True)
    steps_of = receipt_steps(resources)
    for theme in ("light", "dark"):
        names = sorted(n for n in os.listdir(src) if n.startswith(theme + "-") and n.endswith(".ans"))
        classes, lines, index, frames, rows, cols = {}, [], {}, [], 0, 0
        for n in names:
            raw = open(os.path.join(src, n), encoding="utf-8", errors="replace").read()
            if not raw.strip():
                continue
            hl, pl = frame_lines(raw, classes)
            rows = max(rows, len(hl)); cols = max(cols, max(len(l) for l in pl))
            idx = []
            for h in hl:
                if h not in index:
                    index[h] = len(lines); lines.append(h)
                idx.append(index[h])
            f = {"step": int(n.split("-")[1].split(".")[0]), "l": idx}
            cam = block_region(raw)
            if cam:
                m = RECEIPT.search("\n".join(pl))
                cs = steps_of.get(m.group(1) + m.group(2)) if m else 0
                if cs is None: cs = 0
                cam["src"] = "/img/dev3/obs/%03d-agent.jpg" % cs
                f["cam"] = cam
            frames.append(f)
        data = {"cols": cols, "rows": rows, "css": css_for(classes), "lines": lines, "frames": frames}
        out = os.path.join(dst, theme + ".json")
        json.dump(data, open(out, "w"), separators=(",", ":"), ensure_ascii=False)
        print(theme, len(frames), "frames", rows, "rows", cols, "cols", len(lines), "unique lines", len(classes), "styles", os.path.getsize(out) // 1024, "KB")


if __name__ == "__main__":
    main(*sys.argv[1:4])
