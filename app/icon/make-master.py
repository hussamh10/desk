#!/usr/bin/env python3
"""Makes the desk icon, option G5 (mint plate, the pointing monitor), as icon-1024.png and the two page icons in ../../static/. Needs Pillow and numpy.
source.png is the cartoon monitor on a transparent background. Steps:
 1. Halo: edge pixels with partial alpha carry the white of the old background. They get the colour of the opaque pixels within 3 px (the black outline); alpha stays.
 2. The right arm and glove are cut off along the monitor housing's outer outline (polygon R below). Nothing else is cut: the black outline stays whole all the way round,
    the top edge included. (An earlier version clipped the monitor with a straight-edged polygon and cut the top outline away: the top of the monitor seemed to vanish.)
    A small dark tick that the arm left on the housing's grey side face is filled from the grey above and below.
 3. The figure is turned 7 degrees, scaled 1.00, and placed on a mint gradient plate with a soft shadow. The plate is an 824 px rounded square (185 px radius) on a 1024 px
    canvas, transparent outside (Apple's icon grid). The scale and place were searched so that every pixel of the monitor frame lies inside that square inset by 28 px (check at the end).
    The left hand may cross the left edge. The stand is cut by the bottom.
 4. sips makes icon-32.png and apple-touch-icon.png (180 px) from the master. app/build.sh makes Desk.icns from it with sips and iconutil.
The other options (A to I, G1 to G8) are made by options/make-options.py."""
import subprocess
from collections import deque
from pathlib import Path
import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter

here = Path(__file__).resolve().parent
S, PLATE, RAD, OFF = 1024, 824, 185, 100
SCALE, ROT, CENTRE = 1.00, -7, (512, 532)          # CENTRE: where the centre of the figure's crop box lands on the canvas
PLATE_TOP, PLATE_BOTTOM, SHADOW = (176, 236, 210), (52, 176, 156), (0, 70, 60)

im = Image.open(here / "source.png").convert("RGBA"); px = im.load(); W, H = im.size
# 1. halo
ext = bytearray(W * H); q = deque()
def seed(x, y):
    if px[x, y][3] < 255 and not ext[y * W + x]: ext[y * W + x] = 1; q.append((x, y))
for x in range(W): seed(x, 0); seed(x, H - 1)
for y in range(H): seed(0, y); seed(W - 1, y)
while q:
    x, y = q.popleft()
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        nx, ny = x + dx, y + dy
        if 0 <= nx < W and 0 <= ny < H and not ext[ny * W + nx] and px[nx, ny][3] == 0: ext[ny * W + nx] = 1; q.append((nx, ny))
art = im.copy(); ap = art.load()
for y in range(H):
    for x in range(W):
        if 0 < px[x, y][3] < 255 and any(0 <= x + dx < W and 0 <= y + dy < H and ext[(y + dy) * W + x + dx] for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))):
            s = [0, 0, 0]; n = 0
            for dy in range(-3, 4):
                for dx in range(-3, 4):
                    xx, yy = x + dx, y + dy
                    if 0 <= xx < W and 0 <= yy < H and px[xx, yy][3] == 255:
                        c = px[xx, yy]; s[0] += c[0]; s[1] += c[1]; s[2] += c[2]; n += 1
            if n: ap[x, y] = (s[0] // n, s[1] // n, s[2] // n, px[x, y][3])
# 1b. stray specks: the source has 19 small loose pieces (dashes near the base and the hand, 3 to 133 px each). Keep only the main figure (284,658 px).
mask = np.array(art.getchannel("A")) > 0; lab = np.zeros(mask.shape, bool)
seed_pt = next((x, y) for y in range(H) for x in range(W) if mask[y, x] and 300 < x < 600 and 200 < y < 400)       # a pixel of the screen
dq = deque([seed_pt]); lab[seed_pt[1], seed_pt[0]] = True
while dq:
    cx, cy = dq.popleft()
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1)):
        nx, ny = cx + dx, cy + dy
        if 0 <= nx < W and 0 <= ny < H and mask[ny, nx] and not lab[ny, nx]: lab[ny, nx] = True; dq.append((nx, ny))
art.putalpha(ImageChops.multiply(art.getchannel("A"), Image.fromarray((lab * 255).astype("uint8"))))
ap = art.load()
# 1c. the source's outline has a gap: along the lower-left edge of the base a thin white line stands where the black outline should be. Any light pixel within 2 px
#     of the outside becomes outline black, so the outline is continuous all the way round.
ext2 = np.array(art.getchannel("A")) < 128
near = ext2.copy()
for _ in range(2):
    nb = near.copy(); nb[1:, :] |= near[:-1, :]; nb[:-1, :] |= near[1:, :]; nb[:, 1:] |= near[:, :-1]; nb[:, :-1] |= near[:, 1:]; near = nb
ap = art.load(); fixed = 0
for y in range(H):
    for x in range(W):
        r, g, b, a = ap[x, y]
        if near[y, x] and a >= 128 and (r + g + b) // 3 > 120 and y > 560:
            ap[x, y] = (34, 26, 26, a); fixed += 1
print("outline gap: recoloured", fixed, "light pixels at the edge of the base")
# 2. the tick on the housing's side face, then the right arm and glove
for yy in range(349, 376):
    for xx in range(738, 761):
        r, g, b, a = ap[xx, yy]
        up, dn = ap[xx + 2, yy - 12], ap[xx - 2, yy + 12]
        if a and r + g + b < (sum(up[:3]) + sum(dn[:3])) // 2 - 12:
            ap[xx, yy] = tuple((up[k] + dn[k]) // 2 for k in range(3)) + (255,)
def edge_x(y): return 820.5 - (820.5 - 746.5) * (y - 132) / (492 - 132)           # the housing's outer outline, shaved by 1.5 px
R = [(edge_x(345), 345), (1000, 345), (1000, 720), (690, 720), (746.5, 492)]
cut = Image.new("L", (W * 4, H * 4), 255); ImageDraw.Draw(cut).polygon([(x * 4, y * 4) for x, y in R], fill=0)
art.putalpha(ImageChops.multiply(art.getchannel("A"), cut.resize((W, H), Image.LANCZOS)))
BOX = (0, 39, 909, 680)
figure = art.crop(BOX)
# 3. the plate and the figure
plate = Image.new("RGBA", (S, S))
d = ImageDraw.Draw(plate)
for y in range(S):
    t = min(1, max(0, (y - OFF) / PLATE))
    d.line([(0, y), (S, y)], fill=tuple(round(PLATE_TOP[i] + (PLATE_BOTTOM[i] - PLATE_TOP[i]) * t) for i in range(3)) + (255,))
a = figure.resize((round(figure.width * SCALE), round(figure.height * SCALE)), Image.LANCZOS).rotate(ROT, resample=Image.BICUBIC, expand=True)
pos = (round(CENTRE[0] - a.width / 2), round(CENTRE[1] - a.height / 2))
sh = Image.new("RGBA", (S, S), (0, 0, 0, 0)); solid = Image.new("RGBA", a.size, SHADOW + (255,)); solid.putalpha(a.getchannel("A").point(lambda v: int(v * 0.30)))
sh.paste(solid, (pos[0], pos[1] + 20), solid); plate.alpha_composite(sh.filter(ImageFilter.GaussianBlur(16)))
plate.alpha_composite(a, pos)
def rrect(inset, rad, ss=4):
    m = Image.new("L", (S * ss, S * ss), 0)
    ImageDraw.Draw(m).rounded_rectangle(((OFF + inset) * ss, (OFF + inset) * ss, (OFF + PLATE - inset) * ss - 1, (OFF + PLATE - inset) * ss - 1), radius=rad * ss, fill=255)
    return m.resize((S, S), Image.LANCZOS)
out = plate.copy(); out.putalpha(ImageChops.multiply(plate.getchannel("A"), rrect(0, RAD)))
ring = rrect(0, RAD).filter(ImageFilter.MinFilter(5)); edge = ImageChops.subtract(rrect(0, RAD), ring).point(lambda v: int(v * 0.12))          # a faint edge, as in the options
out.alpha_composite(Image.merge("RGBA", (Image.new("L", (S, S), 0),) * 3 + (edge,)))
out.save(here / "icon-1024.png")
# check: the monitor frame (source x >= 297, y <= 505, no arms) lies inside the square inset by 28 px
frame = art.copy(); m = Image.new("L", (W, H), 0); ImageDraw.Draw(m).rectangle((297, 0, W, 505), fill=255)
frame.putalpha(ImageChops.multiply(frame.getchannel("A"), m)); frame = frame.crop(BOX).resize(a.size if False else (round(figure.width * SCALE), round(figure.height * SCALE)), Image.LANCZOS).rotate(ROT, resample=Image.BICUBIC, expand=True)
canvas = Image.new("L", (S, S), 0); canvas.paste(frame.getchannel("A"), pos)
outside = (np.array(canvas) > 20) & ~(np.array(rrect(28, RAD - 28)) > 127)
print("monitor frame pixels outside the 28 px inset square:", int(outside.sum()))
static = here.parent.parent / "static"
subprocess.run(["sips", "-z", "32", "32", str(here / "icon-1024.png"), "--out", str(static / "icon-32.png")], check=True, capture_output=True)
subprocess.run(["sips", "-z", "180", "180", str(here / "icon-1024.png"), "--out", str(static / "apple-touch-icon.png")], check=True, capture_output=True)
print("wrote icon-1024.png, static/icon-32.png, static/apple-touch-icon.png")
