# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy"]
# ///
"""jumps.py <film.mp4> : lists frames that differ from the one before much more than their neighbours do. Cuts are listed too; anything else is a pop or a missing frame."""

import subprocess
import sys

import numpy as np

W, H, FPS = 240, 135, 30
raw = subprocess.run(
    ["ffmpeg", "-v", "error", "-i", sys.argv[1], "-vf", f"scale={W}:{H}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    capture_output=True,
    check=True,
).stdout
frames = np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3).astype(np.float32)
change = np.abs(np.diff(frames, axis=0)).mean((1, 2, 3))
for i in range(2, len(change) - 2):
    around = np.median(np.r_[change[max(0, i - 4) : i], change[i + 1 : i + 5]])
    if change[i] > 2.2 * around + 0.5:
        print(f"jump into frame {i + 1}, {(i + 1) / FPS:.2f} s: {change[i]:.2f} against {around:.2f} around it")
