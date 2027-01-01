#!/usr/bin/env python3
"""Deterministic, dependency-free PNG generator for the addon's textures/icons."""

import math
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def png_chunk(tag, data):
    return (struct.pack('>I', len(data)) + tag + data +
            struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff))


def write_png(path, width, height, pixels):
    """pixels: row-major list of (r, g, b, a) tuples, 0..255."""
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # filter type None
        for x in range(width):
            raw.extend(pixels[y * width + x])
    ihdr = struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n')
        f.write(png_chunk(b'IHDR', ihdr))
        f.write(png_chunk(b'IDAT', zlib.compress(bytes(raw), 9)))
        f.write(png_chunk(b'IEND', b''))


def hash2(ix, iy, seed=0):
    n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) & 0xffffffff
    n = ((n ^ (n >> 13)) * 1274126177) & 0xffffffff
    return ((n ^ (n >> 16)) & 0xffffff) / 0xffffff


def smooth_noise(x, y, seed=0):
    ix, iy = math.floor(x), math.floor(y)
    fx, fy = x - ix, y - iy
    fx = fx * fx * (3 - 2 * fx)
    fy = fy * fy * (3 - 2 * fy)
    a = hash2(ix, iy, seed)
    b = hash2(ix + 1, iy, seed)
    c = hash2(ix, iy + 1, seed)
    d = hash2(ix + 1, iy + 1, seed)
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def fbm(x, y, seed=0):
    total, amp, freq = 0.0, 0.5, 1.0
    for octave in range(4):
        total += amp * smooth_noise(x * freq, y * freq, seed + octave * 17)
        freq *= 2.05
        amp *= 0.5
    return total


def clamp_byte(v):
    return max(0, min(255, int(round(v))))


def smoke_texture(size=64):
    """Soft billowing cloud sprite: white with alpha so Molang tinting controls color."""
    pixels = []
    for y in range(size):
        for x in range(size):
            nx = (x + 0.5) / size * 2 - 1
            ny = (y + 0.5) / size * 2 - 1
            dist = math.hypot(nx, ny)
            angle = math.atan2(ny, nx)
            # Organic radial edge driven by low-frequency noise.
            wobble = fbm(math.cos(angle) * 1.4 + 2.0, math.sin(angle) * 1.4 + 2.0, 11) - 0.5
            edge = 0.84 + wobble * 0.28
            radial = max(0.0, 1.0 - dist / edge)
            radial = (radial * radial * (3 - 2 * radial)) ** 0.72
            detail = 0.78 + 0.22 * fbm(nx * 3.2 + 3.0, ny * 3.2 + 3.0, 41)
            alpha = clamp_byte(255 * radial * detail)
            shade = clamp_byte(210 + 45 * detail)
            pixels.append((shade, shade, shade, alpha))
    return pixels


def pack_icon(size=128):
    """Dark obsidian tile with a faint smoke halo and a pale teal adaptation heart."""
    pixels = []
    for y in range(size):
        for x in range(size):
            nx = (x + 0.5) / size * 2 - 1
            ny = (y + 0.5) / size * 2 - 1
            dist = math.hypot(nx, ny)
            smoke = fbm(nx * 2.6 + 4.0, ny * 2.6 + 4.0, 7)
            bg = 11 + 13 * max(0, 1 - dist) + 14 * smoke
            r, g, b = bg * 0.85, bg * 0.95, bg * 1.25

            # Ring of dark smoke around the sigil.
            ring = math.exp(-((dist - 0.72) / 0.13) ** 2) * (0.35 + 0.65 * smoke)
            r += ring * 24
            g += ring * 30
            b += ring * 42

            # Heart implicit curve (scaled and centered).
            hx = nx / 0.62
            hy = -(ny + 0.05) / 0.62
            f = (hx * hx + hy * hy - 1) ** 3 - hx * hx * (hy ** 3)
            edge = max(0.0, min(1.0, (0.06 - abs(f)) / 0.06))
            fill = 1.0 if f < 0 else edge
            glow = math.exp(-max(0.0, f) * 4.0) * 0.25
            accent = min(1.0, fill + glow)
            r = r * (1 - accent) + 108 * accent
            g = g * (1 - accent) + 224 * accent
            b = b * (1 - accent) + 214 * accent

            pixels.append((clamp_byte(r), clamp_byte(g), clamp_byte(b), 255))
    return pixels


def main():
    smoke_path = os.path.join(ROOT, 'Adaptation_RP', 'textures', 'particle', 'adaptation_smoke.png')
    bp_icon = os.path.join(ROOT, 'Adaptation_BP', 'pack_icon.png')
    rp_icon = os.path.join(ROOT, 'Adaptation_RP', 'pack_icon.png')
    write_png(smoke_path, 64, 64, smoke_texture(64))
    icon = pack_icon(128)
    write_png(bp_icon, 128, 128, icon)
    write_png(rp_icon, 128, 128, icon)
    for path in (smoke_path, bp_icon, rp_icon):
        print(f'wrote {os.path.relpath(path, ROOT)} ({os.path.getsize(path)} bytes)')


if __name__ == '__main__':
    main()
