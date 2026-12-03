from PIL import Image, ImageDraw
import os, shutil

SRC = 'E:/scratch/truckopti-droid/frontend/public/pwa-512x512.png'
RES = 'E:/scratch/truckopti-droid/frontend/android/app/src/main/res'
src = Image.open(SRC).convert('RGBA')  # 512x512, blue (#1e40af) square with white disc and 'TO'

LEGACY = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}
FOREGROUND = {'mdpi': 108, 'hdpi': 162, 'xhdpi': 216, 'xxhdpi': 324, 'xxxhdpi': 432}  # 108dp canvas
DISC_SRC_R = 194          # white disc radius inside the 512px source (disc spans ~64..448)
SAFE_DP = 64              # disc diameter in dp, inside the 66dp adaptive safe zone
CANVAS_DP = 108

def square(size):
    return src.resize((size, size), Image.LANCZOS)

def supersampled_mask(size, kind):
    big = size * 4
    m = Image.new('L', (big, big), 0)
    d = ImageDraw.Draw(m)
    if kind == 'circle':
        d.ellipse((0, 0, big - 1, big - 1), fill=255)
    else:  # disc around centre (256,256) in source coords scaled to big
        r = DISC_SRC_R * big / 512
        c = big / 2
        d.ellipse((c - r, c - r, c + r, c + r), fill=255)
    return m.resize((size, size), Image.LANCZOS)

def round_icon(size):
    img = square(size)
    img.putalpha(supersampled_mask(size, 'circle'))
    return img

def foreground(size):
    # disc only (transparent outside), centred, diameter SAFE_DP out of CANVAS_DP
    disc = src.copy()
    disc.putalpha(supersampled_mask(512, 'disc'))
    disc_px = size * SAFE_DP / CANVAS_DP
    scale_px = round(disc_px / (2 * DISC_SRC_R) * 512)
    scaled = disc.resize((scale_px, scale_px), Image.LANCZOS)
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    off = (size - scale_px) // 2
    canvas.alpha_composite(scaled, (off, off))
    return canvas

def save(img, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, format='PNG', optimize=True)

for dpi, px in LEGACY.items():
    d = os.path.join(RES, f'mipmap-{dpi}')
    save(square(px), os.path.join(d, 'ic_launcher.png'))
    save(round_icon(px), os.path.join(d, 'ic_launcher_round.png'))

for dpi, px in FOREGROUND.items():
    d = os.path.join(RES, f'mipmap-{dpi}')
    save(foreground(px), os.path.join(d, 'ic_launcher_foreground.png'))

# splash: same brand mark (its blue matches the splash background) centred by the layer-list
save(src, os.path.join(RES, 'drawable-nodpi', 'splash_logo.png'))
print('ok')
