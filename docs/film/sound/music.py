# Synthesized instruments of the score. No recorded or licensed material is used here.
import numpy as np
from scipy.signal import butter, sosfilt

SR = 48000
BPM = 96
B = 60 / BPM
rng = np.random.default_rng(7)


def lp(x, f, o=2):
    return sosfilt(butter(o, f, "low", fs=SR, output="sos"), x)


def hp(x, f, o=2):
    return sosfilt(butter(o, f, "high", fs=SR, output="sos"), x)


def hz(m):
    return 440 * 2 ** ((m - 69) / 12)


def env(n, a, d, s=0, r=0.05, hold=None):
    t = np.arange(n) / SR
    e = np.minimum(t / a, 1) * np.where(t > a, (s + (1 - s) * np.exp(-(t - a) / d)), 1)
    k = int(r * SR)
    if k and k < n:
        e[-k:] *= np.linspace(1, 0, k)
    return e


def pad(notes, dur, cut=900):
    n = int(dur * SR)
    t = np.arange(n) / SR
    o = np.zeros((2, n))
    for m in notes:
        for det, p in ((-0.07, -0.7), (0, 0), (0.07, 0.7)):
            f = hz(m + det)
            ph = rng.random()
            s = 2 * ((f * t + ph) % 1) - 1
            s = lp(s, cut * (1), 4)
            o[0] += s * np.cos((p + 1) * np.pi / 4)
            o[1] += s * np.sin((p + 1) * np.pi / 4)
    e = np.minimum(t / 0.7, 1) * np.minimum((dur - t) / 0.6, 1)
    return o * e * 0.05


def pluck(m, dur=0.5, br=1.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = hz(m)
    s = np.sin(2 * np.pi * f * t + 1.6 * br * np.exp(-t / 0.05) * np.sin(2 * np.pi * 2 * f * t)) + 0.25 * np.sin(
        2 * np.pi * 3 * f * t
    ) * np.exp(-t / 0.04)
    return s * env(n, 0.003, 0.16)


def kick():
    n = int(0.34 * SR)
    t = np.arange(n) / SR
    f = 46 + 95 * np.exp(-t / 0.028)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.11)


def hat(d=0.05):
    n = int(0.12 * SR)
    t = np.arange(n) / SR
    return hp(rng.standard_normal(n), 7500) * np.exp(-t / d * 2)


def clap():
    n = int(0.25 * SR)
    t = np.arange(n) / SR
    x = hp(lp(rng.standard_normal(n), 5200), 900)
    e = sum(np.where(t >= k, np.exp(-(t - k) / 0.012), 0) for k in (0, 0.011, 0.022)) * 0.5 + np.exp(-t / 0.07) * 0.5
    return x * e


def bass(m, dur):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = hz(m)
    return (np.sin(2 * np.pi * f * t) + 0.3 * lp(2 * ((f * t) % 1) - 1, 300)) * env(n, 0.008, 0.5, 0.55, 0.06)


CH = [([62, 65, 69, 72, 76], 38), ([58, 62, 65, 69, 74], 34), ([60, 65, 69, 72, 77], 41), ([60, 64, 67, 72, 74], 36)]
