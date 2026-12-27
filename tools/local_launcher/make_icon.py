"""The launcher's icon: a GPU chip with a small network on it, on the dashboard's gradient.

Drawn at 4x and downsampled (LANCZOS) for clean edges, then written as a multi-size .ico.
"""
import math
import os

from PIL import Image, ImageDraw, ImageFilter

OUT = r"E:\ai\local_model_launcher.ico"
PNG = r"E:\ai\local_model_launcher.png"
S = 512
SS = 4                      # the supersampling factor
W = S * SS

BLUE = (37, 99, 235)
BLUE_L = (59, 130, 246)
VIOLET = (124, 58, 237)
VIOLET_D = (91, 33, 182)


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def gradient_bg():
    """the rounded square: a diagonal gradient with a soft light in the top left"""
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = int(W * 0.22)
    for i in range(W):
        t = i / (W - 1)
        # the diagonal gradient, blue (top left) -> violet (bottom right)
        c = lerp(BLUE_L, VIOLET, min(1.0, t * 1.15))
        d.line([(i, 0), (i, W)], fill=c + (255,))
    # the rounded mask
    mask = Image.new("L", (W, W), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, W - 1, W - 1], radius=r, fill=255)
    # a soft light in the top left corner
    glow = Image.new("L", (W, W), 0)
    ImageDraw.Draw(glow).ellipse([-W * 0.25, -W * 0.35, W * 0.75, W * 0.55], fill=90)
    glow = glow.filter(ImageFilter.GaussianBlur(W * 0.09))
    img = Image.composite(Image.new("RGBA", (W, W), (255, 255, 255, 255)), img, glow)
    img.putalpha(mask)
    return img


def chip(d, cx, cy, size, pad):
    """a white chip: the body, the pins, and a small network inside"""
    hw = size / 2
    body = [cx - hw, cy - hw, cx + hw, cy + hw]
    d.rounded_rectangle(body, radius=size * 0.17, fill=(255, 255, 255, 255))
    # the pins (three on each side)
    n = 3
    for k in range(n):
        t = -0.52 + k * 0.52
        for sgn in (-1, 1):
            off = hw * t
            a = (cx + off, cy + sgn * hw)
            b = (cx + off, cy + sgn * (hw + pad))
            d.line([a, b], fill=(255, 255, 255, 255), width=int(size * 0.075))
            a = (cx + sgn * hw, cy + off)
            b = (cx + sgn * (hw + pad), cy + off)
            d.line([a, b], fill=(255, 255, 255, 255), width=int(size * 0.075))
    # the network inside (the model): three nodes and their links, cut out of the chip
    r = size * 0.075
    nodes = [(cx - hw * 0.42, cy + hw * 0.30), (cx, cy - hw * 0.34), (cx + hw * 0.42, cy + hw * 0.30)]
    for i in range(len(nodes)):
        for j in range(i + 1, len(nodes)):
            d.line([nodes[i], nodes[j]], fill=(37, 99, 235, 235), width=int(size * 0.052))
    for i, (x, y) in enumerate(nodes):
        rr = r * (1.0 if i != 1 else 1.18)
        d.ellipse([x - rr, y - rr, x + rr, y + rr], fill=(37, 99, 235, 255))


def main():
    bg = gradient_bg()
    d = ImageDraw.Draw(bg)
    # the chip's drop shadow
    shadow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        [W * 0.26, W * 0.30, W * 0.74, W * 0.78], radius=W * 0.07, fill=(10, 20, 60, 120))
    shadow = shadow.filter(ImageFilter.GaussianBlur(W * 0.035))
    bg = Image.alpha_composite(bg, shadow)
    d = ImageDraw.Draw(bg)
    chip(d, W / 2, W * 0.53, W * 0.40, W * 0.055)
    # a small accent bar (the memory bar)
    d.rounded_rectangle([W * 0.36, W * 0.845, W * 0.64, W * 0.875], radius=W * 0.015,
                        fill=(255, 255, 255, 215))
    img = bg.resize((S, S), Image.LANCZOS)
    img.save(PNG)
    img.save(OUT, sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)])
    print("the icon: %s (%d bytes), the png: %s" % (OUT, os.path.getsize(OUT), PNG))
    for sz in (256, 64, 32, 16):
        img.resize((sz, sz), Image.LANCZOS).save(r"E:\ai\dl\icon_%d.png" % sz)
    print("the previews are in E:\\ai\\dl\\icon_*.png")


if __name__ == "__main__":
    main()
