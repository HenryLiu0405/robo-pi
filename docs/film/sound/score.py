# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "scipy"]
# ///
# The score of the full film and of the short cut. Times count 24 frames as a second at 96 beats a minute; the film plays 30 frames a second, so K turns them into real seconds at 120 beats a minute. Notes keep their own ring; held sounds are shortened with K.
# Every sound is placed by film time; the picture and the recorded run decide where.
# The lead-in is one tune told twice, low for the coding harness and an octave up for the robot-use harness; it thins to one note, and that note becomes the name.
# usage: ./make.sh full|short
import sys, json, numpy as np
from scipy.io import wavfile
from band import *

K = 24 / 30
swell_ = swell


def swell(L, *a, **q):
    return swell_(L * K, *a, **q)


KIND = sys.argv[1]
SHORT = KIND == "short"
T = 29.375 if SHORT else 68.125
n = int(T * K * SR)
t = np.arange(n) / SR / K
d = json.load(open("../words/data.json"))
M = json.load(open("../scene/motion.json"))
SEG, ST = d["seg"], d["start"]
tcp = np.array(M["tcp"], float)
speed = np.linalg.norm(np.diff(tcp, axis=1), axis=2) * 25
B0, P0, Q0, E0 = 17.5, 40.625, 51.875, 61.875
CUT = [
    (0, 1.875),
    (3.125, 5.0),
    (9.375, 11.25),
    (13.75, B0 + 4.375),
    (17.5, B0 + 17.5),
    (23.125, E0),
    (29.375, 68.125),
]  # where each take's own zero lies in the film
# the recorded step the tower take shows at each hundredth of a second
STEP = np.array(json.load(open("../build/steps.json")))


def here(f):
    """film time -> time in this cut, or None when the cut leaves it out"""
    if not SHORT:
        return f if 0 <= f < T else None
    for (a, b), (c, _) in zip(CUT, CUT[1:]):
        if b - 1e-6 <= f < b + c - a - 1e-6:
            return a + f - b
    return None


def film(x):
    if not SHORT:
        return x
    o = np.zeros_like(x)
    for (a, b), (c, _) in zip(CUT, CUT[1:]):
        q = (x >= a) & (x < c)
        o[q] = x[q] - a + b
    return o


def clock(s, a=0):
    return B0 + float(np.searchsorted(STEP, s - 1e-9, side="left" if s else "right")) / 100


bus = {k: np.zeros((2, n + SR * 12)) for k in ("pad", "str", "mus", "low", "dr", "wood", "fx", "wet")}


def put(b, x, at, g=1, pan=0.0):
    if at is None or at < 0 or at >= T:
        return
    i = int(round(at * K * SR))
    y = x if x.ndim == 2 else np.stack([x * np.cos((pan + 1) * np.pi / 4), x * np.sin((pan + 1) * np.pi / 4)])
    bus[b][:, i : i + y.shape[1]] += y[:, : bus[b].shape[1] - i] * g


def on(b, x, f, g=1, pan=0.0):
    put(b, x, here(f), g, pan)


def rec(b, k, m, at, dur, g, pan=0.0, **q):
    if at is not None:
        put(b, width(note(k, m, dur, 1.0, sus=False, **q), pan), at, g)


def S_(notes, a, b, g=1.0, **q):
    a = max(a, 0)
    q = {**q, "att": q.get("att", 0.5) * K, "rel": q.get("rel", 0.6) * K}
    if q.get("shape"):
        q["shape"] = tuple((x * K, y) for x, y in q["shape"])
    put("str", strings(notes, (b - a) * K, g * 2.2, **q), a)


def P_(notes, a, b, cut, g=1.0):
    put("pad", pad(notes, (b - a + 0.6) * K, cut), max(a - 0.25, 0), g)


def low(m, a, L, g, dec=None):
    x = bass(m, L * K)
    put("low", x * np.exp(-np.arange(len(x)) / SR / dec) if dec else x, a, g)


def riser(a, L, g=0.3, hi=4200):
    if a is not None:
        x = swell(L, 220, hi)
        k = max(0, int((L - a) * K * SR))
        put("fx", x[:, k:], max(a - L, 0), g)


def hit(a, m, g=1.0):
    put("dr", timp(m), a, 0.55 * g)
    put("low", subdrop(41, 2.4, 0.6), a, 0.6 * g)
    low(m, a, 2.6, 0.35 * g, 1.1)


def cymbal(a, L, g=1.0):
    x = file("susp_hit_softmall_roll2_cresc", 1.0)
    e = int(np.argmax(np.convolve(np.abs(x).mean(0), np.ones(2400) / 2400, "same")))
    k = int(L * K * SR)
    x = x[:, max(0, e - k) : e + int(2.5 * SR)]
    e = min(e, k)
    q = np.arange(x.shape[1])
    x = x / np.abs(x).max() * np.where(q < e, (q / max(e, 1)) ** 1.6, np.exp(-(q - e) / SR / 0.9))
    put("str", x, a - e / SR / K, 0.30 * g)


def ping(m, a, g, pan=0.0, L=2.2, harp=0.5, glk=0.0):
    if a is None:
        return
    put("wet", glass(m, L), a, g, pan)
    if harp:
        rec("wet", "hrp", m, a, L, harp, -pan)
    if glk:
        rec("wet", "glk", m, a, 1.2, glk, pan)


def wave(a, g=0.075):
    if a is None:
        return
    for x, p, q in ((0, 420, 900), (0.31, 900, 520), (0.62, 520, 820), (0.93, 820, 480)):
        put("fx", servo(p, q), a + x, g * (1 - 0.5 * x), -0.35)


DUCK = []
# ---- what the picture does: keys, arms, wood ----
MOT = [62, 69, 65, 72, 74, 69, 77, 81]
for i, l in enumerate(d["code"][0]):  # eight typed lines, one note for each
    f = B0 + i * 0.46875
    m = len(l)
    for j in range(0, m, 2):
        on(
            "fx",
            key(0.6 + 0.5 * rng.random()),
            f + 0.03 + 0.32 * j / m + rng.random() * 0.006,
            0.075,
            -0.35 + 0.5 * j / m,
        )
    a = here(f)
    if a is not None:
        ping(MOT[i], a, 0.17 + 0.010 * i, -0.4 + 0.8 * (i % 2), harp=0.62)
        low(38, a, 0.5, 0.05)


def motif(p, notes, g):  # the same notes again, each as long as the arm's own move
    a = ST[p]
    for i, s in enumerate(SEG[p]):
        q = here(clock(a))
        x = notes[i % len(notes)]
        a += s
        if q is None:
            continue
        put("wet", glass(x, 1.8), q, g * 0.75, -0.3 + 0.6 * (i % 2))
        rec("wood", "mar", x - 12 if x > 76 else x, q, 1.0, g * 2.0, 0.3 - 0.6 * (i % 2))
        put("mus", pluck(x + 12, 0.5, 1.2), q, g * 0.45, 0.3 - 0.6 * (i % 2))


motif(0, MOT, 0.24)
for p, q in (
    (1, [62, 70, 65, 74, 77, 70, 79, 82]),
    (2, [62, 69, 65, 72, 77, 69, 81, 84]),
    (3, [60, 69, 65, 72, 77, 70, 81, 82]),
    (4, [62, 70, 65, 74, 77, 69, 81, 84, 79]),
):
    motif(p, q, 0.16)
motif(5, [60, 64, 67, 70, 72, 74, 76, 79, 82, 84], 0.20)
f = film(t)
r = f - B0
st = np.interp(r, np.arange(len(STEP)) / 100, STEP)
ok = (r >= 0) & (r < 23.125)
rate = np.zeros(n)
rate[1:] = np.diff(st) * SR / 25
rate[(rate < 0) | (rate > 5) | ~ok] = 0
rate = lp(rate, 30, 1)
for s in (0, 1):  # motors: pitch and level follow the recorded speed of each gripper
    v = np.interp(st, np.arange(speed.shape[1]) + 0.5, speed[s]) * np.clip(rate, 0, 2.4)
    v = np.clip(lp(v, 9, 1), 0, None)
    fr = 95 + 520 * np.clip(v, 0, 1)
    ph = 2 * np.pi * np.cumsum(fr) / SR
    x = (np.sin(ph) + 0.5 * np.sin(2 * ph + 0.4) + 0.22 * np.sin(6 * ph)) * np.clip(v * 2.4, 0, 1) ** 0.8 + 0.12 * hp(
        lp(rng.standard_normal(n), 3600), 1500
    ) * np.clip(v * 2, 0, 1)
    g = np.where(rate > 1.3, 0.6, 1)
    g = lp(g, 3, 1)
    bus["fx"][0][:n] += x * g * 0.034 * (0.85 if s == 0 else 0.35)
    bus["fx"][1][:n] += x * g * 0.034 * (0.35 if s == 0 else 0.85)
beat16 = lambda x: (
    round(x / 0.15625) * 0.15625
)  # blocks land at a constant four times speed, so their sound moves to the nearest sixteenth, at most two frames away


def land(f, m, g, big=False):  # every landing in the picture, on its beat
    a = here(f)
    if a is None:
        return
    x = bar(hz(m))
    put("wood", x, a, g * 0.8)
    put("wet", x, a, g * 0.35)
    rec("wood", "mar", m, a, 1.6, g * 2.6)
    put(
        "dr", lp(rng.standard_normal(int(0.05 * SR)), 900) * np.exp(-np.arange(int(0.05 * SR)) / SR / 0.012), a, g * 0.5
    )
    if big:
        put("dr", timp(m - 12 if m > 52 else m), a, 0.55 * g)
        put("low", subdrop(41, 2.6, 0.7), a, 0.55 * g)
    else:
        put("low", subdrop(52, 0.9, 0.22), a, 0.42 * g)


land(B0 + 7.375, 65, 0.42)
on("wood", bar(hz(69)), B0 + 7.387, 0.18, 0.3)
for s_, m, g in ((262, 62, 0.60), (404, 58, 0.62), (544, 65, 0.60), (684, 60, 0.60)):
    land(beat16(clock(s_)), m, g)
land(B0 + 19.375, 53, 0.95, True)


# ---- 0: the slabs, the lifts, the name ----
def slab(f, k):  # the k-th slab lands on the others; each is heavier
    a = here(f)
    if a is None:
        return
    g = 0.62 + 0.12 * k
    put("dr", timp((50, 46, 43, 38)[k]), a, 0.55 * g)
    put("low", subdrop((50, 46, 42, 38)[k], 1.6, 0.35 + 0.05 * k), a, 0.62 * g)
    put(
        "dr",
        lp(rng.standard_normal(int(0.12 * SR)), 1100) * np.exp(-np.arange(int(0.12 * SR)) / SR / 0.022),
        a,
        0.7 * g,
    )
    put("dr", file(("bdrum_muted_mp_1", "bdrum_muted_mf_1", "bdrum_muted_ff_1", "bdrum_f_1")[k], 1.0), a, 0.55 * g)
    for x, m, h in ((0, 45 - 2 * k, 0.7), (0.012, 52 - 2 * k, 0.4), (0.05, 57 - 2 * k, 0.18)):
        put("wood", bar(hz(m), 0.7, 0.09, 1.2), a + x, h * g, (-0.1, 0.25, -0.3)[(k + int(x > 0)) % 3])


# From coding harness to robot-use harness. One block, two jobs: a line of music for the computer, the same line higher for the robot, and the block's own landing before each.
slab(0.625, 2)
put("fx", swell(0.85, 260, 2600, pk=0.8), here(0.6), 0.12) if not SHORT else None
ping(74, here(1.28), 0.17, 0.0, 2.2, 0.45, 0.5)  # the screen comes on
SAY = ((1.875, "read app.py", 62), (2.5, "edit app.py", 69), (3.125, "bash pytest", 65), (3.75, "", 72))
for i, (f, w, m) in enumerate(SAY):  # each use of the computer: the keys, and one note of the line
    for j in range(len(w)):
        on(
            "fx",
            key(0.6 + 0.5 * rng.random()),
            f + 0.02 + 0.38 * j / max(1, len(w)) + rng.random() * 0.006,
            0.075,
            -0.25 + 0.5 * j / 11,
        )
    ping(m + 12, here(f), 0.17, -0.35 + 0.23 * i, 2.2, 0.62)
    rec("wood", "mar", m, here(f), 1.0, 0.5, 0.2 - 0.15 * i)
    low(38, here(f), 0.5, 0.10 + 0.02 * i)
for i, m in enumerate((77, 81, 84)):
    ping(m, here(3.9) + i * 0.09, 0.13, (-0.3, 0, 0.3)[i], 2.2, 0.3, 0.55)  # tests pass
STACK = ((0.625, (38, 50)), (1.875, (45, 57)), (2.5, (53, 60)), (3.125, (62, 65)))
for a, ns in STACK:  # the voices gather while the computer works
    a = max(a, 1.875) if SHORT else a
    A = here(a)
    E = here(5.0)
    S_(
        list(ns),
        A,
        E + 0.12,
        0.52,
        att=0.18 if not SHORT else 0.06,
        rel=0.55,
        shape=((0, 0.9), (0.8, 0.55), (max(1.0, E - A - 0.6), 0.85), (E - A + 0.1, 1.0)),
    )
    P_([ns[0] + (12 if ns[0] < 45 else 0), ns[1]], A, E, 300, 0.30)
o = here(5.0)
put("fx", swell(1.0, 2600, 240, False), o - 0.05, 0.16)
riser(here(6.25), 1.25, 0.24, 3400)
cymbal(here(6.25), 1.1, 0.5)  # the computer goes down, the arms come up, the block rolls over
for x, p, q, w in ((0.28, 150, 430, -0.45), (0.42, 160, 450, 0.45), (0.86, 300, 520, -0.45), (0.94, 310, 540, 0.45)):
    put("fx", servo(p, q, 0.42), o + x, 0.075, w)
S_([46, 53, 58], o + 0.02, here(6.25), 0.55, att=0.5, rel=0.05, shape=((0, 0.4), (1.2, 1.2)))
slab(6.25, 2)
T_ = here(6.25)
DUCK.append(T_)
P_([46, 53, 58, 62, 65, 69], T_, here(8.125), 900, 0.85)
S_(
    [46, 53, 62, 65, 69],
    T_ - 0.01,
    here(8.125) + 0.1,
    0.80,
    att=0.08,
    rel=0.35,
    shape=((0, 1.0), (0.8, 0.62), (1.9, 0.8)),
)
P_([41, 53, 57, 60, 65], here(8.125), here(10.0), 950, 0.85)
S_(
    [41, 53, 60, 65, 69],
    here(8.125) - 0.01,
    here(10.0) + 0.05,
    0.78,
    att=0.08,
    rel=0.35,
    shape=((0, 1.0), (0.8, 0.62), (1.9, 0.75)),
)
for i, (f, m) in enumerate(
    ((6.25, 62), (6.875, 69), (7.5, 65), (8.125, 72))
):  # the same four notes, an octave up, with the arms
    ping(m + 24 if m < 70 else m + 12, here(f), 0.15, 0.35 - 0.23 * i, 2.2, 0.62)
    rec("wood", "mar", m + 12, here(f), 1.0, 0.42, -0.2 + 0.15 * i)
    put("mus", pluck(m + 12, 0.6, 1.2), here(f), 0.22, 0.2 - 0.15 * i)
    low((34, 34, 34, 29)[i], here(f), 0.55, 0.17 + 0.02 * i)
    put("dr", kick(), here(f), 0.12 + 0.03 * i)
for x, p, q, w in (
    (5.62, 220, 420, -0.5),
    (5.70, 230, 430, 0.5),
    (6.95, 240, 470, -0.5),
    (7.02, 250, 480, 0.5),
    (7.6, 430, 260, -0.5),
    (7.66, 440, 270, 0.5),
    (8.72, 260, 460, -0.5),
    (8.80, 270, 470, 0.5),
):
    put("fx", servo(p, q, 0.5), here(x), 0.040, w)
land(8.125, 65, 0.34)
on("wood", bar(hz(69)), 8.14, 0.12, 0.3)  # the board is down
ONE = 69  # the note that is left


def left(end):  # 8.75 to the flip: everything thins to one note, and the light under it
    S_([ONE], here(8.75), end, 0.60, att=0.8, rel=0.05, shape=((0, 0.4), (1.6, 0.8), (2.5, 1.6)))
    S_([ONE - 12], here(8.75), end, 0.42, att=0.8, rel=0.05, shape=((0, 0.4), (2.4, 1.5)))
    for k, x in enumerate((8.75, 9.375)):
        ping(ONE, here(x), 0.12 + 0.01 * k, 0.0, 2.4, 0.55)
    P_([48, 55, 60, 67], here(10.0), end - 0.1, 1100, 0.95)
    S_([48, 55, 64, 67, 72], here(10.0), end - 0.02, 0.95, att=0.45, rel=0.04, shape=((0, 0.45), (1.2, 1.35)))
    put("fx", swell(1.1, 3200, 380, False), here(8.75), 0.10)
    riser(end, 1.25, 0.36, 4800)
    cymbal(end, 1.7, 0.75)
    low(36, here(10.0), 0.55, 0.20)
    low(36, here(10.625), 0.55, 0.30)


left(here(11.25))


def ident(a, dot, g=1.0):  # the name in four notes: Ro, bo, Pi, and the dot
    for i, (m, x) in enumerate(((72, 0), (77, 0.155), (81, 0.31))):
        put("mus", pluck(m, 1.3, 1.2), a + x, 0.30 * g, (-0.2, 0, 0.2)[i])
        rec("mus", "hrp", m, a + x, 2.6, 0.70 * g, (-0.2, 0, 0.2)[i])
        put("wet", glass(m, 2.6), a + x, 0.15 * g, (0.3, 0, -0.3)[i])
        rec("mus", "pno", m - 12, a + x, 2.4, 0.34 * g)
    put("wet", glass(84, 2.8), dot, 0.24 * g, 0.35)
    rec("wet", "glk", 84, dot, 1.6, 0.80 * g, 0.35)
    rec("mus", "hrp", 84, dot, 2.4, 0.55 * g, 0.3)
    put("wood", bar(hz(84), 0.4, 0.05, 0.4), dot, 0.10 * g, 0.35)


N = here(11.25)
DUCK.append(N)
hit(N, 41, 1.0)
ident(N, N + 0.625)
P_([41, 53, 60, 65, 69, 72], N, N + (2.3 if not SHORT else 4.0), 1700, 1.0)
S_(
    [41, 53, 60, 65, 69, 72, 77],
    N - 0.02,
    N + (2.6 if not SHORT else 4.35),
    1.15,
    soft=False,
    att=0.09,
    rel=0.7,
    shape=((0, 1.15), (1.1, 0.62), (2.4, 0.6), (4.4, 0.5)),
)
for i, m in enumerate((74, 77, 81)):
    ping(m, here(12.5) + i * 0.3125, 0.12, (-0.3, 0, 0.3)[i], 2.4, 0.5)  # the sentence
wave(here(14.375))
if not SHORT:
    P_([46, 53, 58, 62, 65, 69], 13.75, 16.15, 1200, 0.85)
    S_([46, 53, 62, 65, 69, 74], 13.7, 16.2, 0.85, att=0.3, rel=0.4, shape=((0, 0.75), (1.0, 0.8), (2.3, 0.5)))
    low(34, 13.75, 2.0, 0.34, 1.0)
    for i, m in enumerate((70, 74, 77, 82)):
        ping(m, 13.75 + i * 0.3125, 0.08, -0.3 + 0.2 * i, 2.2, 0.4)
    S_([48, 55, 60, 64], 16.1, 17.45, 0.55, att=0.4, rel=0.12, shape=((0, 0.5), (1.2, 0.9)))
    P_([48, 55, 60, 64], 16.25, 17.2, 700, 0.6)
    put("fx", swell(0.75, 3400, 380, False), 16.92, 0.14)
    put("wood", bar(hz(74), 0.3, 0.05, 0.5), 17.5, 0.10, -0.4)  # the logo becomes the cursor
# ---- harmony of the groove ----
c5 = dict(Dm=(CH[0][0], 38), Bb=(CH[1][0], 34), F=(CH[2][0], 41), C=(CH[3][0], 36), Gm=([58, 62, 65, 70, 74], 43))
C5 = lambda k, L: (L,) + c5[k]
VO = dict(
    Dm=[50, 57, 62, 65],
    Bb=[46, 53, 62, 65],
    F=[41, 53, 60, 69],
    C=[48, 55, 60, 64],
    Gm=[43, 55, 62, 70],
    Bbh=[46, 58, 65, 74],
    Ch=[48, 60, 67, 76],
    Dmh=[50, 62, 69, 77],
    Fh=[53, 60, 69, 77],
)
SUS = [48, 55, 60, 64, 70, 76]


def groove(t0, chords, lift, arpg=0.17, drums=True, spic=None):
    at = t0
    for L, ch, ro in chords:
        hot = at >= lift - 1e-6
        P_(ch, at, at + L, 1700 if hot else 1200, 1.1)
        for s in range(int(round(L / (B / 4)))):
            pat = [0, 2, 4, 1, 3, 2, 4, 0, 1, 4, 2, 3, 0, 3, 4, 2]
            put(
                "mus",
                pluck(ch[pat[s % 16]] + 12 * (s % 8 in (2, 6)), 0.45, 1.15),
                at + s * B / 4,
                arpg * (1 if s % 4 == 0 else 0.7),
                0.55 * np.sin(s * 1.7),
            )
            if spic is not None and at + s * B / 4 >= spic and s % 2 == 0:
                rec(
                    "str",
                    "vcs",
                    ro + 12 if s % 4 == 0 else ro + (24 if s % 8 == 2 else 19),
                    at + s * B / 4,
                    0.24,
                    0.42 if s % 4 == 0 else 0.28,
                    0.35,
                    rel=0.1,
                )
            if spic is not None and hot:
                rec(
                    "str",
                    "vls",
                    ch[pat[(s + 3) % 16]] + 12,
                    at + s * B / 4,
                    0.16,
                    0.17 if s % 4 else 0.24,
                    -0.35,
                    rel=0.08,
                )
        for b in range(int(round(L / B))):
            tb = at + b * B
            low(ro, tb, B * 0.62, 0.40)
            low(ro + (12 if b % 2 else 0), tb + B * 0.75, B * 0.3, 0.17)
            k = int(round((tb - t0) / B))
            if drums:
                put("dr", kick(), tb, 0.60)
                if k % 2:
                    put("dr", clap(), tb, 0.19)
                put("dr", hat(), tb + B / 2, 0.09, 0.2)
                if hot:
                    put("dr", hat(0.025), tb + B / 4, 0.045, -0.3)
                    put("dr", hat(0.025), tb + 3 * B / 4, 0.045, 0.3)
        at += L


def tune(seq, a, g=1.0, octave=True):
    for L, m in seq:
        if m:
            put(
                "str",
                strings([m, m - 12] if octave else [m], (L * B + 0.10) * K, 1.9 * g, soft=False, att=0.07, rel=0.24),
                a,
            )
            put("wet", glass(m + 12, 1.6), a, 0.045 * g, 0.2)
        a += L * B


def build(a, L, m0=34, g=0.24):  # a beat that grows into the next section
    for i in range(int(round(L / B))):
        low(m0, a + i * B, B * 0.8, g + 0.04 * i)
        put("dr", kick(), a + i * B, 0.16 + 0.07 * i)
    for i in range(int(round(L / B)) * 2):
        put("dr", hat(0.03), a + i * B / 2, 0.03 + 0.01 * i, 0.2 * (-1) ** i)


def roof(a, hold):  # it stands, in F
    P_([41, 53, 57, 60, 65], a + 0.02, a + hold, 1100, 0.95)
    S_(
        [41, 53, 60, 65, 69, 72],
        a + 0.01,
        a + hold - 0.1,
        1.0,
        soft=False,
        att=0.14,
        rel=0.6,
        shape=((0, 1.0), (1.6, 0.62), (3.8, 0.5)),
    )
    low(29, a, 3.0, 0.42, 1.3)
    DUCK.append(a)
    for i, m in enumerate((65, 72, 77, 81)):
        ping(m, a + i * 0.156, 0.11, (-0.4, 0.4, -0.2, 0.2)[i], 2.4, 0.5)


def end(a):  # ---- home: the mark, then the name, then the sentence ----
    DUCK.append(a)
    hit(a, 41, 0.9)
    low(29, a, 4.0, 0.5, 1.6)
    put("fx", swell(1.8, 5200, 400, False), a, 0.13)
    wave(a + 0.27, 0.06)
    P_([41, 53, 57, 60, 64, 67], a, a + 1.6, 1100, 0.9)
    S_(
        [41, 53, 60, 65, 69, 72],
        a,
        a + 1.35,
        1.05,
        soft=False,
        att=0.10,
        rel=0.7,
        shape=((0, 1.0), (1.0, 0.8), (2.0, 0.8)),
    )
    ident(a + 0.72, a + 1.25, 1.05)
    P_([41, 53, 60, 65, 69, 72, 77], a + 1.25, a + 3.1, 1900, 1.0)
    S_(
        [41, 53, 60, 65, 69, 72, 77, 81],
        a + 1.2,
        a + 3.2,
        1.35,
        soft=False,
        att=0.10,
        rel=0.7,
        shape=((0, 1.05), (1.0, 0.9), (2.2, 0.7)),
    )
    low(29, a + 1.25, 2.0, 0.36, 1.1)
    put("dr", timp(41), a + 1.25, 0.30)
    for i, m in enumerate((74, 77, 81)):
        ping(m, a + 1.875 + i * 0.3125, 0.12, (-0.3, 0, 0.3)[i], 2.4, 0.5)
    S_([46, 53, 62, 65, 70, 74], a + 3.125, a + 4.45, 0.95, att=0.3, rel=0.6)
    P_([46, 53, 58, 62, 65], a + 3.125, a + 4.3, 1000, 0.7)
    low(34, a + 3.125, 1.6, 0.32, 1.0)
    S_(
        [41, 48, 57, 60, 65, 69, 72],
        a + 4.375,
        a + 6.25,
        0.95,
        att=0.3,
        rel=1.2,
        shape=((0, 1), (1.0, 0.7), (1.9, 0.35)),
    )
    P_([41, 53, 57, 60, 65], a + 4.375, a + 5.9, 900, 0.7)
    low(29, a + 4.375, 1.8, 0.38, 1.2)
    for i, m in enumerate((77, 81, 84, 89)):
        ping(m, a + 4.375 + i * 0.15625, 0.07, (-0.3, 0.3, 0, 0.2)[i], 2.4, 0.34)


if not SHORT:
    # 17.5: a room with nothing in it but the code
    o = B0
    P_([38, 50, 57], o + 0.25, o + 4.5, 230, 0.30)
    S_([38, 45, 50], o + 0.5, o + 4.4, 0.55, att=1.8, rel=1.0, shape=((0, 0.35), (2.1, 0.55), (3.9, 1)))
    riser(o + 4.375, 1.35, 0.32, 3600)
    put("low", subdrop(41), o + 4.375, 0.42)
    o -= 1.25  # what follows was laid out for a longer first program
    # the robot runs it, at twice its speed
    P_(CH[0][0], o + 5.625, o + 6.875, 620, 0.75)
    P_(CH[1][0], o + 6.875, o + 8.125, 740, 0.8)
    P_(CH[2][0], o + 8.125, o + 9.6, 900, 0.85)
    P_([48, 55, 60, 64, 67], o + 9.375, o + 11.8, 1000, 0.9)
    S_(VO["Dm"], o + 5.625, o + 6.95, 0.55, att=0.6)
    S_(VO["Bb"], o + 6.875, o + 8.2, 0.68, att=0.4)
    S_(VO["F"], o + 8.125, o + 9.5, 0.75, att=0.3)
    S_(SUS, o + 9.375, o + 11.8, 1.0, soft=False, att=0.5, rel=0.05, shape=((0, 0.5), (1.2, 0.7), (2.4, 1.25)))
    for i, m in enumerate((38, 38, 34, 34, 41, 41)):
        low(m, o + 5.625 + i * B, B * 0.9, 0.17 + 0.012 * i)
    low(36, o + 9.375, B * 0.8, 0.26)
    low(36, o + 10.0, B * 0.8, 0.26)
    build(o + 10.625, 1.25, 36, 0.30)
    for i, m in enumerate((77, 81, 84)):
        ping(m, o + 9.6 + i * 0.156, 0.14, (-0.3, 0, 0.3)[i], 2.2, 0, 0.55)  # the receipt comes back
    put("fx", swell(1.0, 300, 2600, pk=0.55), o + 9.15, 0.12)
    g0 = o + 11.875
    riser(g0, 1.25, 0.34, 4400)
    cymbal(g0, 1.8, 0.7)
    DUCK.append(g0)
    # the same tool, again and again, at four times its speed
    groove(g0, [C5("Dm", 2.5), C5("Bb", 2.5), C5("F", 2.5)], g0 + 2.5, 0.13, spic=g0)
    S_(VO["Dm"], g0, g0 + 2.6, 0.62, att=0.15)
    S_(VO["Bb"], g0 + 2.5, g0 + 5.1, 0.7)
    S_(VO["F"], g0 + 5.0, g0 + 7.6, 0.78)
    tune(
        [(2.0, None), (1.0, 69), (1.0, 72), (2.0, 74), (1.5, 77), (0.5, 76), (2.0, 72), (1.0, 77), (1.0, 79)], g0, 0.75
    )
    P_([48, 55, 60, 64, 67], g0 + 7.5, g0 + 8.7, 900, 0.9)
    S_(
        SUS, g0 + 7.5, g0 + 8.68, 1.1, soft=False, att=0.3, rel=0.05, shape=((0, 0.55), (1.17, 1.25))
    )  # quieter: one roof left
    for i in range(2):
        low(36, g0 + 7.5 + i * B, B * 0.8, 0.24 + 0.05 * i)
    R = B0 + 19.375
    riser(R, 1.25, 0.28, 3400)
    cymbal(R, 2.0, 0.8)
    roof(R, 3.8)
    ident(R + 1.25, R + 1.875, 0.55)  # built with one tool: the name again, quietly
    # 45: the same model with the other harness; it falls, and only the harness changed
    p = P0
    P_([38, 50, 57, 62], p, p + 3.0, 420, 0.6)
    S_([38, 50, 57, 62], p - 0.1, p + 3.1, 0.60, att=0.5, rel=0.03, shape=((0, 0.5), (1.8, 0.6), (3.1, 1.35)))
    for i in range(5):
        put("dr", kick(), p + i * B, 0.12 + 0.05 * i)
        low(38, p + i * B, B * 0.7, 0.16 + 0.03 * i)
    for i, m in enumerate((62, 69, 74, 77)):
        ping(m, p + 1.875 + i * 0.3125, 0.12, (-0.4, -0.1, 0.1, 0.4)[i], 2.2, 0.55)
    a = p + 3.125
    DUCK.append(a)
    riser(a, 0.9, 0.26, 3000)
    put("dr", timp(38), a, 0.80)
    put("dr", timp(33, True), a + 0.02, 0.55)
    put("low", subdrop(36, 3.0, 0.9), a, 0.90)
    put("dr", lp(rng.standard_normal(int(0.25 * SR)), 1500) * np.exp(-np.arange(int(0.25 * SR)) / SR / 0.05), a, 0.85)
    for x, m, g, q in (
        (0, 57, 0.95, -0.5),
        (0.035, 64, 0.7, -0.2),
        (0.10, 52, 0.85, -0.6),
        (0.17, 69, 0.45, -0.1),
        (0.26, 55, 0.6, -0.4),
        (0.37, 62, 0.36, -0.6),
        (0.50, 50, 0.42, -0.2),
    ):
        put("wood", bar(hz(m), 0.9, 0.10, 1.1), a + x, g, q)
        put("wet", bar(hz(m - 12), 0.9, 0.12, 0.9), a + x, g * 0.35, q)
    S_([46, 53, 58, 62], p + 3.75, p + 4.45, 0.6, att=0.25, rel=0.3)
    P_([46, 53, 58, 62, 65], p + 3.75, p + 4.4, 700, 0.75)
    S_(SUS, p + 4.375, p + 5.55, 1.0, soft=False, att=0.25, rel=0.06, shape=((0, 0.55), (1.17, 1.2)))
    P_([48, 58, 60, 64, 67], p + 4.375, p + 5.5, 1100, 0.9)
    build(p + 3.75, 1.875, 34)
    for i, m in enumerate((74, 77, 82)):
        ping(m, p + 3.75 + i * 0.156, 0.10, (-0.3, 0, 0.3)[i], 2.0, 0.4)
    land(p + 5.625, 46, 0.55)
    S_([43, 50, 55, 58], p + 5.6, p + 6.2, 0.7, att=0.08, rel=0.06)
    riser(p + 6.25, 0.62, 0.30, 5200)
    cymbal(p + 6.25, 1.8, 1.0)
    land(p + 6.25, 65, 0.85, True)
    hit(p + 6.25, 41, 0.9)
    DUCK.append(p + 6.25)  # 54, then 67
    for i, m in enumerate((77, 81, 84, 89)):
        ping(m, p + 6.25 + i * 0.1, 0.14, (0.2, 0.4, 0.6, 0.3)[i], 2.2, 0.3, 0.5)
    g1 = p + 6.25
    groove(g1, [C5("F", 1.25), C5("C", 1.25), C5("Dm", 1.25), C5("Bb", 1.25)], g1, 0.15, spic=g1)
    S_(VO["Fh"], g1, g1 + 1.3, 0.78, soft=False, att=0.12)
    S_(VO["Ch"], g1 + 1.25, g1 + 2.55, 0.78, soft=False, att=0.12)
    S_(VO["Dmh"], g1 + 2.5, g1 + 3.8, 0.78, soft=False, att=0.12)
    S_(VO["Bbh"], g1 + 3.75, g1 + 5.0, 0.78, soft=False, att=0.12)
    tune([(1.5, 77), (0.5, 79), (1.0, 81), (1.0, 79), (1.5, 77), (0.5, 76), (1.0, 77), (1.0, 74)], g1, 0.95)
    # 56.25: one harness, three models
    h = Q0
    put("fx", swell(0.9, 3200, 420, False), h - 0.05, 0.10)
    groove(h, [C5("F", 1.25), C5("C", 1.25), C5("Dm", 1.25), C5("Bb", 1.25)], h + 2.5, 0.16, spic=h)
    S_(VO["F"], h, h + 1.3, 0.62, att=0.15)
    S_(VO["C"], h + 1.25, h + 2.55, 0.68)
    S_(VO["Dm"], h + 2.5, h + 3.8, 0.74)
    S_(VO["Bb"], h + 3.75, h + 5.05, 0.8)
    for i, (x, m) in enumerate(((3.26, 77), (3.51, 81), (4.22, 84))):
        a = h + x
        ping(m, a, 0.20, (-0.5, 0, 0.5)[i], 1.8, 0, 0.85)
        put("mus", pluck(m - 12, 0.7, 1.2), a, 0.16, (-0.5, 0, 0.5)[i])  # each model finishes: its check mark
    P_([48, 58, 60, 64, 67], h + 5.0, h + 5.55, 1300, 1.0)
    S_(SUS, h + 5.0, h + 5.56, 1.15, soft=False, att=0.12, rel=0.05, shape=((0, 0.8), (0.55, 1.3)))
    low(36, h + 5.0, B * 0.8, 0.34)
    for i in range(4):
        put("dr", clap(), h + 5.0 + i * B / 4, 0.10 + 0.04 * i)
        put("dr", kick(), h + 5.0 + i * B / 2 if i < 2 else -1, 0.45)
    # 61.875: many tasks; row after row lights up
    k = h + 5.625
    riser(k, 1.1, 0.36, 5200)
    cymbal(k, 1.7, 0.9)
    hit(k, 34, 0.85)
    DUCK.append(k)
    groove(k, [C5("Bb", 1.25), C5("Dm", 1.25), C5("C", 1.875)], k, 0.17, spic=k)
    RUNG = [70, 74, 77, 81, 82, 84, 86, 89, 91, 93, 94, 96, 98]
    for q in range(12):
        a = k + q * 0.3125 - ((q - 3) * 0.15625 if q > 3 else 0)
        m = RUNG[q]
        put("wet", glass(m, 1.8), a, 0.13, -0.5 + q / 11.0)
        rec("wet", "hrp", m - 12, a, 1.8, 0.55, -0.5 + q / 11.0)
        rec("wet", "glk", m if m < 97 else m - 12, a, 1.0, 0.36, -0.5 + q / 11.0)
    S_(VO["Bbh"], k, k + 1.3, 0.88, soft=False, att=0.10)
    S_(VO["Dmh"], k + 1.25, k + 2.55, 0.90, soft=False, att=0.12)
    S_(SUS, k + 2.5, k + 4.3, 1.2, soft=False, att=0.15, rel=0.05, shape=((0, 0.75), (1.78, 1.4)))
    tune([(1.0, 77), (1.0, 81), (1.5, 82), (0.5, 81), (1.0, 79), (1.0, 82), (1.0, 84)], k, 1.0)
    riser(E0, 1.4, 0.34, 5200)
    cymbal(E0, 2.0, 0.9)
    end(E0)
else:
    # 13.75: one tool; the arm sets the first pillar and the receipt comes back
    a = here(B0 + 4.375)
    put("fx", swell(0.8, 3000, 380, False), a - 0.05, 0.12)
    hit(a, 38, 0.6)
    groove(a, [C5("Dm", 1.25), C5("Bb", 1.25), C5("C", 1.25)], a + 2.5, 0.12, spic=a + 1.25)
    S_(VO["Dm"], a, a + 1.3, 0.62, att=0.12)
    S_(VO["Bb"], a + 1.25, a + 2.6, 0.72)
    S_(SUS, a + 2.5, a + 3.7, 1.0, soft=False, att=0.2, rel=0.05, shape=((0, 0.55), (1.2, 1.25)))
    riser(a + 3.75, 1.0, 0.26, 3800)
    # 18.125: the last piece
    a = here(B0 + 17.5)
    R = here(B0 + 19.375)
    P_([48, 55, 60, 64, 67], a, R - 0.05, 1000, 0.95)
    S_(SUS, a, R - 0.07, 1.1, soft=False, att=0.2, rel=0.05, shape=((0, 0.55), (1.8, 1.3)))
    build(a, 1.25, 36, 0.26)
    low(36, a + 1.25, B * 0.8, 0.30)
    riser(R, 1.5, 0.32, 3600)
    cymbal(R, 2.2, 0.85)
    roof(R, 3.7)
    ident(R + 1.25, R + 1.875, 0.55)
    e = here(E0)
    riser(e, 1.1, 0.30, 4600)
    cymbal(e, 1.5, 0.75)
    end(e)
# ---- mix ----
for k in bus:
    bus[k] = bus[k][:, :n]
duck = np.ones(n)
for a, b in ((B0 + 10.625, B0 + 18.125), (P0 + 6.25, Q0 + 5.0), (Q0 + 5.625, E0)) if not SHORT else ((13.75, 17.5),):
    m = (t >= a) & (t < b)
    duck[m] = 1 - 0.30 * np.exp(-((t[m] - a) % B) / 0.13)
for at in DUCK:
    m = (t >= at - 0.14) & (t < at + 0.5)
    duck[m] *= np.interp(t[m], [at - 0.14, at - 0.02, at + 0.1, at + 0.5], [1, 0.10, 0.25, 0.9])
mus = bus["mus"]
q = int(0.75 * B * K * SR)
echo = np.zeros_like(mus)
echo[:, q:] += 0.28 * mus[::-1, :-q]
echo[:, 2 * q :] += 0.12 * mus[:, : -2 * q]
stg = np.stack([hp(c, 34) for c in bus["str"]])
parts = dict(
    pad=room(bus["pad"], 2.4, 0.26) * duck * 1.15,
    mus=room(mus + echo, 2.2, 0.24) * np.sqrt(duck) * 1.55,
    strings=room(stg, 2.8, 0.42) * (0.25 + 0.75 * duck) * 0.42,
    wet=room(bus["wet"], 3.2, 0.50) * (0.4 + 0.6 * duck),
    wood=room(bus["wood"], 1.6, 0.22) * 1.1,
    low=bus["low"] * np.sqrt(duck),
    drums=room(bus["dr"], 1.0, 0.08) * 1.15,
    fx=room(bus["fx"], 1.6, 0.18),
)
if len(sys.argv) > 3:
    for k in sys.argv[3].split(","):
        parts.pop(k)


def db(v):
    return 20 * np.log10(np.sqrt((v**2).mean()) + 1e-9)


x = sum(parts.values())
x = np.stack([hp(c, 28) for c in x])
x = np.tanh(x * 0.55) / 0.55
fade = np.interp(t, [0, 0.02, T - 0.9, T - 0.04, T], [0, 1, 1, 0, 0]) ** 1.3
x *= fade
y, info = master(x)
wavfile.write(sys.argv[2], SR, (np.clip(y, -1, 1) * 32767 + rng.uniform(-0.5, 0.5, y.shape)).astype(np.int16).T)
print(KIND, info)
marks = (
    (
        0,
        1.875,
        5,
        8.75,
        11.25,
        14.4,
        17.5,
        21.9,
        25.6,
        28.1,
        33.1,
        35.6,
        36.9,
        40.6,
        43.75,
        46.9,
        51.9,
        56.9,
        57.5,
        61.9,
        64.75,
        68.125,
    )
    if not SHORT
    else (0, 3.125, 6.25, 9.375, 13.75, 17.5, 19.4, 23.1, 26, 29.375)
)
print("seconds        " + " ".join(f"{k:>7}" for k in parts) + "     all")
for a, b in zip(marks, marks[1:]):
    s = slice(int(a * K * SR), int(b * K * SR))
    print(f"{a:6.2f}-{b:6.2f} " + " ".join(f"{db(p[:, s]):7.1f}" for p in parts.values()) + f" {db(y[:, s]):7.1f}")
