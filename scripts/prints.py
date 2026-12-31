#!/usr/bin/env python3
"""Homepage hero cards: one client logo each, 480x600 WebP.

Run from the repo root (needs Pillow): python3 scripts/prints.py
Reads src/media, writes src/media/prints. The originals are never changed, and
every logo keeps its own colours and sits on a ground from its own brand.
"""
from pathlib import Path
from PIL import Image

M = Path(__file__).resolve().parent.parent / 'src' / 'media'
S = M / 'selects'
W, H = 480, 600
WHITE = (255, 255, 255)

# slug: (logo file, crop box or None, ground, logo width on the card).
# A ground given as an (x, y) pair is sampled from the file, so an opaque logo has no visible edge.
CARDS = {
    'oak-cliff-pilates': (M / 'wp-uploads/2026/06/OCP-Logo-Gold_cirlce.png', None, (432, 250), 410),
    'triton-studios': (S / 'triton-studios/2026_03_10_Triton_Brand_LogoStacked_v01.webp', None, WHITE, 400),
    'lisa-kalmin': (S / 'lisa-kalmin/logo-mark-on-plum.webp', None, (2, 2), 330),
    'darling-reclaimed': (S / 'darling-reclaimed/logo-stacked.webp', None, WHITE, 380),
    'dr-stuart-lipton': (S / 'dr-stuart-lipton/2026_05_05_DrStuartLipton_LogoRefresh_LogoBeige_v01.webp', (170, 200, 1630, 860), (60, 60), 440),
    'van-country': (M / 'wp-uploads/2026/06/VanCountry-Cream-Logo.png', None, 'van', 330),
    'catawba-yaupon': (S / 'catawba-yaupon/2026_08_21_CatawbaYaupon_Rebrand_LogoVersions_v01.webp', (88, 155, 622, 705), (620, 60), 430),
}


def card(src, box, ground, width):
    im = Image.open(src).convert('RGBA')
    if ground == 'van':   # the brand sheet's maroon panel
        sheet = Image.open(S / 'van-country/2026_02_20_VanCountry_Brand_LogoPrimaryJPG_v01.webp').convert('RGB')
        ground = sheet.getpixel((30, 470))
    elif len(ground) == 2:
        ground = im.getpixel(ground)[:3]
    im = im.crop(box or im.getchannel('A').getbbox())
    im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    out = Image.new('RGB', (W, H), ground)
    out.paste(im, ((W - im.width) // 2, (H - im.height) // 2), im)
    return out


if __name__ == '__main__':
    (M / 'prints').mkdir(exist_ok=True)
    for slug, spec in CARDS.items():
        card(*spec).save(M / 'prints' / f'{slug}.webp', quality=88, method=6)
