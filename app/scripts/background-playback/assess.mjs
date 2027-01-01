// The same grid and signal checks run on the device page and in the GTK audit.
// A pass is evidence at the graph taps, before the device output route.
export function assessPlayback({ events, calls, metrics, beats, blocks, rate, trigger, clockStart }) {
  const begin = events[0];
  const end = events.at(-1);
  const background = trigger !== 'Foreground';
  const visibility = events.filter(e => e.event === 'visibility');
  const [hide, show] = visibility;
  const hidden = beats.filter(b => b.when >= hide?.audio && b.when + .17 <= show?.audio);
  const faults = [];
  const timingErrors = [];
  const missed = beats.filter(({ peaks: [kick, snare, master, reference] }) =>
    !(kick > .02 && snare > .008 && master > .02 && reference === .5)).map(b => b.index);
  if (begin?.event !== 'start' || end?.event !== 'stop' || begin.visibility !== 'visible' || end.visibility !== 'visible') {
    faults.push('Missing visible start or stop');
  }
  if (background) {
    if (visibility.length !== 2 || hide.visibility !== 'hidden' || show.visibility !== 'visible'
        || !(show.ms - hide.ms > 10000 && show.audio - hide.audio > 10 && hidden.length >= 20)) {
      faults.push('Need one complete hidden interval over 10 seconds');
    }
  } else if (visibility.length) faults.push('Visibility changed during the foreground control');
  if (events.some(e => e.state !== 'running')) faults.push('Audio context changed state');
  if (beats.length !== 32 || calls.length !== 64 || metrics.rendererUnavailableCount !== 0 || metrics.droppedNoteCount !== 0) {
    faults.push('Incomplete note delivery');
  }
  if (missed.length) faults.push('Missing graph signal at beats ' + missed.map(index => index + 1).join(', '));
  // Count samples independently. Align exactly once, so a bad timestamp
  // cannot conceal a repeated buffer or move our reference on later blocks.
  const clock = { frames: 0, badBlocks: 0, wrongTimestamps: 0 };
  for (const [timestamp, length, , , , , first, invalid] of blocks) {
    if (!clock.frames && !first) continue;
    if (first !== clock.frames + 1 || invalid !== 0) clock.badBlocks++;
    if (timestamp !== clockStart + clock.frames) clock.wrongTimestamps++;
    clock.frames += length;
  }
  if (!clock.frames || clock.badBlocks || !(clockStart / rate <= begin?.audio
      && (clockStart + clock.frames) / rate >= end?.audio - .05)) {
    faults.push('Discontinuous reference audio');
  }
  if (clock.wrongTimestamps || !blocks.length || !(blocks[0][0] / rate <= begin?.audio && blocks.at(-1)[0] / rate >= end?.audio - .05)
      || blocks.some(([frame], i) => i && frame !== blocks[i - 1][0] + blocks[i - 1][1])) {
    faults.push('Incomplete audio clock capture');
  }
  for (const name of ['kick', 'acoustic-snare']) {
    const notes = calls.filter(call => call.instrument === name);
    for (const [i, beat] of beats.entries()) {
      // Match the nearest grid position in this 120 BPM fixture. A missing
      // hit must not shift every subsequent observation by one beat.
      const hits = notes.filter(n => Math.abs(n.when - beat.when) < .25);
      if (hits.length !== 1) {
        timingErrors.push({ instrument: name, beat: i + 1, hits: hits.length });
        continue;
      }
      const offset = hits[0].when - beat.when;
      const lead = beat.when - hits[0].received;
      if (beat.index !== i || !(Math.abs(offset) < .06) || (hidden.includes(beat) && !(lead > 0))) {
        timingErrors.push({ instrument: name, beat: i + 1, offsetMs: offset * 1000, leadMs: lead * 1000 });
      }
    }
    if (notes.length !== 32 || notes.some((n, i) => i && n.when <= notes[i - 1].when)
        || timingErrors.some(error => error.instrument === name)) {
      faults.push('Missing, late or off-grid ' + name);
    }
  }
  return { hiddenBeats: hidden.length, missed, timingErrors, clock, faults };
}
