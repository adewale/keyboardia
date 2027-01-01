"""Rebuild isolated TinySOL layers from an unpacked TinySOL 6.0 archive.

Run from app/ with python3 scripts/wind-dynamics.py SOURCE_ROOT NEW_DIRECTORY.
"""
import json
import subprocess
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.ndimage import map_coordinates
from scipy.signal import resample_poly


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def make_take(source_root, destination, take):
    source = source_root / take['source']
    if source.is_symlink() or digest(source) != take['sourceSha256']:
        raise ValueError(f'Unrecognized source {source}')
    rate, raw = wavfile.read(source)
    if rate != 44100 or raw.ndim != 1 or raw.dtype != np.int16:
        raise ValueError('Expected 16-bit mono PCM at 44100 Hz')
    # Retain one continuous take. No repeated segments or interpolated layers.
    samples = raw[take['start']:].astype(np.float64) / 32768
    y = resample_poly(samples, rate, take['adjustedRate'])
    if 'knots' in take:
        # Follow the observed gradual pitch drift and sustain fade. All
        # positions progress forward through the same single performance.
        times, cents, boost_db = np.transpose(take['knots'])
        time = np.arange(len(y)) / rate
        positions = np.cumsum(2 ** (np.interp(time, times, cents) / 1200)) - 1
        y = map_coordinates(y, [positions], order=3) * 10 ** (np.interp(time, times, boost_db) / 20)
    y[:88] *= np.sin(np.linspace(0, np.pi / 2, 88)) ** 2
    y[-4096:] *= np.cos(np.linspace(0, np.pi / 2, 4096)) ** 2
    y *= 10 ** (take['encodedGainDb'] / 20)
    if not np.max(np.abs(y)) < 1:
        raise ValueError(f'Invalid level for {source}')
    output = destination / take['file']
    subprocess.run([
        'ffmpeg', '-v', 'error', '-f', 'f32le', '-ar', '44100', '-ac', '1', '-i', 'pipe:0',
        '-map_metadata', '-1', '-codec:a', 'libmp3lame', '-b:a', '112k', '-bitexact', '-n', str(output),
    ], input=y.astype('<f4').tobytes(), check=True)
    if digest(output) != take['deliverySha256']:
        raise ValueError(f'Delivery mismatch for {output}')
    print('Verified', output)


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    receipt = json.loads(Path('sample-pipeline/wind-dynamics.json').read_text())
    args.destination.mkdir(exist_ok=False)
    for bank in receipt['banks']:
        for sample in bank['samples']:
            make_take(args.source, args.destination, sample)
