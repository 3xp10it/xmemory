"""生成扩展图标：橙色圆角背景 + 白色时钟。纯标准库，不依赖 PIL。"""
import zlib
import struct


def rounded_rect_mask(x, y, w, h, r):
    if x < r and y < r:
        return (x - r) ** 2 + (y - r) ** 2 <= r * r
    if x >= w - r and y < r:
        return (x - (w - r)) ** 2 + (y - r) ** 2 <= r * r
    if x < r and y >= h - r:
        return (x - r) ** 2 + (y - (h - r)) ** 2 <= r * r
    if x >= w - r and y >= h - r:
        return (x - (w - r)) ** 2 + (y - (h - r)) ** 2 <= r * r
    return 0 <= x < w and 0 <= y < h


def make_icon(size):
    bg = (234, 88, 12, 255)      # 橙
    fg = (255, 255, 255, 255)    # 白
    px = [[(0, 0, 0, 0)] * size for _ in range(size)]

    r = size * 0.22
    for y in range(size):
        for x in range(size):
            if rounded_rect_mask(x, y, size, size, r):
                px[y][x] = bg

    cx = cy = size / 2.0
    outer = size * 0.30
    inner = size * 0.245

    # 圆环
    for y in range(size):
        for x in range(size):
            d2 = (x - cx) ** 2 + (y - cy) ** 2
            if inner * inner <= d2 <= outer * outer:
                px[y][x] = fg

    t = max(1.0, size * 0.05)

    # 时针（向上）
    for y in range(int(cy - outer * 0.70), int(cy) + 1):
        for x in range(int(cx - t / 2), int(cx + t / 2) + 1):
            if 0 <= x < size and 0 <= y < size:
                px[y][x] = fg

    # 分针（向右）
    for x in range(int(cx), int(cx + outer * 0.55) + 1):
        for y in range(int(cy - t / 2), int(cy + t / 2) + 1):
            if 0 <= x < size and 0 <= y < size:
                px[y][x] = fg

    raw = b""
    for row in px:
        raw += b"\x00" + b"".join(bytes(p) for p in row)

    def chunk(typ, data):
        c = struct.pack(">I", len(data)) + typ + data
        c += struct.pack(">I", zlib.crc32(typ + data) & 0xFFFFFFFF)
        return c

    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


if __name__ == "__main__":
    import os

    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icons")
    os.makedirs(out, exist_ok=True)
    for s in (16, 48, 128):
        with open(os.path.join(out, f"icon{s}.png"), "wb") as f:
            f.write(make_icon(s))
        print("wrote icon%d.png" % s)
