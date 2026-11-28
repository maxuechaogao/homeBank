# -*- coding: utf-8 -*-
"""生成家庭银行桌面应用图标（ico），纯资源生成，非业务代码。"""
from PIL import Image, ImageDraw, ImageFont
import os

S = 512
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 圆角矩形深蓝背景
radius = 96
d.rounded_rectangle([0, 0, S - 1, S - 1], radius=radius, fill=(26, 54, 93, 255))

# 内描边
d.rounded_rectangle([18, 18, S - 19, S - 19], radius=84,
                    outline=(120, 160, 210, 255), width=6)

# 金币外圈（阴影 + 主盘 + 内圈）
cx, cy, r = S // 2, S // 2 - 10, 168
d.ellipse([cx - r + 8, cy - r + 12, cx + r + 8, cy + r + 12], fill=(10, 25, 45, 160))
d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(245, 197, 24, 255))
d.ellipse([cx - r + 18, cy - r + 18, cx + r - 18, cy + r - 18],
          outline=(205, 150, 10, 255), width=10)

# ¥ 符号
font_path = "C:/Windows/Fonts/arialbd.ttf"
try:
    font = ImageFont.truetype(font_path, 250)
except Exception:
    font = ImageFont.load_default()
text = "\u00a5"  # ¥
bbox = d.textbbox((0, 0), text, font=font)
tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
d.text((cx - tw / 2 - bbox[0], cy - th / 2 - bbox[1] - 6), text,
       font=font, fill=(26, 54, 93, 255))

# 底部飘带文字 BANK
try:
    fsmall = ImageFont.truetype("C:/Windows/Fonts/arialbd.ttf", 46)
except Exception:
    fsmall = ImageFont.load_default()
bb = d.textbbox((0, 0), "BANK", font=fsmall)
w = bb[2] - bb[0]
d.rounded_rectangle([cx - w / 2 - 26, S - 96, cx + w / 2 + 26, S - 34],
                    radius=20, fill=(245, 197, 24, 255))
d.text((cx - w / 2 - bb[0], S - 90 - bb[1]), "BANK", font=fsmall,
       fill=(26, 54, 93, 255))

out = os.path.join(os.path.dirname(__file__), "..", "家庭银行.ico")
out = os.path.abspath(out)
img.save(out, format="ICO", sizes=[(16, 16), (32, 32), (48, 48),
                                   (64, 64), (128, 128), (256, 256)])
print("icon:", out, os.path.getsize(out), "bytes")
