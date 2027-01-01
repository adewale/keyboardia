# Background playback and Safari issue 115

[Issue 115](https://github.com/adewale/keyboardia/issues/115) stays open. Linux
WebKitGTK reproduces timer throttling. A real iPhone and a Mac still need to
show what happens during the Safari lifecycle transitions in the issue.

## What the automated test establishes

At 120 BPM a kick and a sampled snare play together every 500 ms. The test
runs for 32 beats. On a private display, GTK hides the actual WebKit view
after 1.8 seconds and presents it again after 13.4 seconds. The page must
observe both visibility changes, at least 10 seconds on both clocks and
at least 20 complete hidden beat windows. A permanently visible or
suspended page fails this continuous-playback test.

The test checks all 64 renderer calls, scheduled times within 60 ms of the
grid (including the 40 ms initial lead), positive dispatch lead on every
complete hidden beat, uninterrupted capture frames and zero dropped or
unavailable notes. The first 170 ms of each beat must have peaks above 0.02
on the kick and mix, above 0.008 on the snare, and a separate 0.5 clock
pulse. The pre-scheduled pulse bypasses the sequencer and never reaches the
speakers. These levels apply to this fixture only. An isolated peak could
be the preceding note's decay, so the test also checks the dispatches.

In one controlled pair on Debian 13, Playwright 1.57.0 WebKit build 2227
at 44.1 kHz observed 23 hidden beats in each run. The timer lost both notes
on 22 beats, while all 32 reference pulses survived. The worklet sent all
46 hidden notes 138–145 ms early and rendered all 64 notes. This pair is a
reproduction, not an estimate of failure frequency. A frozen main thread
can still block voice dispatch even when the audio clock is running.

Run from `app/` on Linux with Python 3 and the locked Playwright browsers.

```sh
npx playwright install --with-deps chromium webkit
npm run audit:scheduler-recovery
xvfb-run -a npm run audit:background-playback
```

The last command saves the observation to `test-results/background-playback.json`
before checking it. To reproduce the earlier timer behavior, prefix the
command with `VITE_FEATURE_WORKLET_SCHEDULER=false`. This control intentionally
cannot pass the worklet requirement. Inspect dropped notes and output peaks
to determine whether the browser actually throttled the timer.

## Evidence still needed on Apple hardware

Open `/scripts/background-playback/device.html` on the local Vite server
from a secure context. On the same Mac, `USE_MOCK_API=1 npm run dev`
and localhost work. A phone needs a trusted HTTPS origin. This diagnostic
page is outside the production bundle. It runs locally and saves a JSON
file on request. It never sends traces to the issue tracker.

Record the hardware model, OS and Safari version. Capture a foreground
control and separate trials for tab switching, minimizing a Mac window,
switching apps and locking the phone. Save a separate trace from each run.
If the page stalls, a partial trace remains downloadable after it returns.

The trace includes both clocks, context and page events, transport position,
lookahead, lateness and drop counters, renderer calls and four block peaks
in kick, snare, mix, reference order. Compare the wall-clock interval with
audio time. A running clock with missing dispatches suggests a scheduling
gap. A stopped clock suggests suspension. A healthy mix tap cannot prove
that audio reached an external output. Retain device output evidence
separately from Silent Mode, output latency and interruption recovery.

The tested target is continuous playback over the measured interval.
A platform that suspends audio needs a product decision and a separate
test for a clean pause and a defined resume position. Intermittently
dropping beats satisfies neither contract.

The [offline WebKit reproduction](webkit-offline/README.md) demonstrates
a separate source cursor stall in a fully pre-scheduled, visible context.
It needs no timer, hidden window, sampler, audio decoder or Keyboardia code.
