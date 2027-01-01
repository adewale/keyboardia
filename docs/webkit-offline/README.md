# OfflineAudioContext sometimes inserts silence and delays one AudioBufferSourceNode

Draft for WebKit Bugzilla, Web Audio. Unsubmitted.

## Reproduce

1. Save [repro.html](repro.html), open it as a local file and keep it visible.
2. Select **Run both conditions**. The test needs no server, media files, audio output or permissions.
3. Download the JSON report and, when a gap occurs, the first interrupted channel. For a control with the opposite order, start a fresh browser and check **Release references first**.

Each condition renders 320 fresh offline contexts. In each context, 32 mono sources feed separate inputs of a channel merger through unity gains. Each source starts at zero and stops at 650 ms at a playback rate of one. The graph stays untouched during rendering. One condition keeps references to the sources until rendering completes. The other lets them go out of scope. Neither condition forces collection.

## Expected

Every channel contains 31,200 positive samples at 48 kHz. Output frame `i` should equal `(i + 1) / 65536` exactly. Each value is a binary fraction that encodes its own source frame. The test reads each rendered channel with `copyFromChannel`.

## Observed

Tested headless on Debian 13 x86-64 using Playwright 1.57.0, WebKit 26.0 (build 2227) and Chromium 143.0.7499.4. The Safari user agent in the [first report](report.json) is emulated. Each trial used a fresh browser process. Among the 10,240 channels in each condition, the default run had one interrupted WebKit source with references held and zero with references released. Chromium had zero in both conditions. With the order reversed, both engines rendered every channel exactly.

The affected source was channel 30 of batch 120, counting from zero. The other 31 channels in that render were exact.

In the [captured channel](interrupted.f32), frame 1,535 is correct. Frames 1,536 through 1,663 are zero. Output frame 1,664 contains source frame 1,536. Every later frame remains 128 samples behind until the render ends. This loses the final 2.67 ms of the source.

Run `python3 verify.py` beside the capture to check every frame independently. For a new capture, supply its path as an argument. The raw bytes are mono, little-endian Float32 markers intended only for analysis.

## Scope

A separate comparison of 19 graph and sample-rate combinations found 41 interrupted channels in 35 of 7,312 WebKit contexts and zero in Chromium, out of 199,760 channels per engine. A single source connected through unity gain without a merger also showed a 128-frame gap. Interruption counts vary across runs. Channels share their context and do not provide independent estimates of frequency.

One possible explanation is the [early return in AudioBufferSourceNode::process](https://github.com/WebKit/WebKit/blob/486de399887bc8fa8a69e2f194ebc9476589a08a/Source/WebCore/Modules/webaudio/AudioBufferSourceNode.cpp#L100-L149). A failed tryLock can zero a block before the read cursor advances. The [GC visitor](https://github.com/WebKit/WebKit/blob/486de399887bc8fa8a69e2f194ebc9476589a08a/Source/WebCore/bindings/js/JSAudioBufferSourceNodeCustom.cpp#L37-L47) can take the same lock. Can this path be instrumented during offline rendering? These captures cannot identify a lock owner.

The test runs in foreground Linux browsers. It leaves Safari on Apple hardware and live background playback untested.

## Keyboardia mitigation and WebKit change

Keyboardia drops offline source references once the graph is completely
scheduled. Live voices retain their normal release, choke and cleanup paths.
WebKit transition measurements also render the same take on two isolated
stereo pairs and compare every sample before measuring the note. A mismatch
fails the measurement. Equal corruption of both copies could escape this
comparison, so a separate marker test checks exact positions against a
known ramp at 44.1 and 48 kHz. From `app/` run
`node scripts/audit-webkit-offline.mjs`. The test injects a one-channel
128-frame slip in a second pass and requires the detector to reject it.

A controlled stress run on Linux WebKit found 33 interrupted source channels
out of 122,880 with the old references and zero out of 122,880 with handoff.
This measures one workload. See [the WebKit patches](upstream/README.md)
for the proposed browser change, controls and remaining validation.
