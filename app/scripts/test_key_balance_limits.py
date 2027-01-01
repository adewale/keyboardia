"""Positive and negative controls for the gain envelope bounds."""
from pathlib import Path
import runpy
import unittest

import numpy as np

limits = runpy.run_path(str(Path(__file__).with_name('key-balance-limits.py')))
witness = limits['witness']


def point(step, channel='bodyDb', t=1):
    return (('native', 44100, 64, 64, 0, 0, channel), step, t, t*t, t, t*t)


class KeyBalanceLimitsTest(unittest.TestCase):
    def test_small_correctable_step_is_never_declared_impossible(self):
        self.assertEqual(witness({60: [point(3.2)]})[2], 'unproven')

    def test_retains_the_sign_of_opposing_steps_for_the_same_envelope(self):
        result = witness({60: [point(-4, 'stereoRmsDb'), point(4, 'rmsDb')]})
        self.assertEqual(result[2], 'conflicting windows or dynamics')
        self.assertGreater(result[3], 3.99)

    def test_attack_and_tail_can_use_different_corrections(self):
        result = witness({60: [point(-3.4, 'attackDb', 0), point(3.4)]})
        self.assertEqual(result[2], 'unproven')

    def test_single_jump_and_multi_key_run(self):
        self.assertEqual(witness({60: [point(7)]})[2], 'attenuation limit')
        run = witness({60: [point(-5)], 61: [point(-5)]})
        self.assertEqual(run[:3], (60, 62, 'cumulative drop'))
        self.assertAlmostEqual(run[3], 3.5, places=3)
        self.assertEqual(witness({60: [point(-5)], 62: [point(-5)]})[2], 'unproven')
        self.assertEqual(witness({60: [point(-5)], 61: [point(-5, 'attackDb')]})[2], 'unproven')

    def test_tangent_and_chord_bracket_direct_waveform_power(self):
        positions = np.array([0., .1, .35, .75, .91, 1.])
        power = np.array([1., 7., 3., 2., 9., 8.])
        power /= power.sum()
        linear = limits['shape_lines'](power @ positions, power @ (positions**2), -2., 1.7)
        (m, b), (n, c) = linear
        for s in np.linspace(-2., 1.7):
            measured = 10 * np.log10(power @ ((1 - positions + 10**(s/20) * positions)**2))
            self.assertLessEqual(m*s+b, measured+1e-10)
            self.assertGreaterEqual(n*s+c, measured-1e-10)


if __name__ == '__main__':
    unittest.main()
