"""Bound the worst jump attainable with the per-key gain envelope at b760cfc.

This bound excludes later independent velocity-band envelopes.

From app/, run with BEFORE AFTER and the same bank IDs as check-layer-calibration.ts
--keys. Requires NumPy and SciPy. The CSV identifies a witness for each unresolved
root pair. A bound below the threshold is inconclusive, never evidence of a fix.
"""
import argparse
import csv
import json
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
from scipy.optimize import linprog

FIELDS = ('rmsDb', 'stereoRmsDb', 'attackDb', 'bodyDb')
# Relax the delivery constraints by one rounding unit. Include the production
# clamp at unity, which can correct a positive rounding remainder of 0.0001 dB.
CUT = 3.0001
THRESHOLD = 3.0
SHAPE = 2.36
HARD = 1.86
MARGIN = .001


def measurements(before, after, bank):
    """Match observations exactly as in adjacentNoteSteps, retaining signed levels."""
    pairs = defaultdict(lambda: defaultdict(list))
    remaining = set()
    suffix = '-full-velocity' if bank in ('acoustic-guitar', 'kalimba') else ''
    for engine in ('native', 'chromium', 'webkit'):
        for rate in (44100, 48000):
            path = Path(engine) / f'{bank}{suffix}-{rate}.json'
            a, b = (json.loads((root / path).read_bytes()) for root in (before, after))
            previous = {}
            for old, new in zip(a['rows'], b['rows'], strict=True):
                key = (old['split'], old['lowerVariant'], old['upperVariant'])
                prior = previous.get(key)
                now = {x['velocity']: (x, y) for x, y in zip(old['points'], new['points'], strict=True)}
                previous[key] = old, now
                if prior is None or prior[0]['midi'] + 1 != old['midi']:
                    continue
                left, first = prior
                if left.get('neighborReference') and old.get('neighborReference'):
                    continue
                pair = left['root'], old['root']
                for v in first.keys() & now.keys():
                    x, x_new = first[v]
                    y, y_new = now[v]
                    for j, field in enumerate(FIELDS):
                        if x[field] is None or y[field] is None:
                            continue
                        obs = (engine, rate, v, *key, field)
                        if abs(y_new[field] - x_new[field]) >= THRESHOLD:
                            if bank == 'acoustic-guitar' and v < 40:
                                raise ValueError('Changed guitar takes need a new untrimmed reference')
                            remaining.add(pair)
                        elif bank == 'acoustic-guitar' and v < 40:
                            continue
                        pairs[pair][left['midi']].append((
                            obs, y[field] - x[field], *x['moments'][2*j:2*j+2], *y['moments'][2*j:2*j+2],
                        ))
    return {pair: pairs[pair] for pair in sorted(remaining)}


def shape_lines(first, second, lo, hi):
    """Lower tangent and upper chord of the log power for a linear amplitude fade."""
    # The squared fade ((1-t) + t * 10^(shape/20))² expands into a sum of
    # exponentials of shape with nonnegative coefficients. The log of that
    # sum is convex. The two measured energy moments are E[t] and E[t²].
    def value(s):
        w = 10**(s / 20) - 1
        return 10 * np.log10(1 + 2*w*first + w*w*second)

    mid = (lo + hi) / 2
    w = 10**(mid / 20) - 1
    slope = (1+w) * (first + w*second) / (1 + 2*w*first + w*w*second)
    chord = (value(hi) - value(lo)) / (hi - lo)
    return (slope, value(mid) - mid*slope), (chord, value(lo) - lo*chord)


def lower_bound(rows):
    """Minimize a relaxation of the worst step between two played keys."""
    d, l1, l2, r1, r2 = np.array([r[1:] for r in rows]).T
    f = np.clip((np.array([r[0][2] for r in rows]) - 32) / 80, 0, 1)
    one = np.ones(len(d))

    def bound(left, right):
        # A point gains attack + f(velocity) * hard + log power of the fade.
        # The variables are attack, shape and hard on the left and right,
        # then the maximum absolute jump across all measurements.
        (p, b), (q, c) = shape_lines(l1, l2, *left)
        (u, e), (w, g) = shape_lines(r1, r2, *right)
        constraints = [np.c_[-one, -q, -f, one, u, f, -one],
                       np.c_[one, p, f, -one, -w, -f, -one]]
        limits = [-d+c-e, d+g-b]
        for i in (0, 3):
            for shape, velocity in [(1, 0), (0, 1), (1, 1)]:
                row = np.zeros(7)
                row[i:i+3] = [1, shape, velocity]
                constraints.append(np.stack([row, -row]))
                limits.append(np.array([.0001, CUT]))
        bounds = [(-CUT, .0001), left, (-HARD, HARD),
                  (-CUT, .0001), right, (-HARD, HARD), (0, None)]
        result = linprog([0]*6 + [1], np.vstack(constraints), np.concatenate(limits),
                         bounds=bounds, method='highs')
        if result.status == 2:
            return np.inf
        if not result.success:
            raise RuntimeError(result.message)
        return result.fun

    def partition(left, right, depth=0):
        # Refine only boxes in which a solution could still exist. Both
        # halves must exclude a solution to rule out a boundary.
        val = bound(left, right)
        if val > THRESHOLD + MARGIN or depth == 10:
            return val
        a, b = left if depth % 2 == 0 else right
        mid = (a+b)/2
        results = []
        for half in ((a, mid), (mid, b)):
            lower = partition(half, right, depth+1) if depth % 2 == 0 else partition(left, half, depth+1)
            if lower <= THRESHOLD + MARGIN:
                return val
            results.append(lower)
        return min(results)

    return partition((-SHAPE, SHAPE), (-SHAPE, SHAPE))


def witness(notes):
    # Over any contiguous run of n keys sharing an observation, the
    # endpoint difference can shrink by at most CUT. At least one of
    # the n-1 steps must reach the remaining difference divided by n-1.
    groups = defaultdict(dict)
    for midi, rows in notes.items():
        for obs, step, *_ in rows:
            groups[obs][midi] = step
    candidates = []
    for obs, changes in groups.items():
        for n in changes:
            total = 0
            for j in range(n, max(changes)+1):
                if j not in changes:
                    break
                total += changes[j]
                candidates.append(((abs(total)-CUT)/(j-n+1), n, j+1, obs))
    val, n, end, obs = max(candidates, key=lambda x: x[0])
    reason = 'attenuation limit' if n+1 == end else 'cumulative drop'
    if val <= THRESHOLD + MARGIN:
        val, n = max((lower_bound(rows), a) for a, rows in notes.items()
                     if max(abs(row[1]) for row in rows) >= THRESHOLD)
        end, obs, reason = n+1, ('',)*7, 'conflicting windows or dynamics'
    # Conservatively allow for a 0.0001 dB clamp on both sides.
    val -= .0002
    if val <= THRESHOLD + MARGIN:
        reason = 'unproven'
    return n, end, reason, val, *obs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('before', type=Path)
    parser.add_argument('after', type=Path)
    parser.add_argument('banks', nargs='+')
    args = parser.parse_args()
    # Check digests, matched coverage, energy moments and the actual
    # delivered result before attempting any alternative envelope.
    subprocess.run(['node', '--import', 'tsx', 'scripts/check-layer-calibration.ts', '--keys',
                    args.before, args.after, *args.banks], check=True, stdout=subprocess.DEVNULL)
    writer = csv.writer(sys.stdout, lineterminator='\n')
    writer.writerow(['instrument', 'left_root', 'right_root', 'first_midi', 'last_midi',
                     'constraint', 'lower_bound_db', 'engine', 'rate', 'velocity', 'split',
                     'variant_low', 'variant_high', 'window'])
    for bank in sorted(args.banks):
        for (l, r), notes in measurements(args.before, args.after, bank).items():
            writer.writerow([bank, l, r, *witness(notes)])


if __name__ == '__main__':
    main()
