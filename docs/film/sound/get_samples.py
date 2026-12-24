# /// script
# requires-python = ">=3.10"
# ///
"""get_samples.py : downloads the recorded notes named in samples.json from VSCO 2 Community Edition (CC0 1.0)"""

import concurrent.futures as cf
import json
import os
import time
import urllib.parse
import urllib.request

SOURCE = "https://raw.githubusercontent.com/sgossner/VSCO-2-CE/master/"


def get(item):
    path, sample = item
    if os.path.exists(path):
        return 0
    for wait in (1, 2, 4, 8, None):
        try:
            data = urllib.request.urlopen(SOURCE + urllib.parse.quote(sample["src"]), timeout=60).read()
            break
        except OSError:
            if wait is None:
                raise
            time.sleep(wait)
    with open(path + ".part", "wb") as f:
        f.write(data)
    os.rename(path + ".part", path)
    return 1


os.makedirs("vsco", exist_ok=True)
samples = json.load(open("samples.json"))
with cf.ThreadPoolExecutor(8) as pool:
    print("samples downloaded:", sum(pool.map(get, samples.items())), "of", len(samples))
