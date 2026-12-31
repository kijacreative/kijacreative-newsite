#!/usr/bin/env python3
"""Homepage hero prints: 4:5 card crops of real client work, 480x600 WebP.

Run from the repo root (needs Pillow): python3 scripts/prints.py
Reads src/media, writes src/media/prints. The originals are never changed.
"""
from pathlib import Path
from PIL import Image

M = Path(__file__).resolve().parent.parent / 'src' / 'media'
S = M / 'selects'
W, H = 480, 600


def crop(src, x=0.5, y=0.5):
    """Largest 4:5 window; x and y place it, 0 to 1."""
    im = Image.open(src).convert('RGB')
    w = min(im.width, im.height * W / H)
    h = w * H / W
    left, top = (im.width - w) * x, (im.height - h) * y
    return im.resize((W, H), Image.LANCZOS, box=(left, top, left + w, top + h))


def catawba():
    """The three-logo showcase is a wide strip. Same three marks, same cream
    ground, restacked so they stay readable on a tall card."""
    im = Image.open(S / 'catawba-yaupon/2026_08_21_CatawbaYaupon_Rebrand_LogoVersions_v01.webp').convert('RGB')
    out = Image.new('RGB', (W, H), im.getpixel((620, 60)))
    # (box in the original, target width, centre x, centre y)
    for box, w, cx, cy in CATAWBA:
        part = im.crop(box)
        part = part.resize((w, round(part.height * w / part.width)), Image.LANCZOS)
        out.paste(part, (round(cx - part.width / 2), round(cy - part.height / 2)))
    return out


CATAWBA = [((88, 155, 622, 705), 240, 128, 172), ((1244, 196, 1711, 658), 210, 360, 156), ((632, 285, 1168, 548), 400, 240, 440)]

def lisa():
    """The site's opening line, whole. The plain ground above and below it is
    carried on to fill the tall card."""
    im = Image.open(M / 'studio/lisa-kalmin/lk-hero.webp').convert('RGB')
    x0, x1, y0, y1, above, below = 36, 700, 100, 625, 140, 165
    w = x1 - x0
    out = Image.new('RGB', (w, above + (y1 - y0) + below))
    out.paste(im.crop((x0, y0, x1, y0 + 1)).resize((w, above)), (0, 0))
    out.paste(im.crop((x0, y0, x1, y1)), (0, above))
    out.paste(im.crop((x0, y1 - 1, x1, y1)).resize((w, below)), (0, above + y1 - y0))
    return out.resize((W, H), Image.LANCZOS)


PRINTS = {
    'oak-cliff-pilates': lambda: crop(M / 'wp-uploads/2026/02/OCP-Grand-Opening-308-scaled.webp'),
    'triton-studios': lambda: crop(S / 'triton-studios/2026_08_07_Triton_SpirioCampaign_HeroFeed_v01.webp'),
    'lisa-kalmin': lisa,
    'darling-reclaimed': lambda: crop(S / 'darling-reclaimed/living-room-wall.webp'),
    'dr-stuart-lipton': lambda: crop(S / 'dr-stuart-lipton/2026_05_12_DrStuartLipton_Ads_AdConcept1Feed_v01.webp'),
    'van-country': lambda: crop(S / 'van-country/2026_04_02_VanCountry_Website_FooterBackground_v01.webp', x=0.8),
    'catawba-yaupon': catawba,
}

if __name__ == '__main__':
    (M / 'prints').mkdir(exist_ok=True)
    for slug, make in PRINTS.items():
        make().save(M / 'prints' / f'{slug}.webp', quality=80, method=6)
