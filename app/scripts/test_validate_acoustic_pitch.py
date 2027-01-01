"""Developer-only pitch regressions. Run with python3 scripts/test_validate_acoustic_pitch.py."""
import contextlib
import io
import json
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

validator = runpy.run_path(str(Path(__file__).with_name('validate-acoustic-pitch.py')))
RATE = 44100
TIME = np.arange(RATE) / RATE


def sine(hz):
    return np.sin(2 * np.pi * hz * TIME)


class PitchTest(unittest.TestCase):
    def test_upper_bar_and_negative_controls(self):
        strike = validator['marimba_strike_midi']
        self.assertAlmostEqual(strike(sine(2489)[:RATE // 4], RATE), 99, delta=0.02)
        self.assertIsNone(strike(np.zeros(RATE), RATE))
        self.assertIsNone(strike(sine(1500)[:RATE // 20], RATE))
        self.assertIsNone(strike(sine(1326) + 0.3 * sine(131), RATE))
        self.assertIsNone(strike(np.sin(2 * np.pi * TIME * (1000 + 1500 * TIME)), RATE))

    def test_partial_series_requires_both_supporting_peaks(self):
        series = validator['partial_series_midi']
        self.assertIsNone(series(sine(880), RATE, 'piano'))
        self.assertIsNone(series(sine(17) + sine(265), RATE, 'finger-bass'))
        self.assertAlmostEqual(series(sine(17) + sine(220) + .3 * sine(440),
                                      RATE, 'finger-bass'), 57, delta=0.03)
        self.assertAlmostEqual(series(sine(17) + sine(110) + .5 * sine(165),
                                      RATE, 'finger-bass'), 33, delta=0.03)
        self.assertIsNone(series(sine(880) + 0.1 * sine(440), RATE, 'piano'))
        self.assertIsNone(series(sine(11 * 147) + 0.1 * sine(147), RATE, 'vibraphone'))
        self.assertAlmostEqual(series(sine(880) + 0.1 * sine(440) + 0.1 * sine(1320),
                                      RATE, 'piano'), 69, delta=0.02)

    def test_fft_matches_linear_autocorrelation(self):
        for n in (101, 1024, 3000):
            x = np.random.default_rng(7).normal(size=n)
            expected = np.correlate(x, x, 'full')[n - 1:]
            np.testing.assert_allclose(validator['autocorrelation'](x), expected, atol=1e-9)

    def test_confirmed_recordings(self):
        for instrument, file, note in [
            ('acoustic-guitar', 'F5.wav', 77), ('flute', '96-1.m4a', 96),
            ('harp', '31-1.m4a', 31), ('harp', '101-1.m4a', 101),
            ('finger-bass', 'source-0014.m4a', 21),
            ('finger-bass', 'modeled-63-source-0127.mp3', 63),
            ('piano', 'F3-ff.mp3', 53), ('piano', 'A1-ff.mp3', 33),
            ('vibraphone', 'F3-mf.mp3', 53), ('vibraphone', 'modeled-50-F3-mf.mp3', 50),
            ('marimba', 'F2-pp.mp3', 41), ('marimba', 'F6-pp.mp3', 89),
            ('marimba', 'C7-pp.mp3', 96), ('marimba', 'C7-ff.mp3', 96),
            ('marimba', 'modeled-99-C7-ff.mp3', 99),
        ]:
            with self.subTest(file=file):
                path = Path(validator['INSTRUMENTS_DIR'], instrument, file)
                measured = validator['detect_midi'](path, instrument)
                self.assertAlmostEqual(measured, note, delta=0.25)

    def test_wrong_octave_short_bar_and_silence_fail(self):
        validate = validator['validate']
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root, 'marimba')
            directory.mkdir()
            (directory / 'manifest.json').write_text(json.dumps({
                'samples': [{'file': 'bar', 'note': 87}, {'file': 'silent', 'note': 99}],
            }))
            def decode(path):
                tone = sine(2489) if path.endswith('bar') else np.zeros(RATE)
                return tone[:RATE // 4], RATE
            with patch.dict(validate.__globals__, INSTRUMENTS_DIR=root, decode=decode):
                with contextlib.redirect_stdout(io.StringIO()) as out:
                    self.assertEqual(validate(['marimba']), 2)
                self.assertIn('mapped=87 detected=99', out.getvalue())


if __name__ == '__main__':
    unittest.main()
