"""Rebuild the additional alto saxophone roots from a pinned WereSax checkout.

From app/ run python3 scripts/prepare-sax-roots.py WERESAX_ROOT NEW_DIRECTORY.
The checkout revision, toolchain, layer alignment and hashes are in the receipt.
Only the requested output directory is written. No network access is needed.
"""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path

import numpy as np

RECEIPT = Path("sample-pipeline/remediation-receipts/sax-roots.json")
RATE = 44100
WINDOW = round(.650 * RATE)
FFMPEG = ["ffmpeg", "-hide_banner", "-v", "error", "-nostdin", "-n"]
PCM = ["-f", "f32le", "-ac", "1", "-ar", str(RATE)]
LAYERS = {"soft": ("piano", 0, 80), "loud": ("forte", 81, 127)}


def verify(path, expected):
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(f"Unexpected contents: {path}")


def decode(path, filters="anull"):
    pcm = subprocess.check_output([*FFMPEG, "-i", str(path), "-af", filters, *PCM, "-"])
    return np.frombuffer(pcm, "<f4").astype(float)


def rms_db(x):
    return 10 * np.log10(np.mean(x * x))


def check_mapping(source, row):
    # In WereSax, db2 means MIDI 49. Verify the region in the pinned
    # condenser map instead of parsing octave numbers from filenames.
    dynamic = LAYERS[row["layer"]][0]
    mapping = source / "Programs" / f"alto_map_{dynamic}_condenser.sfz"
    regions = mapping.read_text().replace("\\", "/").split("<region>")[1:]
    for region in regions:
        fields = region.split()
        if f"sample=../{row['source']}" in fields and f"pitch_keycenter={row['note']}" in fields:
            return
    raise ValueError(f"Source does not match {mapping.name} at MIDI {row['note']}")


def render(source, output, row):
    # Remove microphone DC and align the two attacks for the
    # velocity blend. Offsets are measured in frames of the original PCM.
    if not 0 <= row["trimFrames"] <= .003 * RATE:
        raise ValueError("Layer adjustment exceeds 3 ms")
    x = decode(source, "highpass=f=15:p=2")[row["trimFrames"]:]
    # Preserve the complete sustain, taper a hard cut and leave one AAC
    # frame of silence so the last transient cannot straddle the file end.
    x[:88] *= np.sin(np.linspace(0, np.pi / 2, 88)) ** 2
    x[-4410:] *= np.cos(np.linspace(0, np.pi / 2, 4410)) ** 2
    x *= 10 ** ((row["targetRmsDbfs"] - rms_db(x[:WINDOW])) / 20)
    subprocess.run([
        *FFMPEG, *PCM, "-i", "-", "-map_metadata", "-1", "-c:a", "aac",
        "-b:a", "96k", "-flags:a", "+bitexact", "-fflags", "+bitexact",
        "-movflags", "+faststart", str(output),
    ], input=np.pad(x, (0, 1024)).astype("<f4").tobytes(), check=True)


def check_pair(note, layers):
    # Measure the AAC decodes, since encoder priming can change alignment.
    for seconds in (.125, .300, .650):
        end = round(seconds * RATE)
        r = np.corrcoef(layers["soft"][:end], layers["loud"][:end])[0, 1]
        if not r > 0:
            raise ValueError(f"MIDI {note} layers cancel over the first {seconds} s")


def rebuild(source, output):
    receipt = json.loads(RECEIPT.read_text())
    if receipt["version"] != 1 or receipt["sampleRate"] != RATE:
        raise ValueError("Unexpected recipe")
    replacement = receipt["replacement"]
    rows = receipt["samples"] + [replacement]
    for item in receipt["provenance"] + rows:
        verify(source / item["source"], item["sourceSha256"])
    output = output.resolve()
    output.mkdir()
    samples = []
    # The top pair retains the original loud delivery, including its
    # production DC block. Bind the exact partner used for alignment.
    partner = Path("public/instruments/alto-sax") / replacement["pairedFile"]
    verify(partner, replacement["pairedSha256"])
    pairs = {replacement["note"]: {"loud": decode(partner, "highpass=f=15:p=1")[:WINDOW]}}
    for row in rows:
        check_mapping(source, row)
        path = output / row["file"]
        if path.parent != output or path.suffix != ".m4a":
            raise ValueError(f"Invalid output path: {path}")
        render(source / row["source"], path, row)
        verify(path, row["deliverySha256"])
        attack = decode(path)[:WINDOW]
        if not abs(rms_db(attack) - row["targetRmsDbfs"]) < .25:
            raise ValueError(f"Decoded level differs from the target by at least 0.25 dB: {path}")
        pairs.setdefault(row["note"], {})[row["layer"]] = attack
        _, low, high = LAYERS[row["layer"]]
        samples.append({
            "note": row["note"], "file": row["file"], "velocityMin": low, "velocityMax": high,
        })
    for note, layers in pairs.items():
        check_pair(note, layers)
    (output / "manifest.json").write_text(json.dumps({"samples": samples}, indent=2) + "\n")
    print(f"Rebuilt and verified {len(samples)} recordings")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("weresax_root", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    rebuild(args.weresax_root, args.new_directory)
