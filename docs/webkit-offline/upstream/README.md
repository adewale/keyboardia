# Keep an offline buffer source on the render clock

These are candidate patches for WebKit. Keyboardia runs on stock browsers.
Neither patch has been submitted or tested in a full WebKit build.

## Why a source can lose time

WebCore zeros the output bus and returns if the process lock is busy.
This happens before the source reads the next 128 frames. The destination
clock still advances. The result is a silent block and a late read of the
original samples, exactly the shape of the [captured gap](../README.md).
A redundant loop-point setter and the buffer source's JavaScript GC visitor
both take the same lock. The capture does not identify which thread held it.

Keep the existing nonblocking path for a device render. When an offline
render encounters contention, allow the thread to park, acquire the lock
and proceed through the existing adopted locker. The change does not
affect the fast path. Review lock ordering, thread restrictions, teardown
during rendering and GC interaction in WebKit before landing it.

## Check the proposed changes

Use the matching patch against a clean WebKit checkout. Paths below assume
this directory as the current directory. Both patches include the same
LayoutTest. The older version uses a bus reference in place of a pointer.

| WebKit source | Patch |
|---|---|
| [49bf0f6](https://github.com/WebKit/WebKit/tree/49bf0f61edf71738a13b38726b61c781c23cb08a) | [WebKit-offline-source.patch](WebKit-offline-source.patch) |
| [486de39](https://github.com/WebKit/WebKit/tree/486de399887bc8fa8a69e2f194ebc9476589a08a), Playwright 1.57.0 base | [WebKit-Playwright-2227.patch](WebKit-Playwright-2227.patch) |

```sh
checkout=/path/to/WebKit
patch="$PWD/WebKit-offline-source.patch"
git -C "$checkout" apply --check "$patch"
python3 check-path.py "$checkout" "$patch"
```

The Python harness extracts the actual changed branch before and after the
patch, substitutes a C++20 standard mutex, bus and frame counter, and forces
the middle of three blocks to encounter contention. On both revisions,
the original branch consumed 256 of 384 frames. The patched offline path
consumed 384 of 384. The live path still returned without waiting for the
lock holder. This isolates the decision under contention. It cannot test
WebCore's full locking discipline or memory management.

For integration testing, apply the patch in a separate WebKit checkout,
build the browser and run the bundled test with WebKit's test runner.

```sh
git -C "$checkout" apply "$patch"
cd "$checkout"
Tools/Scripts/build-webkit
Tools/Scripts/run-webkit-tests webaudio/offline-buffer-source-contention.html
```

The test sets a loop point repeatedly during rendering with looping disabled.
Both channels must preserve every ramp sample. Actual overlap is probabilistic.
On stock Linux WebKit build 2227, three of five runs with writes lost frames,
compared with zero of five with reads. Chromium also failed under forced
writes. This stress case is distinct from the untouched graph in the
[original reproducer](../repro.html). Run both conditions on a patched build.
