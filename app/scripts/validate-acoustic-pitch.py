#!/usr/bin/env python3
"""
Acoustic pitch validator for sampled instruments.

Decodes every sample (via ffmpeg) and estimates its sounding pitch with
autocorrelation or measured spectral peaks, then compares against
the manifest's MIDI note mapping.

This tool found the June 2026 octave bugs: french-horn/alto-sax/marimba
mapped 12 semitones below their sounding pitch, clean-guitar 12 above,
rhodes-ep "C" files that actually contained E2/D3/D4/F4, and a
string-section whose files were a mix of correct cello and +12 viola.
Root cause in every case: sample-library file names follow per-library
octave conventions (written pitch, octave-below-sounding, etc.) and were
mapped at face value. Trust the audio, not the file name.

Usage:
    python3 scripts/validate-acoustic-pitch.py            # all instruments
    python3 scripts/validate-acoustic-pitch.py marimba    # one instrument

Requires: NumPy and ffmpeg on PATH (dev tool — not part of CI, which has no ffmpeg).

Exit code 1 if any checked sample's detected pitch disagrees with its
manifest note or cannot be measured.

Steel pan, kalimba, slap articulations, drawbar organ with 16' sub-octave,
and unpitched drums are skipped entirely. When this tool flags a file,
confirm with a spectral peak listing before concluding the mapping is
wrong: a clean harmonic series f0, 2f0, 3f0... in the spectrum is the
ground truth.
"""

import json
import os
import subprocess
import sys

import numpy as np

INSTRUMENTS_DIR = os.path.join(os.path.dirname(__file__), '..', 'public', 'instruments')

# Instruments whose timbre defeats autocorrelation pitch estimation.
SKIP_INSTRUMENTS = {
    # unpitched / one-shot percussion
    '808-kick', '808-snare', '808-hihat-closed', '808-hihat-open', '808-clap',
    'acoustic-kick', 'acoustic-snare', 'acoustic-hihat-closed', 'acoustic-hihat-open',
    'acoustic-ride', 'acoustic-crash', 'brushes-snare', 'vinyl-crackle',
    # strongly inharmonic partials (strike tone != lowest partial)
    'steel-drums', 'kalimba',
    # percussive articulations too short/noisy for stable f0
    'slap-bass',
    # drawbar registration includes a 16' rank one octave below the played
    # key, so the detected fundamental is legitimately -12 from the mapping
    'hammond-organ',
}


def decode(path, sr=44100):
    raw = subprocess.run(
        ['ffmpeg', '-v', 'quiet', '-i', path, '-f', 'f32le', '-ac', '1', '-ar', str(sr), '-'],
        capture_output=True, check=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.float32), sr


def marimba_strike_midi(x, sr):
    """Measure the bar during its attack, before low rumble dominates the tail.

    Top bars can ring above the 2 kHz autocorrelation ceiling and decay
    within half a second. Require three consistent attack spectra without
    reference to a file name, mapped pitch or sibling velocity.
    """
    length = sr // 10
    window = np.hanning(length)
    fft_size = 65536
    pitches = []
    competing = 0
    for start in (0, sr // 25, 2 * sr // 25):
        strike = x[start:start + length]
        if len(strike) < length or not np.all(np.isfinite(strike)):
            return None
        spectrum = np.abs(np.fft.rfft(strike * window, fft_size))
        peak = int(np.argmax(spectrum))
        hz = peak * sr / fft_size
        if hz < 50 or spectrum[peak] < 1e-4 * window.sum():
            return None
        # A forte low bar can have stronger 4x or ~10x modes than its
        # fundamental. Defer to autocorrelation if a lower mode persists.
        width = int(15 * fft_size / sr)
        for ratio in (4, 10.1):
            lower = round(peak / ratio)
            if lower > width and max(spectrum[lower-width:lower+width]) > spectrum[peak] / 10:
                competing += 1
                break
        pitches.append(69 + 12 * np.log2(hz / 440))
    if competing >= 2 or np.ptp(pitches) > 0.15:
        return None
    return float(np.median(pitches))


def partial_series_midi(x, sr, instrument):
    """Measure coherent partials in the first second, with no mapped-note prior.

    Try each strong spectral line as a mode of an unknown root. Score a
    candidate by its supporting lines within 30 cents. Only the strongest
    peak per mode counts, so a split or broad peak cannot outvote a series.
    """
    if len(x) < sr // 3:
        return None
    section = x[:sr]
    fft_size = 131072
    spectrum = np.abs(np.fft.rfft(section * np.hanning(len(section)), fft_size))
    peaks = np.flatnonzero((spectrum[1:-1] > spectrum[2:]) & (spectrum[1:-1] > spectrum[:-2])) + 1
    peaks = peaks[peaks * sr / fft_size >= 20]
    peaks = peaks[np.argsort(-spectrum[peaks])[:28]]
    if not len(peaks) or not (spectrum[peaks[0]] > 1e-4):
        return None
    amplitudes = spectrum[peaks] / spectrum[peaks[0]]
    amplitudes[amplitudes < 0.005] = 0  # Ignore lines below -46 dB relative to the strongest.
    hz = peaks * sr / fft_size
    modes = np.array([1, 4, 11]) if instrument == 'vibraphone' else np.arange(1, 13)
    roots = (hz[:12, None] / modes).flatten()
    roots = roots[roots >= 20]
    expected = roots[:, None, None] * modes[None, :, None]
    near = np.abs(hz / expected - 1) < 2 ** (30 / 1200) - 1
    support = near * amplitudes
    weight = support.max(axis=2)
    if instrument == 'finger-bass':
        # Subsonic rumble and unrelated resonances can dominate. Require a
        # pair of adjacent low harmonics, either 1+2 or 2+3.
        score = weight[:, 1] * (weight[:, 0] + weight[:, 2])
    elif instrument == 'vibraphone':
        # A loud ~11x bar mode needs confirmation at the root and 4x.
        score = weight.prod(axis=1) * (weight[:, 2] == 1)
    else:
        # Favor low-order modes but allow quiet fundamentals in plucked
        # or struck strings. A single isolated line is insufficient.
        score = np.sum(weight ** 0.75 / modes ** 0.25, axis=1)
        minimum = 3 if instrument in ('piano', 'acoustic-guitar') else 2
        score[np.sum(weight > 0.01, axis=1) < minimum] = 0
    best = np.argmax(score)
    if score[best] <= 0 or weight[best].max() < 0.1:
        return None
    lines = hz[support[best].argmax(axis=1)]
    fundamental = np.average(lines / modes, weights=weight[best])
    return float(69 + 12 * np.log2(fundamental / 440))


def autocorrelation(signal):
    """Use a zero-padded FFT for the non-negative lags of linear autocorrelation."""
    fft_size = 1 << (2 * len(signal) - 1).bit_length()
    spectrum = np.fft.rfft(signal.astype(np.float64), fft_size)
    return np.fft.irfft(abs(spectrum) ** 2, fft_size)[:len(signal)]


def detect_midi(path, instrument=None):
    """Estimate float MIDI from the strike or sustained portion."""
    x, sr = decode(path)
    if not len(x) or not np.all(np.isfinite(x)) or np.max(np.abs(x)) < 1e-5:
        return None
    if instrument in ('piano', 'acoustic-guitar', 'vibraphone', 'flute', 'harp', 'finger-bass'):
        measured = partial_series_midi(x, sr, instrument)
        if measured is not None:
            return measured
    if instrument == 'marimba':
        measured = marimba_strike_midi(x, sr)
        if measured is not None:
            return measured
    if len(x) < sr // 2:
        return None
    mid = x[len(x) // 4: len(x) // 4 + sr] if len(x) >= sr * 2 else x[len(x) // 3: 2 * len(x) // 3]
    mid = mid - mid.mean()
    corr = autocorrelation(mid)
    corr = corr / (corr[0] + 1e-12)
    lo, hi = sr // 2000, sr // 20  # 20Hz .. 2kHz
    peak = lo + int(np.argmax(corr[lo:hi]))
    # If the half lag (octave up) is nearly as strong, the true period is
    # probably the shorter one (autocorr's classic subharmonic error).
    half = peak // 2
    if half >= lo and corr[half] > 0.9 * corr[peak]:
        peak = half
    f0 = sr / peak
    return 69 + 12 * float(np.log2(f0 / 440))


def validate(instruments):
    failures = 0
    checked = 0
    for inst in instruments:
        manifest_path = os.path.join(INSTRUMENTS_DIR, inst, 'manifest.json')
        if not os.path.exists(manifest_path):
            continue
        if inst in SKIP_INSTRUMENTS:
            print(f'-- {inst}: skipped (inharmonic/unpitched)')
            continue
        with open(manifest_path, encoding='utf-8') as file:
            manifest = json.load(file)
        bad = []
        for sample in manifest['samples']:
            fname = sample.get('file')
            if not fname:
                continue
            midi = detect_midi(os.path.join(INSTRUMENTS_DIR, inst, fname), inst)
            checked += 1
            if midi is None:
                bad.append((fname, sample['note'], None, None))
                continue
            diff = round(midi) - sample['note']
            if diff != 0:
                bad.append((fname, sample['note'], round(midi), diff))
        if bad:
            print(f'XX {inst}: PITCH MISMATCH')
            for fname, mapped, detected, diff in bad:
                if detected is None:
                    print(f'     {fname}: mapped={mapped} unmeasured')
                    continue
                print(f'     {fname}: mapped={mapped} detected={detected} ({diff:+d} semitones)')
            failures += len(bad)
        else:
            print(f'OK {inst}')
    print(f'\n{checked} samples checked, {failures} mismatches')
    return failures


def main():
    if len(sys.argv) > 1:
        instruments = sys.argv[1:]
    else:
        instruments = sorted(
            d for d in os.listdir(INSTRUMENTS_DIR)
            if os.path.isdir(os.path.join(INSTRUMENTS_DIR, d))
        )
    sys.exit(1 if validate(instruments) else 0)


if __name__ == '__main__':
    main()
