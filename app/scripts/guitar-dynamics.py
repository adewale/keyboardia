"""Rebuild the soft steel-string guitar bank from the local CC0 WAV release.

From app/: python3 scripts/guitar-dynamics.py RELEASE.zip NEW_DIRECTORY
The receipt identifies the archive and the individual uncompressed takes.
"""
import argparse
import hashlib
from io import BytesIO
import json
from pathlib import Path
import runpy
import subprocess
import warnings
from zipfile import ZipFile

import numpy as np
from scipy.io import wavfile

RECIPE = Path('sample-pipeline/guitar-dynamics.json')


def check(data, expected, name):
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f'Unexpected bytes for {name}')


def prepare(raw, take):
    with warnings.catch_warnings():
        # The source's non-PCM metadata chunks are not part of the audio.
        warnings.simplefilter('ignore', wavfile.WavFileWarning)
        rate, samples = wavfile.read(BytesIO(raw))
    if rate != 48000 or samples.dtype != np.int32 or samples.ndim != 2:
        raise ValueError('Expected stereo 24-bit PCM at 48 kHz')
    mono = (samples.astype(float) / 2**31).mean(axis=1)
    start = take['start']
    voice = mono[start:start + take['frames']]
    if len(voice) != take['frames']:
        raise ValueError('Truncated source')
    # Smooth 2 ms onset and 200 ms release. Preserve the pick attack while
    # introducing the decay correction over the following 160 ms.
    voice[:96] *= np.sin(np.arange(96) / 96 * np.pi / 2)**2
    tail = rate // 5
    voice[-tail:] *= np.sin(np.arange(tail)[::-1] / tail * np.pi / 2)**2
    time = np.arange(len(voice)) / rate
    blend = np.sin(np.clip((time - .06) / .16, 0, 1) * np.pi / 2)**2
    voice *= 10**(blend * take['bodyShelfDb'] / 20)
    voice *= take['polarity'] * 10**(take['encodedGainDb'] / 20)
    return voice.astype('<f4').tobytes()


def rebuild(archive, output):
    recipe = json.loads(RECIPE.read_text())
    with archive.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != recipe['archiveSha256']:
            raise ValueError('Expected the exact Meta Steel Guitar CC0 release')
    output.mkdir()
    with ZipFile(archive) as wavs:
        check(wavs.read('LICENSE'), recipe['licenseSha256'], 'license')
        for take in recipe['samples']:
            raw = wavs.read(take['source'])
            check(raw, take['sourceSha256'], take['source'])
            target = output / take['file']
            subprocess.run([
                'ffmpeg', '-hide_banner', '-loglevel', 'error', '-f', 'f32le',
                '-ar', str(take['adjustedRate']), '-ac', '1', '-i', 'pipe:0',
                '-ar', '44100', '-af', 'apad=pad_dur=0.06',
                '-c:a', 'libmp3lame', '-b:a', '64k', '-n', str(target),
            ], check=True, input=prepare(raw, take))
            check(target.read_bytes(), take['deliverySha256'], target)
    # Use the existing modeled-root transform and the delivered E2 donor.
    modeled = recipe['modeled']
    donor = output / modeled['source']
    check(donor.read_bytes(), modeled['sourceSha256'], donor)
    target = output / modeled['file']
    builder = runpy.run_path('scripts/sample-modeled-roots.py')
    builder['render_sample'](donor, target, modeled)
    check(target.read_bytes(), modeled['deliverySha256'], target)
    print(f"Rebuilt {len(recipe['samples'])} soft takes and one modeled root")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    rebuild(args.archive, args.output)
