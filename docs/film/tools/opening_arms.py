# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy"]
# ///
"""opening_arms.py : where every link of both arms and the three blocks are in each frame of take L, into scene/opening.json.
Frames that show the recorded run take its poses as they are. Getting from the arms' rest to the run and back is a turn of each joint, so no link ever stretches."""

import json, os, numpy as np
import xml.etree.ElementTree as ET

SCENE = os.path.dirname(os.path.abspath(__file__)) + "/../scene/"


def rpy(r, p, y):
    cr, sr, cp, sp, cy, sy = np.cos(r), np.sin(r), np.cos(p), np.sin(p), np.cos(y), np.sin(y)
    return np.array(
        [
            [cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr],
            [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr],
            [-sp, cp * sr, cp * cr],
        ]
    )


def T(R, p):
    M = np.eye(4)
    M[:3, :3] = R
    M[:3, 3] = p
    return M


def axis(a, t):
    a = np.asarray(a, float)
    K = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    return np.eye(3) + np.sin(t) * K + (1 - np.cos(t)) * K @ K


def quat(q):
    w, x, y, z = np.asarray(q) / np.linalg.norm(q)
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


u = ET.parse(SCENE + "assets/x5/X5A.urdf").getroot()
J = []
for j in u.iter("joint"):
    o = j.find("origin")
    J.append(
        (
            j.get("name"),
            j.get("type"),
            j.find("parent").get("link"),
            j.find("child").get("link"),
            T(rpy(*map(float, o.get("rpy").split())), list(map(float, o.get("xyz").split()))),
            None if j.find("axis") is None else list(map(float, j.find("axis").get("xyz").split())),
        )
    )
BASE = [T(quat([0.707, 0, 0, 0.707]), [-0.3, -0.45, 0.765]), T(quat([0.707, 0, 0, 0.707]), [0.3, -0.45, 0.765])]
M = json.load(open(SCENE + "motion.json"))
m4 = lambda a: np.vstack([np.array(a, float).reshape(3, 4), [0, 0, 0, 1]])
REST = M["steps"]
S = lambda x: (lambda x: x * x * x * (x * (6 * x - 15) + 10))(min(1, max(0, x)))


def joints(s, i):
    """the six angles and the finger opening behind one recorded step"""
    L = {n: m4(M["arms"][s][n][min(i, len(M["arms"][s][n]) - 1)]) for n in M["links"]}
    q = np.zeros(6)
    g = 0
    for n, t, p, c, O, a in J:
        if p not in L or c not in L or t == "fixed":
            continue
        R = np.linalg.inv(L[p] @ O) @ L[c]
        a = np.array(a)
        if t == "revolute":
            q[int(n[-1]) - 1] = np.arctan2(
                np.dot([R[2, 1] - R[1, 2], R[0, 2] - R[2, 0], R[1, 0] - R[0, 1]], a), np.trace(R[:3, :3]) - 1
            )
        else:
            g = max(g, float(R[:3, 3] @ a))
    return q, g


def fk(s, q, g):
    L = {"base_link": BASE[s]}
    for n, t, p, c, O, a in J:
        L[c] = (
            L[p]
            @ O
            @ (
                T(axis(a, q[int(n[-1]) - 1]), [0, 0, 0])
                if t == "revolute"
                else T(np.eye(3), np.array(a) * g)
                if t == "prismatic"
                else np.eye(4)
            )
        )
    return L


def rec(s, x):
    i = int(np.floor(x))
    (a, ga), (b, gb) = joints(s, i), joints(s, min(REST, i + 1))
    u = x - i
    return a + (b - a) * u, ga + (gb - ga) * u


# film seconds: down to the board, the recorded lift (steps 188 to 290) at twice its speed, 40 steps in 24 frames that play in 0.8 s, and home
IN, REC, OUT = (5.3, 6.175), (6.175, 8.725), (8.705, 9.72)
A, Z = 188, 290


def run(t):
    u = min(1, max(0, (t - REC[0]) / (REC[1] - REC[0])))
    return A + (Z - A) * u


err = max(
    np.abs(fk(s, *joints(s, i))[n] - m4(M["arms"][s][n][min(i, len(M["arms"][s][n]) - 1)])).max()
    for s in (0, 1)
    for i in (0, 202, 250, 290, 898)
    for n in M["links"]
)
print("rebuilt from joints, largest error", err)
F = []
for f in range(0, 264):
    t = f / 24
    row = {"arms": [], "obj": {}}
    x = run(t)
    for s in (0, 1):
        (h, gh), (q, g) = joints(s, REST), rec(s, x)
        w = S((t - IN[0]) / (IN[1] - IN[0])) * (1 - S((t - OUT[0]) / (OUT[1] - OUT[0])))
        L = fk(s, h + (q - h) * w, gh + (g - gh) * w)
        row["arms"].append({n: [round(float(v), 6) for v in L[n][:3].ravel()] for n in M["links"]})
    i = int(np.floor(x))
    u = x - i
    for k in ("block0", "block1", "block6"):
        P = M["objects"][k]["m"]
        a, b = (np.array(P[min(j, len(P) - 1)], float) for j in (i, i + 1))
        row["obj"][k] = [round(float(v), 6) for v in a + (b - a) * u]
    F.append(row)
json.dump(F, open(SCENE + "opening.json", "w"), separators=(",", ":"))
print(
    len(F),
    "frames; the board is down (step 266) at",
    round(REC[0] + (266 - A) / (Z - A) * (REC[1] - REC[0]), 3),
    "s; picked up (202) at",
    round(REC[0] + (202 - A) / (Z - A) * (REC[1] - REC[0]), 3),
)
