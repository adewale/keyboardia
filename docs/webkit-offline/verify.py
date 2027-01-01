"""Check a 48 kHz marker capture without an audio decoder or browser."""
from pathlib import Path
import struct
import sys


def inspect(path):
    raw = path.read_bytes()
    frames = 31200
    if len(raw) != frames * 4:
        raise ValueError(f'{path} must contain {frames} mono Float32LE frames')
    data = struct.unpack(f'<{frames}f', raw)
    cursor = i = 0
    gaps = []
    while i < frames:
        if data[i] == 0:
            start = i
            while i < frames and data[i] == 0:
                i += 1
            if start % 128 or (i < frames and i % 128):
                raise ValueError(f'Unaligned gap at [{start}, {i})')
            resumed = int(data[i] * 65536 - 1) if i < frames else None
            gaps.append((start, i, resumed))
        else:
            if data[i] != (cursor + 1) / 65536:
                raise ValueError(f'Unexpected source frame at output {i}, expected {cursor}')
            cursor += 1
            i += 1
    if not gaps:
        raise ValueError('No interruption found')
    for start, end, resumed in gaps:
        tail = f'source {resumed} at output {end}' if resumed is not None else 'silent through end'
        print(f'{path.name}  [{start}, {end})  {end - start} silent frames  {tail}')
    print(f'Verified all {frames} frames, including {cursor} exact ramp values')
    return gaps


if __name__ == '__main__':
    for arg in sys.argv[1:]:
        inspect(Path(arg))
    if not sys.argv[1:]:
        gaps = inspect(Path(__file__).with_name('interrupted.f32'))
        if gaps != [(1536, 1664, 1536)]:
            raise ValueError('Unexpected interruption in attached capture')
