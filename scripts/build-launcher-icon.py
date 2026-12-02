"""
THE PARTNER APP'S LAUNCHER ICON — True Serve Pro.

"partner app ka logo or image white kro or sth Pro likho icon main": a WHITE
plate, the coloured True Serve T on it, and a PRO tag under the mark, so the
shop's app reads apart from the customer app's teal icon on the same phone.

Run from the partner folder:  python3 scripts/build-launcher-icon.py
It derives every density from `../core/brand/mark.png` (the T for light
grounds), so changing the artwork is changing one file and running this.

  ic_launcher_foreground.png  adaptive foreground (108dp canvas, art kept in
                              the middle 72dp the launcher's mask keeps)
  ic_launcher.png             legacy square, white rounded plate
  ic_launcher_round.png       legacy round, white circle
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
MARK = ROOT.parent / "core" / "brand" / "mark.png"
RES = ROOT / "android" / "app" / "src" / "main" / "res"
TEAL = (11, 74, 80, 255)  # the brand's deep teal, as on the old icon ground
FONT = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"

# density → (legacy icon px, adaptive foreground px)
SIZES = {"mdpi": (48, 108), "hdpi": (72, 162), "xhdpi": (96, 216), "xxhdpi": (144, 324), "xxxhdpi": (192, 432)}


def art(size: int, span: float) -> Image.Image:
    """The T over a PRO tag, centred on a transparent `size` square; the pair spans `span` of it."""
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    mark = Image.open(MARK).convert("RGBA")
    box = size * span
    mark_w = int(box * 0.92)
    mark_h = int(mark.height * mark_w / mark.width)
    mark = mark.resize((mark_w, mark_h), Image.LANCZOS)

    tag_h = max(6, int(box * 0.26))
    gap = int(box * 0.07)
    total_h = mark_h + gap + tag_h
    top = int((size - total_h) / 2)
    canvas.alpha_composite(mark, (int((size - mark_w) / 2), top))

    draw = ImageDraw.Draw(canvas)
    font = ImageFont.truetype(FONT, max(5, int(tag_h * 0.72)))
    text = "PRO"
    tw = draw.textlength(text, font=font)
    pad = tag_h * 0.55
    tag_w = tw + pad * 2
    x0 = (size - tag_w) / 2
    y0 = top + mark_h + gap
    draw.rounded_rectangle([x0, y0, x0 + tag_w, y0 + tag_h], radius=tag_h / 2, fill=TEAL)
    # Letter-spaced by hand: PIL has no tracking, and PRO set tight reads as a blob.
    spacing = tag_h * 0.06
    cx = x0 + pad - spacing
    for ch in text:
        draw.text((cx, y0 + tag_h / 2), ch, font=font, fill=(255, 255, 255, 255), anchor="lm")
        cx += draw.textlength(ch, font=font) + spacing
    return canvas


def plate(size: int, round_: bool) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if round_:
        d.ellipse([0, 0, size - 1, size - 1], fill=(255, 255, 255, 255))
    else:
        d.rounded_rectangle([0, 0, size - 1, size - 1], radius=size * 0.22, fill=(255, 255, 255, 255))
    img.alpha_composite(art(size, 0.62 if round_ else 0.66))
    return img


for density, (legacy, fg) in SIZES.items():
    out = RES / f"mipmap-{density}"
    # 0.5 of the 108dp canvas keeps the pair well inside the 72dp safe zone.
    art(fg, 0.5).save(out / "ic_launcher_foreground.png")
    plate(legacy, False).save(out / "ic_launcher.png")
    plate(legacy, True).save(out / "ic_launcher_round.png")
    print(density, legacy, fg)
