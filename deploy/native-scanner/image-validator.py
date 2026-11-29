#!/usr/bin/env python3
"""Run only in the secret-free/offline validator image, never the app worker.
Exit 0: fully decoded accepted image; 1: unsupported/invalid/over-budget input.
Resource exhaustion or missing runtime is an availability failure to the caller.
"""
import resource
import sys
# Hard address-space/CPU/output limits apply before importing native decoders.
resource.setrlimit(resource.RLIMIT_AS, (192 * 1024**2, 192 * 1024**2))
resource.setrlimit(resource.RLIMIT_CPU, (3, 3))
resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
import warnings
import pathlib
import struct
import zlib
from PIL import Image, ImageFile
ImageFile.LOAD_TRUNCATED_IMAGES = False
Image.MAX_IMAGE_PIXELS = 20_000_000
warnings.simplefilter('error')

def strict_png(path):
    # Pillow may accept an IDAT stream producing excess pixels. Verify the exact
    # inflated scanline length with a bounded zlib reader, not the IHDR alone.
    if pathlib.Path(path).stat().st_size > 15 * 1024**2:
        return False
    raw = pathlib.Path(path).read_bytes()
    if raw[:8] != b'\x89PNG\r\n\x1a\n':
        return False
    pos = 8; compressed = []; header = None; count = 0; metadata = 0; idat_ended = False
    ended = False
    while pos < len(raw):
        count += 1
        if count > 4096 or pos + 12 > len(raw): return False
        size = int.from_bytes(raw[pos:pos+4], 'big'); kind = raw[pos+4:pos+8]
        if pos + 12 + size > len(raw): return False
        data = raw[pos+8:pos+8+size]
        crc = int.from_bytes(raw[pos+8+size:pos+12+size], 'big'); pos += 12+size
        if zlib.crc32(kind+data) != crc: return False
        if header is None and kind != b'IHDR': return False
        if kind == b'IHDR':
            if header is not None or size != 13: return False
            header = struct.unpack('>IIBBBBB', data)
        elif kind == b'IDAT':
            if idat_ended: return False
            compressed.append(data)
        elif kind == b'IEND':
            if size or pos != len(raw): return False
            ended = True; break
        else:
            if compressed: idat_ended = True
            if kind in (b'acTL', b'fcTL', b'fdAT', b'zTXt', b'iTXt', b'iCCP'): return False
            if not (kind[0] & 32) and kind != b'PLTE': return False
            metadata += size
            if metadata > 1024**2: return False
    if not header or not compressed or not ended: return False
    width, height, depth, color, compression, filtering, interlace = header
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(color)
    depths = {0: (1,2,4,8,16), 2: (8,16), 3: (1,2,4,8), 4: (8,16), 6: (8,16)}
    if channels is None or depth not in depths[color] or compression or filtering or interlace not in (0,1): return False
    if not 0 < width <= 10000 or not 0 < height <= 10000 or width*height*16 > 64*1024**2: return False
    passes = [(0,0,1,1)] if interlace == 0 else [(0,0,8,8),(4,0,8,8),(0,4,4,8),(2,0,4,4),(0,2,2,4),(1,0,2,2),(0,1,1,2)]
    expected = 0
    for x,y,dx,dy in passes:
        w = max(0, (width-x+dx-1)//dx); h = max(0, (height-y+dy-1)//dy)
        if w and h: expected += h * (1 + (w*channels*depth+7)//8)
    decoder = zlib.decompressobj()
    decoded = decoder.decompress(b''.join(compressed), expected+1)
    return len(decoded) == expected and decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail

def validate(path, mime):
    expected = {'image/png': 'PNG', 'image/jpeg': 'JPEG'}.get(mime)
    if expected is None:
        return False
    if expected == 'PNG' and not strict_png(path):
        return False
    # Explicit format list prevents Pillow probing unrelated installed plugins.
    with Image.open(path, formats=[expected]) as image:
        width, height = image.size
        if image.format != expected or min(width, height) < 1 or max(width, height) > 10000:
            return False
        if width * height > 20_000_000 or width * height * 16 > 64 * 1024**2:
            return False
        if image.mode not in ('1', 'L', 'LA', 'P', 'RGB', 'RGBA', 'CMYK') or getattr(image, 'n_frames', 1) != 1:
            return False
        image.verify()
    # verify() alone does not decompress image data. Reopen and fully load under
    # RLIMIT_AS/CPU + container caps. No conversion/export or second raster copy.
    with Image.open(path, formats=[expected]) as image:
        image.load()
    return True

try:
    accepted = validate(sys.argv[1], sys.argv[2])
except (OSError, ValueError, SyntaxError, Warning, zlib.error, struct.error):
    accepted = False
except MemoryError:
    sys.exit(2)
sys.exit(0 if accepted else 1)
