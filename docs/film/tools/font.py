# /// script
# requires-python = ">=3.10"
# dependencies = ["brotli", "fonttools"]
# ///
"""font.py : Nunito at weight 800 as a plain .ttf, because Blender reads neither .woff2 nor variable fonts"""

import pathlib

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

FILM = pathlib.Path(__file__).parent.parent
font = TTFont(FILM / "node_modules/@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2")
font = instantiateVariableFont(font, {"wght": 800.0})
font.flavor = None
font.save(FILM / "scene/assets/nunito-800.ttf")
