# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "pillow"]
# ///
"""grade.py <dir of one take> [out dir]: puts the exact brand colour back where the renderer's mask says so, keeping the light and shade of the render.
The film curve cannot show these colours at this brightness, so shade is read from the picture and colour from brand.json: the slab is the harness's gold, and it turns into the logo's cream during brand.json's "turn" (film seconds in takes S and L); in take B the mask is the path of the robot's motion, in gold."""

import sys, os, json, re, concurrent.futures as cf
import numpy as np
from PIL import Image, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
B = json.load(open(HERE + "/../scene/brand.json"))
rgb = lambda h: np.array([int(h[i : i + 2], 16) for i in (1, 3, 5)], np.float64) / 255
lin = lambda c: np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
enc = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.clip(c, 0, None) ** (1 / 2.4) - 0.055)
M1 = np.array(
    [
        [0.4122214708, 0.5363325363, 0.0514459929],
        [0.2119034982, 0.6806995451, 0.1073969566],
        [0.0883024619, 0.2817188376, 0.6299787005],
    ]
)
M2 = np.array(
    [
        [0.2104542553, 0.7936177850, -0.0040720468],
        [1.9779984951, -2.4285922050, 0.4505937099],
        [0.0259040371, 0.4072426305, -0.4328677989],
    ]
)
lab = lambda c: M2 @ np.cbrt(M1 @ c)
unlab = lambda l: np.linalg.solve(M1, np.linalg.solve(M2, l) ** 3)
A, C, GOLD = (lab(lin(rgb(B[k]))) for k in ("accent", "cream", "gold"))
REF, INK = (
    0.776,
    0.38,
)  # display brightness of the slab's and the tile's face, and of the mark, in full light: this becomes exactly the brand colour
x = np.linspace(0, 1, 1024)


def lut(yl, ref):
    g = np.clip(x / ref, 0, 1) ** 2.0
    return enc(
        np.stack([g * yl[i] + np.clip((x - ref) / (1 - ref), 0, 1) ** 1.25 * (1 - yl[i]) * 0.62 for i in range(3)], 1)
    ).astype(np.float32)


def turned(take, f):
    if take not in ("S", "L"):
        return 1.0 if take == "E" else 0.0
    v = min(1, max(0, (f / 24 - B["turn"][0]) / (B["turn"][1] - B["turn"][0])))
    return v * v * (3 - 2 * v)


def paint(im, out, m, L):
    """out moves towards the colour table L wherever the mask m is set; shade is read from im, the untouched render"""
    if not os.path.exists(m):
        return False
    k = np.asarray(Image.open(m).convert("L"), np.float32) / 255
    if k.max() < 0.004:
        return False
    ys, xs = np.where(k > 0.003)
    b = np.s_[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    s = im[b].astype(np.float32) / 255
    out[b] += (
        L[np.clip((s @ np.array([0.2126, 0.7152, 0.0722], np.float32) * 1023 + 0.5).astype(int), 0, 1023)] - s
    ) * k[b][..., None]
    return True


def path(im, out, m):
    """the path of the robot's motion in the exact gold. In front of the sun gold on gold would vanish, so the picture close to the line darkens there, and only there"""
    if not os.path.exists(m):
        return False
    M = Image.open(m).convert("L")
    k = np.asarray(M, np.float32) / 255
    if k.max() < 0.004:
        return False
    ys, xs = np.where(k > 0.003)
    W = M.width
    r = W / 1920 * 5
    e = int(r * 4)
    b = np.s_[max(0, ys.min() - e) : ys.max() + e + 1, max(0, xs.min() - e) : xs.max() + e + 1]
    s = im[b].astype(np.float32) / 255
    k = k[b]
    near = np.clip(
        np.asarray(Image.fromarray((k * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r)), np.float32)
        / 255
        * 2.6,
        0,
        1,
    )
    lum = s @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    far = (
        np.asarray(
            Image.fromarray((np.clip(lum, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r * 3)),
            np.float32,
        )
        / 255
    )
    hot = np.clip((far - 0.42) / 0.22, 0, 1)
    hot = hot * hot * (3 - 2 * hot)
    o = out[b] * (1 - (near * hot)[..., None] * np.array([0.46, 0.62, 0.74], np.float32))
    g = np.clip(lum / 0.70, 0, 1) ** 1.6
    core = enc(np.clip(unlab(GOLD), 0, 1)).astype(np.float32)
    out[b] = (
        o
        + (
            np.clip(
                core * g[..., None] + 0.10 * np.clip((lum - 0.8) / 0.2, 0, 1)[..., None] * (1 - hot[..., None]), 0, 1
            )
            - o
        )
        * np.clip(k * 1.15, 0, 1)[..., None]
    )
    return True


def one(a):
    p, m, q, u = a
    if os.path.exists(q) and os.path.getmtime(q) > os.path.getmtime(p):
        return 0
    im = np.asarray(Image.open(p).convert("RGB"))
    w = im.astype(np.float32) / 255
    hit = [
        path(im, w, m)
        if os.path.basename(os.path.dirname(p)).startswith("B")
        else paint(im, w, m, lut(np.clip(unlab(A + (C - A) * u), 0, 1), REF)),
        paint(im, w, m.replace("mask_acc", "mask_ink"), lut(lin(rgb(B["ink"])), INK)),
    ]
    if not any(hit):
        if os.path.exists(q):
            os.remove(q)
        os.link(p, q)
        return 0
    Image.fromarray(np.clip(w * 255 + 0.5, 0, 255).astype(np.uint8)).save(q, compress_level=1)
    return 1


if __name__ == "__main__":
    d = sys.argv[1].rstrip("/")
    o = sys.argv[2] if len(sys.argv) > 2 else d + "/g"
    os.makedirs(o, exist_ok=True)
    take = os.path.basename(d)
    J = [
        (
            f"{d}/{f}",
            f"{d}/mask_acc" + re.findall(r"\d+", f)[0] + ".png",
            f"{o}/{f}",
            turned(take, int(re.findall(r"\d+", f)[0])),
        )
        for f in sorted(os.listdir(d))
        if re.fullmatch(r"frame_\d+\.png", f)
    ]
    with cf.ProcessPoolExecutor(6) as ex:
        print("graded", sum(ex.map(one, J, chunksize=4)), "of", len(J))
