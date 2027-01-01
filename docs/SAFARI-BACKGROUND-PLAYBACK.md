# Background playback and Safari issue 115

[Issue 115](https://github.com/adewale/keyboardia/issues/115) stays open. Linux
WebKitGTK reproduces timer throttling. A real iPhone and a Mac still need to
show what happens during the Safari lifecycle transitions in the issue.

## Playback contract

Keep playing while the browser provides a running audio clock and can
dispatch voices. Request the playback audio session where the browser
supports it and its current type is automatic. Keep that request across
a processor failure and release it on Stop. Do not replace an explicit
recording route. Media Session controls and Silent Mode routing are separate.

The audio worklet drives normal playback. If it cannot start or fails,
a hidden page asks a silent constant source to signal the next scheduling
pass after 25 ms of audio time. This avoids relying on throttled DOM timers.
Only one wakeup is pending. Visibility changes, Stop and restart invalidate
old wakeups. A visible fallback uses the ordinary timer.

On a page freeze or entry into the back-forward cache, suspend the native
context. Resume from that audio time after restoration to a visible page.
Queued notes, their envelope positions and the next transport step all
stay on the same clock. Restoring one of two overlapping events must leave
the other suspension in force. An interrupted system clock can also resume
on visibility, state change or a user gesture. A browser that stops JavaScript
without a lifecycle signal while advancing audio time can still starve dispatch.

WebKit can report `running` after restoration while `currentTime` stays
fixed. In one WebKitGTK run the clock remained at 4.394 seconds for over
eight seconds after `pageshow`. Another `resume()` alone had no effect.
When the context reports `running` throughout eight 20 ms checks without
advancing, the engine suspends and resumes that same context once. It
checks for progress again and reports failure if the clock stays parked.
A new freeze or disposal cancels the old recovery. This cannot keep a
suspended page playing or override an operating system interruption.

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
pulse. A fifth tap checks a pre-scheduled ramp. Each sample encodes its
position in that source, independent of the worklet's frame timestamps.
Both references bypass the sequencer and never reach the speakers.
These levels apply to this fixture only. An isolated peak could
be the preceding note's decay, so the test also checks the dispatches.

On Debian 13, Playwright 1.57.0 WebKit build 2227 at 44.1 kHz observed
23 complete hidden beats. Blocking the scheduler module with HTTP 503
lost 46 of 64 notes before the wakeup fix. Throwing in the processor during
hidden playback lost 18. In the corresponding fixed runs, both delivered
64 of 64. Each comparison is a reproduction, not an estimate of failure rate.

Run from `app/` on Linux with Python 3 and the locked Playwright browsers.

```sh
npx playwright install --with-deps chromium webkit
npm run audit:scheduler-recovery
xvfb-run -a npm run audit:background-playback
xvfb-run -a npm run audit:background-playback -- module-error
xvfb-run -a npm run audit:background-playback -- processor-error
```

The first audit injects freeze and cache transitions in Chromium and WebKit,
observes actual context suspension and checks note intervals through
restoration, mute and tempo changes. The output counts parked clock retries
and failed clock checks even on successful runs. A pass with zero retries
does not exercise the stalled clock workaround. The three GTK runs hide a
native window.
Each writes its trace under `test-results/background-playback*.json` before
checking it. The startup trace records when diagnostics began, the start
of the reference grid and entry into and return from the scheduler.
The 60 ms check includes reference startup and the complete first dispatch.
Diagnostic sampling happens before that clock starts. The assessment lists
the beat, instrument, dispatch lead and grid offset for each timing error.
Tests assert which backend ran and that the injected failure
took effect. The regular test requires a functioning scheduler worklet.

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
lookahead, lateness and drop counters and renderer calls. Each block
contains the frame, length, four peaks (kick, snare, mix, reference),
the first ramp sample's one-based position and the count of incorrect
increments within the block. Recovered rows preserve the original worklet
timestamp in a ninth field. The ramp uses about 3 MiB at 44.1 kHz for
this diagnostic only.

Compare the wall-clock interval with audio time. A running clock with
missing dispatches suggests a scheduling
gap. A stopped clock suggests suspension. A healthy mix tap cannot prove
that audio reached an external output. Retain device output evidence
separately from Silent Mode, output latency and interruption recovery.

The [offline WebKit reproduction](webkit-offline/README.md) demonstrates
a separate source cursor stall in a fully pre-scheduled, visible context.
It needs no timer, hidden window, sampler, audio decoder or Keyboardia code.

## Why Chromium can repeat a frame number

In Chromium 143 the [destination advances the sample cursor](https://github.com/chromium/chromium/blob/143.0.7499.4/third_party/blink/renderer/modules/webaudio/realtime_audio_destination_handler.cc#L273-L276)
at every render quantum. [Publishing that frame to worklets](https://github.com/chromium/chromium/blob/143.0.7499.4/third_party/blink/renderer/modules/webaudio/base_audio_context.cc#L978-L994)
depends on taking the graph lock without waiting. The worklet's
[`currentTime` uses the same frame](https://github.com/chromium/chromium/blob/143.0.7499.4/third_party/blink/renderer/modules/webaudio/audio_worklet_global_scope.cc#L295-L298).
One foreground recording had two repeated timestamps while the fifth
tap delivered all 701,056 samples. The trace cannot identify a lock holder.

Before assigning peaks to beats, the probe recovers a repeated timestamp
only when the preceding and following raw timestamps locate one 128-frame
block and every ramp sample in all three blocks is exact. The checker
validates that evidence again, checks the entire counter against the
scheduled start and requires uninterrupted frame coverage. Missing
callbacks, repeated samples, unconfirmed timestamps and damaged reference
audio still fail. The separate `setupBlocks` list retains the raw silent
callbacks before the ramp. Their duration must lead exactly to the ramp
start. The page counts isolated setup repeats separately.

The development master recorder also tracks the callback immediately
before its first requested frame. A repeated timestamp there used to
lose the first 128 samples. A single repeat requires the next callback
to return to the expected frame, even at the end of a capture. The
recorder preserves raw drift and rejects discontinuities. Unlike the
diagnostic page, the recorder has no reference ramp and cannot establish
the content of a tap from its timestamps alone.
