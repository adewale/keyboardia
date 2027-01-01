"""Rebuild the spectral extensions from the shipped donors into a new directory.

From app/ run python3 scripts/sample-modeled-roots.py NEW_DIRECTORY.
The receipt pins the versions of NumPy, SciPy and FFmpeg used for byte replay.
No downloads or synthesis are required for normal playback.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

import numpy as np
from scipy.ndimage import uniform_filter1d
from scipy.signal import find_peaks

RATE = 44100
RECEIPT = Path("sample-pipeline/remediation-receipts/modeled-roots.json")


def verify(path, expected):
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(f"Unexpected recording: {path}")


def local_power(x):
    # Two 30 ms box filters give a triangular window. Link the channels.
    power = uniform_filter1d((x * x).mean(axis=1), 1323)
    return np.maximum(1e-16, uniform_filter1d(power, 1323))


def onset(x):
    return np.argmax(np.max(abs(x), axis=1) > np.max(abs(x)) * .00316)


def translate(x, row):
    """Translate resolved modes while preserving the time axis of the strike."""
    note = row["sourceNote"]
    ratio = 2 ** ((row["note"] - note + row["tuningCents"] / 100) / 12)
    root = 440 * 2 ** ((note - 69) / 12)
    start = onset(x)
    # Bound frequency rounding to half a bin, at most 1/10000 of the root.
    n = 2 ** int(np.ceil(np.log2(max(len(x) + RATE, RATE * 5000 / root))))
    spectrum = np.fft.rfft(x, n, axis=0)
    amplitude = np.sqrt(np.sum(abs(spectrum) ** 2, axis=1))
    centers = find_peaks(
        amplitude, distance=round(max(24, min(root * .52, 80)) * n / RATE),
        height=amplitude.max() * .0004,
    )[0]
    centers = centers[centers * RATE / n < 12000]
    shifted = spectrum.copy()
    bins = np.arange(len(amplitude))
    for index, center in enumerate(centers):
        # Keep sidebands together to preserve beating. Limit each tapered
        # band to the midpoint to its neighbours and leave the residual alone.
        width = round(min(.39 * root, max(26, .02 * center * RATE / n)) * n / RATE)
        if index > 0:
            width = min(width, (center - centers[index - 1]) // 2)
        if index + 1 < len(centers):
            width = min(width, (centers[index + 1] - center) // 2)
        if center < width:
            continue
        band = slice(center - width, center + width + 1)
        # The guitar's fundamental drifts flat relative to its upper modes.
        trim = row["fundamentalTrimCents"] if abs(center * RATE / n - root) < 6 else 0
        offset = int(round(center * (ratio * 2 ** (trim / 1200) - 1)))
        dest = center + offset
        if not width < dest < len(amplitude) - width:
            continue
        taper = np.clip(2 * abs(bins[band] - center) / width - 1, 0, 1)
        ridge = spectrum[band] * (.5 + .5 * np.cos(np.pi * taper))[:, None]
        shifted[band] -= ridge
        # Rotate both channels equally relative to the detected onset.
        phase = np.exp(-2j * np.pi * offset * start / n)
        shifted[dest - width:dest + width + 1] += ridge * phase

    y = np.fft.irfft(shifted, n, axis=0)[:len(x)]
    original_power = local_power(x)
    y *= np.clip(np.sqrt(original_power / local_power(y)), 0, 2)[:, None]
    seconds = (np.arange(len(x)) - start) / RATE
    blend = .5 - .5 * np.cos(np.pi * np.clip((seconds - .005) / .011, 0, 1))
    result = x + (y - x) * blend[:, None]
    result *= np.clip(np.sqrt(original_power / local_power(result)), .5, 1.5)[:, None]
    result[-1000:] *= (.5 + .5 * np.cos(np.linspace(0, np.pi, 1000)))[:, None]
    result *= min(1, 10 ** (-4 / 20) / np.max(abs(result)))
    return result


def render_sample(source, path, row):
    channels = str(row["channels"])
    ffmpeg = ["ffmpeg", "-v", "error", "-nostdin", "-n"]
    pcm = subprocess.check_output([
        *ffmpeg, "-i", str(source), "-ar", str(RATE), "-ac", channels, "-f", "f32le", "-",
    ])
    x = np.frombuffer(pcm, "<f4").reshape(-1, int(channels)).astype(float)
    if source.suffix == ".m4a":
        x = x[max(0, onset(x) - 8):]
    result = translate(x, row)
    path.parent.mkdir(exist_ok=True)
    subprocess.run([
        *ffmpeg, "-f", "f32le", "-ar", str(RATE), "-ac", channels, "-i", "-",
        "-map_metadata", "-1", "-c:a", "libmp3lame", "-b:a", "112k" if channels == "1" else "144k",
        "-flags:a", "+bitexact", "-fflags", "+bitexact", str(path),
    ], input=result.astype("<f4").tobytes(), check=True)


def rebuild(output):
    receipt = json.loads(RECEIPT.read_text())
    if receipt["sampleRate"] != RATE or receipt["version"] != 1:
        raise ValueError("Unexpected recipe")
    output.mkdir()
    for row in receipt["samples"]:
        source = Path("public/instruments") / row["id"] / row["source"]
        verify(source, row["sourceSha256"])
        path = output / row["id"] / row["file"]
        render_sample(source, path, row)
        verify(path, row["deliverySha256"])
    print(f"Rebuilt and verified {len(receipt['samples'])} recordings")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("new_directory", type=Path)
    rebuild(parser.parse_args().new_directory)
