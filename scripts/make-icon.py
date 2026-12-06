"""生成应用图标：resources/icon.png(256) / resources/tray.png(32) / build/icon.ico(多尺寸 256 起)"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BLUE = (22, 119, 255, 255)
BLUE_DARK = (11, 90, 205, 255)
WHITE = (255, 255, 255, 255)


def draw_icon(size: int) -> Image.Image:
    scale = 4
    s = size * scale
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    radius = int(s * 0.22)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=radius, fill=BLUE)
    # 文件夹主体
    left, top, right, bottom = int(s * 0.18), int(s * 0.28), int(s * 0.82), int(s * 0.74)
    tab_h = int(s * 0.09)
    d.rounded_rectangle(
        [left, top, int(s * 0.48), top + tab_h], radius=int(s * 0.03), fill=WHITE
    )
    d.rounded_rectangle(
        [left, top + tab_h // 2, right, bottom], radius=int(s * 0.05), fill=WHITE
    )
    # 三条横线代表清单
    line_w = int(s * 0.06)
    for i, y in enumerate((0.46, 0.56, 0.66)):
        d.rounded_rectangle(
            [int(s * 0.30), int(s * y), int(s * (0.70 - i * 0.08)), int(s * y) + line_w],
            radius=line_w // 2,
            fill=BLUE_DARK,
        )
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    icon = draw_icon(256)
    (ROOT / 'resources').mkdir(exist_ok=True)
    (ROOT / 'build').mkdir(exist_ok=True)
    icon.save(ROOT / 'resources' / 'icon.png')
    draw_icon(32).save(ROOT / 'resources' / 'tray.png')
    sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    icon.save(ROOT / 'build' / 'icon.ico', format='ICO', sizes=sizes)
    print('icons written:', (ROOT / 'build' / 'icon.ico').stat().st_size, 'bytes')


if __name__ == '__main__':
    main()
