# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "pillow"]
# ///
"""footage.py : the pictures take Q plays, one per frame of the take, from the recordings in footage/.
footage/models/1.mp4, 2.mp4 and 3.mp4 are the three model panels, left to right. footage/tasks/001.mp4 and on fill the field in the order of the cells in scene/tasks.json.
The recordings are not in the repository. Where one is missing its panel gets a plain placeholder, so the film can be made without them."""

import concurrent.futures as cf
import json
import pathlib
import subprocess

import numpy as np
from PIL import Image, ImageDraw, ImageFont

FILM = pathlib.Path(__file__).parent.parent
FONT = str(FILM / "scene/assets/nunito-800.ttf")
FPS, PLAYED = 24, 30  # frames in a film second, and frames the finished film plays in a second
MODEL_SPEED, TASK_SPEED = 6, 5  # times real speed, as words/timeline.js writes it in the corner
MODEL_START = 0.3  # film seconds until the model recordings begin to move
MODEL_FRAMES = 240


def placeholder(text, w, h):
    picture = Image.new("RGB", (w, h), "#2a2418")
    ImageDraw.Draw(picture).text((w / 2, h / 2), text, "#c9c3b4", ImageFont.truetype(FONT, h // 6), anchor="mm")
    return np.asarray(picture)


def frames(path, w, h, before=""):
    """every picture of a recording, w by h"""
    out = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            path,
            "-vf",
            f"{before}scale={w}:{h}:flags=lanczos",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ],
        capture_output=True,
        check=True,
    ).stdout
    return np.frombuffer(out, np.uint8).reshape(-1, h, w, 3)


def probe(path):
    """width, height and pictures a second"""
    out = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,avg_frame_rate",
            "-of",
            "json",
            path,
        ],
        capture_output=True,
        check=True,
    ).stdout
    s = json.loads(out)["streams"][0]
    a, b = s["avg_frame_rate"].split("/")
    return s["width"], s["height"], int(a) / int(b)


def model(k):
    """one model's panel; a recording that ends holds its last picture"""
    folder, path = FILM / f"scene/frames/m{k}", FILM / f"footage/models/{k}.mp4"
    folder.mkdir(parents=True, exist_ok=True)
    if path.exists():
        pictures, step = frames(path, 1280, 960), MODEL_SPEED * probe(path)[2] / PLAYED
    else:
        pictures, step = placeholder(f"Model {k}", 1280, 960)[None], 0
    for i in range(MODEL_FRAMES):
        shown = min(len(pictures) - 1, int(max(0, i - MODEL_START * FPS) * step + 0.5))
        Image.fromarray(pictures[shown]).save(folder / f"{i:05d}.jpg", quality=94, subsampling=0)
    return path.exists()


LAYOUT = json.loads((FILM / "scene/tasks.json").read_text())
CELL = LAYOUT["h"] // len(LAYOUT["rows"])


def task(a):
    """one recording of the field, picked so that all of them reach their last picture together"""
    i, cell = a
    path, n = FILM / f"footage/tasks/{i + 1:03d}.mp4", LAYOUT["n"]
    if not path.exists():
        return np.broadcast_to(placeholder(f"Task {i + 1}", cell["w"], CELL), (n, CELL, cell["w"], 3)), False
    w, h, fps = probe(path)
    # two square views side by side in a narrow cell: only the left one, cut to 4:3
    pictures = frames(path, cell["w"], CELL, "crop=ih:ih*3/4:0:ih/4," if w == 2 * h and cell["w"] == 480 else "")
    last = len(pictures) - 1
    shown = (last - (n - 1 - np.arange(n)) * TASK_SPEED * fps / PLAYED) % len(pictures)
    return pictures[np.clip(np.round(shown).astype(int), 0, last)], True


def field():
    """one large picture per frame that holds every recording"""
    folder = FILM / "scene/frames/tasks"
    folder.mkdir(parents=True, exist_ok=True)
    with cf.ThreadPoolExecutor(5) as pool:
        cells = list(pool.map(task, enumerate(LAYOUT["cells"])))

    def picture(f):
        whole = np.zeros((LAYOUT["h"], LAYOUT["w"], 3), np.uint8)
        for cell, (pictures, _) in zip(LAYOUT["cells"], cells):
            y, x = cell["row"] * CELL, cell["x"]
            whole[y : y + CELL, x : x + cell["w"]] = pictures[f]
        Image.fromarray(whole).save(folder / f"{f:05d}.jpg", quality=93, subsampling=0)

    with cf.ThreadPoolExecutor(8) as pool:
        list(pool.map(picture, range(LAYOUT["n"])))
    return sum(found for _, found in cells)


found = sum(model(k) for k in (1, 2, 3)) + field()
print("recordings used:", found, "; every other panel has a placeholder")
