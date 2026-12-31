#!/usr/bin/env python3
"""Homepage hero cards: the client's logo over a faded piece of their website, 480x600 WebP.

Run from the repo root (needs Pillow): python3 scripts/prints.py
Reads src/media, writes src/media/prints. The originals are never changed.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageOps

M = Path(__file__).resolve().parent.parent / 'src' / 'media'
S = M / 'selects'
W, H = 480, 600


def own(path, box=None):
    """A logo file with transparency, in its own colours."""
    im = Image.open(path).convert('RGBA')
    return im.crop(box or im.getchannel('A').getbbox())


def white(path, box=None):
    """The one-colour white version, for a dark ground."""
    a = own(path, box).getchannel('A')
    im = Image.new('RGBA', a.size, (255, 255, 255, 0))
    im.putalpha(a)
    return im


def white_from_flat(path, box, light_ink=False):
    """White version of a one-colour logo that was saved on a flat ground."""
    g = Image.open(path).convert('L').crop(box)
    g = g if light_ink else ImageOps.invert(g)
    lo, hi = g.getpixel((g.width - 2, g.height // 2)) + 12, g.getextrema()[1]
    a = g.point(lambda v: max(0, min(255, round((v - lo) * 255 / (hi - lo)))))
    im = Image.new('RGBA', a.size, (255, 255, 255, 0))
    im.putalpha(a)
    return im.crop(a.getbbox())


def disc(path, box):
    """A round seal cut out of the flat ground it was saved on."""
    im = Image.open(path).convert('RGBA').crop(box)
    m = Image.new('L', (im.width * 4, im.height * 4), 0)
    ImageDraw.Draw(m).ellipse((4, 4, m.width - 5, m.height - 5), fill=255)
    im.putalpha(m.resize(im.size, Image.LANCZOS))
    return im


CATAWBA = S / 'catawba-yaupon/2026_08_21_CatawbaYaupon_Rebrand_LogoVersions_v01.webp'
LIPTON = S / 'dr-stuart-lipton/2026_05_05_DrStuartLipton_LogoRefresh_LogoBeige_v01.webp'

# slug: website image, crop left/top/height (4:5 window), tint, fade at top and bottom, logo, logo width, logo centre y
CARDS = {
    'oak-cliff-pilates': (S / 'oak-cliff-pilates/website-your-style.webp', (262, 0, 423), (20, 18, 16), (.25, .7),
                          lambda: own(M / 'wp-uploads/2026/06/OCP-Logo-Gold_cirlce.png'), 260, 430),
    'triton-studios': (S / 'triton-studios/2026_07_21_Triton_Website_Homepage_v01.webp', (830, 105, 1195), (12, 10, 50), (.35, .1),
                       lambda: white(S / 'triton-studios/2026_03_10_Triton_Brand_LogoStacked_v01.webp'), 340, 150),
    'lisa-kalmin': (S / 'lisa-kalmin/website-hallway.webp', (1192, 440, 510), (52, 34, 47), (.35, .35),
                    lambda: white_from_flat(S / 'lisa-kalmin/logo-mark-on-plum.webp', None, True), 320, 290),
    'darling-reclaimed': (S / 'darling-reclaimed/website-peel-and-stick.webp', (0, 250, 1175), (30, 20, 14), (0, .15), None, 0, 0),
    'dr-stuart-lipton': (S / 'dr-stuart-lipton/2026_05_12_DrStuartLipton_Website_HomepageSS_v01.webp', (960, 260, 1040), (14, 14, 18), (.15, .85),
                         lambda: white_from_flat(LIPTON, (170, 200, 1630, 900)), 420, 445),
    'van-country': (S / 'van-country/2026_04_02_VanCountry_Website_FooterBackground_v01.webp', (547, 40, 1500), (60, 18, 16), (.55, .15),
                    lambda: own(M / 'wp-uploads/2026/06/VanCountry-Cream-Logo.png'), 210, 142),
    # Kija did the brand and packaging here, not the site, so the ground is the pack's pottery pattern
    'catawba-yaupon': (S / 'catawba-yaupon/2026_09_11_CatawbaYaupon_Packaging_LabelBlack_v01-p1.webp', None, (28, 24, 20), (.3, .3),
                       lambda: disc(CATAWBA, (131, 164, 583, 612)), 370, 300),
}


def ground(src, at):
    im = Image.open(src).convert('RGB')
    if at is None:   # repeat a clean stretch of the pattern band at the foot of the label
        band = im.crop((0, 1645, 285, 1795))
        band = band.resize((band.width * 480 // 285, band.height * 480 // 285), Image.LANCZOS)
        out = Image.new('RGB', (W, H))
        for i, y in enumerate(range(0, H, band.height)):
            out.paste(ImageOps.flip(band) if i % 2 else band, (0, y))
        return out
    x, y, h = at
    return im.resize((W, H), Image.LANCZOS, box=(x, y, min(im.width, x + h * W / H), y + h))


def card(src, at, tint, fade, logo, width, cy):
    out = ground(src, at)
    mask = Image.new('L', (1, H))
    mask.putdata([round(255 * (fade[0] + (fade[1] - fade[0]) * min(1, y / (H * .7)))) for y in range(H)])
    out.paste(Image.new('RGB', (W, H), tint), (0, 0), mask.resize((W, H)))
    if logo:
        im = logo()
        im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
        out.paste(im, ((W - width) // 2, round(cy - im.height / 2)), im)
    return out


if __name__ == '__main__':
    (M / 'prints').mkdir(exist_ok=True)
    for slug, spec in CARDS.items():
        card(*spec).save(M / 'prints' / f'{slug}.webp', quality=84, method=6)
