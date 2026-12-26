"""Regenerate the Windows icon from the lotus PNG (requires Pillow)."""
from pathlib import Path
from PIL import Image
build = Path(__file__).resolve().parent.parent / "build"
with Image.open(build / "icon.png") as image:
    image.save(build / "icon.ico", sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])
