# Check a pitch warning and the two WebKit probes

The chromatic grid marks a note yellow when the nearest sample is seven to nine
semitones away. To reproduce the change in Chromium, add French Horn, leave
transpose at zero and expand the pitch grid in Events mode. Set steps 1, 5
and 9 to +7, +5 and 0. The first note is G4 (MIDI 67).

| Before, `3bd9a99` | After, `4fa10f5` |
| --- | --- |
| ![G is yellow. F and C are orange.](horn-before.png) | ![G has its own sample. All three notes are orange.](horn-after.png) |

The former nearest samples were MIDI 60 and 74. The new MIDI 67 sample
removes the need to shift either one for G4. F and C keep their colors.
These screenshots check the warning. See [instrument coverage](../INSTRUMENT-COVERAGE.md)
for the separate measurements of pitch and level.

## Developer tools

These two local test pages are separate from the sequencer. The captures
show their starting states in Chromium. They provide no evidence of
playback on physical Apple devices.

- Use the [background playback form](device.png) to record the device and
  the transition under test. Follow the [Safari procedure](../SAFARI-BACKGROUND-PLAYBACK.md)
  to collect a trace.
- The [offline source check](offline.png) compares renders with and without
  references to scheduled sources. The [reproduction steps](../webkit-offline/README.md)
  explain how to inspect one silent block in a saved channel.
