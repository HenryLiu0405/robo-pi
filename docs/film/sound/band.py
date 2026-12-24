# Instruments of the score: synthesized ones from music.py plus recorded orchestra notes (VSCO 2 Community Edition, CC0).
import numpy as np, json, os, warnings
from functools import lru_cache
from scipy.io import wavfile
from scipy.ndimage import map_coordinates
from scipy.signal import fftconvolve, butter, sosfilt, resample_poly
from music import SR, B, rng, lp, hp, hz, env, pad, pluck, kick, hat, clap, bass, CH

warnings.filterwarnings("ignore")
R = json.load(open("samples.json"))
OCT = dict(vln=12, vla=12, vc=12, cb=12, mar=12, glk=12, vcs=12, vls=12, hrp=0, pno=0)
BANK = {}
for p, r in R.items():
    if "name" not in r:
        continue
    f = (r["midi"] - r["name"] + 6) % 12 - 6
    f = f if abs(f) < 0.5 else 0
    BANK.setdefault(r["k"], []).append((r["name"] + OCT[r["k"]] + f, p, r["on"], r["n"]))


@lru_cache(None)
def raw(p):
    sr, x = wavfile.read(p)
    x = x.astype(np.float64) / (32768 if x.dtype == np.int16 else 2147483648)
    return sr, (x if x.ndim == 2 else np.stack([x, x], 1)).T


@lru_cache(None)
def lvl(p, on, sus):
    sr, x = raw(p)
    m = x.mean(0)
    a = int((on + (0.6 if sus else 0)) * sr)
    return np.sqrt((m[a : a + int((2.0 if sus else 0.25) * sr)] ** 2).mean()) + 1e-9


def note(k, m, dur, g=1.0, soft=False, att=0.004, rel=0.12, sus=True):
    """one recorded note, moved from the nearest one, cut to dur and level-matched"""
    c = [q for q in BANK[k] if (("_v1" in q[3]) == soft or k in ("mar", "glk", "hrp", "pno"))]
    mm, p, on, _ = min(c, key=lambda q: abs(q[0] - m))
    sr, x = raw(p)
    st = sr / SR * 2 ** ((m - mm) / 12)
    n = int((dur + rel) * SR)
    i = max(0, on - 0.012) * sr + np.arange(n) * st
    i = i[i < x.shape[1] - 2]
    n = len(i)
    y = np.stack([map_coordinates(ch, [i], order=3, mode="nearest") for ch in x]) * (0.1 / lvl(p, on, sus)) * g
    t = np.arange(n) / SR
    return y * np.minimum(t / att, 1) * np.clip((n / SR - t) / rel, 0, 1) ** 1.4


def section(m):
    return "cb" if m < 41 else "vc" if m < 55 else "vla" if m < 64 else "vln"


def width(y, pan):  # keeps the recorded room, leans it to a seat
    a = (pan + 1) * np.pi / 4
    return np.stack([y[0] * np.cos(a) * 1.3 + y[1] * 0.12, y[1] * np.sin(a) * 1.3 + y[0] * 0.12])


SEAT = dict(vln=-0.35, vla=0.1, vc=0.35, cb=0.45)


def strings(notes, dur, g=1.0, soft=True, att=0.5, rel=0.6, shape=None):
    n = int((dur + rel) * SR)
    o = np.zeros((2, n))
    for m in notes:
        k = section(m)
        y = width(note(k, m, dur, (0.9 if k == "cb" else 1), soft, att, rel), SEAT[k])
        o[:, : y.shape[1]] += y[:, :n]
        if k == "vln" and m >= 69:
            z = width(note("vla", m, dur, 0.5, soft, att * 1.1, rel), 0.3)
            o[:, : z.shape[1]] += z[:, :n]
    if shape is not None:
        o *= np.interp(np.arange(n) / SR, *zip(*shape))
    return o * g / np.sqrt(len(notes))


def bar(f, dur=1.1, ring=0.18, knock=0.5):
    """a struck wooden bar: the first four modes of a free beam"""
    k = int(dur * SR)
    t = np.arange(k) / SR
    x = sum(
        a * np.sin(2 * np.pi * f * r * t) * np.exp(-t / (ring / q))
        for r, a, q in ((1, 1, 1), (2.756, 0.55, 2.2), (5.404, 0.28, 4), (8.933, 0.12, 7))
    )
    return (x + knock * lp(rng.standard_normal(k), 2600) * np.exp(-t / 0.006)) * np.minimum(t / 0.0008, 1)


def glass(m, dur=2.2, b=1.0):
    k = int(dur * SR)
    t = np.arange(k) / SR
    f = hz(m)
    return (
        np.sin(2 * np.pi * f * t)
        + 0.28 * b * np.sin(2 * np.pi * 2.0 * f * t) * np.exp(-t / 0.4)
        + 0.16 * b * np.sin(2 * np.pi * 4.02 * f * t) * np.exp(-t / 0.09)
    ) * env(k, 0.004, 0.6)


def key(hard=1.0):
    k = int(0.05 * SR)
    t = np.arange(k) / SR
    return (
        hp(lp(rng.standard_normal(k), 4200 + rng.random() * 2200), 900) * np.exp(-t / 0.0045) * hard
        + 0.35 * np.sin(2 * np.pi * (170 + 40 * rng.random()) * t) * np.exp(-t / 0.010) * hard
    )


def swell(dur, f0, f1, rev=True, pk=1.0):
    """a band of air that moves from f0 to f1; pk is where it is loudest"""
    k = int(dur * SR)
    t = np.arange(k) / k
    o = np.zeros((2, k))
    cur = f0 * (f1 / f0) ** t
    w = np.hanning(4096)
    fr = np.fft.rfftfreq(4096, 1 / SR)
    for c in (0, 1):
        y = rng.standard_normal(k + 8192)
        acc = np.zeros(k + 8192)
        for i in range(0, k, 1024):
            acc[i : i + 4096] += (
                np.fft.irfft(np.fft.rfft(y[i : i + 4096] * w) * np.exp(-((np.log2((fr + 1) / cur[i]) / 0.8) ** 2))) * w
            )
        o[c] = acc[:k]
    if pk < 1:
        e = np.where(t < pk, (t / pk) ** 2.2, np.clip(1 - (t - pk) / (1 - pk), 0, 1) ** 1.6)
    else:
        e = t**2.4 * np.clip((1 - t) / 0.02, 0, 1) if rev else np.exp(-t * 4.5) * np.minimum(t / 0.01, 1)
    return o * e


def subdrop(f=41, dur=2.6, dec=0.8):
    k = int(dur * SR)
    t = np.arange(k) / SR
    ph = np.cumsum(f + 38 * np.exp(-t / 0.05)) / SR
    return np.sin(2 * np.pi * ph) * np.exp(-t / dec) * np.minimum(t / 0.004, 1) * np.clip((dur - t) / 0.2, 0, 1)


def servo(f0, f1, dur=0.16):
    k = int(dur * SR)
    t = np.arange(k) / k
    ph = 2 * np.pi * np.cumsum(f0 + (f1 - f0) * t) / SR
    return (np.sin(ph) + 0.35 * np.sin(2 * ph) + 0.18 * np.sin(5 * ph)) * np.sin(np.pi * t) ** 0.7


TI = {"1": 90.0, "2": 122.0, "3": 142.0, "4": 169.0, "5": 191.0}


def file(sub, g=1.0, ratio=1.0, start=0.0, dur=None):
    p = next(q for q in R if sub in q)
    sr, x = raw(p)
    st = sr / SR * ratio
    i = start * sr + np.arange(int((dur or 99) * SR)) * st
    i = i[i < x.shape[1] - 2]
    return np.stack([map_coordinates(c, [i], order=1) for c in x]) * g


def timp(m, hard=True):
    f = hz(m)
    d = min((k for k in TI if k != "1"), key=lambda k: abs(np.log(TI[k] / f)))
    y = file(f"tmp__Timpani{d}_Hit_v{4 if hard else 3}_rr1", 1.0, f / TI[d])
    y = y / np.abs(y).max()
    return y * np.interp(np.arange(y.shape[1]) / SR, [0, y.shape[1] / SR - 0.1, y.shape[1] / SR], [1, 1, 0])


def room(x, sec, mix, pre=0.018, dark=5200):
    """a hall whose high notes die sooner than its low ones"""
    n = int(sec * SR)
    t = np.arange(n) / SR
    o = x.copy()
    q = int(pre * SR)
    for c in range(2):
        w = rng.standard_normal(n)
        lo = lp(w, 700)
        mid = lp(w, dark) - lo
        ir = lo * np.exp(-t / (sec / 4.6)) * 0.8 + mid * np.exp(-t / (sec / 6.8))
        ir *= np.minimum(t / 0.012, 1)
        ir /= np.sqrt((ir**2).sum())
        o[c, q:] += mix * fftconvolve(x[c], ir)[: x.shape[1] - q]
    return o


def lufs(x):
    """integrated loudness, ITU-R BS.1770"""
    from scipy.signal import lfilter

    y = lfilter([1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585], x)
    y = lfilter([1, -2, 1], [1, -1.99004745483398, 0.99007225036621], y)
    h = int(0.1 * SR)
    e = np.add.reduceat((y**2).sum(0), np.arange(0, y.shape[1] - h + 1, h))
    e = np.convolve(e, np.ones(4), "valid") / (4 * h)
    L = lambda v: -0.691 + 10 * np.log10(v + 1e-20)
    a = e[L(e) > -70]
    return L(a[L(a) > L(a.mean()) - 10].mean())


def master(x, target=-14.0, ceil=-1.5):
    """to the target loudness, with a limiter that looks 4 ms ahead and watches the level between samples"""
    from scipy.ndimage import minimum_filter1d, uniform_filter1d

    g = 10 ** ((target - lufs(x)) / 20)
    for _ in range(6):
        y = x * g
        pk = np.abs(resample_poly(y, 4, 1, axis=1)).max(0)[: y.shape[1] * 4].reshape(-1, 4).max(1)
        c = 10 ** (ceil / 20)
        need = np.minimum(1, c / np.maximum(pk, 1e-9))
        w = int(0.004 * SR) * 2 + 1
        r = minimum_filter1d(need, w)
        s = np.empty_like(r)
        a = np.exp(-1 / (0.12 * SR))
        v = 1.0
        from scipy.signal import lfilter

        # fast down, slow up: the running minimum released over 120 ms
        d = -20 * np.log10(r)
        hold = d.copy()
        step = 64
        blk = np.maximum.reduceat(d, np.arange(0, len(d), step))
        acc = 0
        for i in range(len(blk)):
            acc = max(blk[i], acc * np.exp(-step / (0.12 * SR)))
            blk[i] = acc
        d = np.maximum(d, np.interp(np.arange(len(d)), np.arange(len(blk)) * step + step / 2, blk))
        s = uniform_filter1d(10 ** (-d / 20), w)
        z = y * np.minimum(s, r if False else s)
        l = lufs(z)
        if abs(l - target) < 0.03:
            break
        g *= 10 ** ((target - l) / 20)
    return z, dict(
        lufs=round(float(l), 2),
        peak=round(float(20 * np.log10(np.abs(resample_poly(z, 4, 1, axis=1)).max())), 2),
        most_reduction=round(float(d.max()), 1),
        share_reduced=round(float((d > 0.5).mean()), 3),
    )
