// The same grid and signal checks run on the device page and in the GTK audit.
// A pass is evidence at the graph taps, before the device output route.
export function assessPlayback({ events, calls, metrics, beats, blocks, rate, trigger }) {
  const begin = events[0];
  const end = events.at(-1);
  const background = trigger !== 'Foreground';
  const visibility = events.filter(e => e.event === 'visibility');
  const [hide, show] = visibility;
  const hidden = beats.filter(b => b.when >= hide?.audio && b.when + .17 <= show?.audio);
  const faults = [];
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
  if (!blocks.length || !(blocks[0][0] / rate <= begin?.audio && blocks.at(-1)[0] / rate >= end?.audio - .05)
      || blocks.some(([frame], i) => i && frame !== blocks[i - 1][0] + blocks[i - 1][1])) {
    faults.push('Incomplete audio clock capture');
  }
  for (const name of ['kick', 'acoustic-snare']) {
    const notes = calls.filter(call => call.instrument === name);
    if (notes.length !== 32 || beats.some((beat, i) => beat.index !== i
        || !(Math.abs(notes[i]?.when - beat.when) < .06)
        || (hidden.includes(beat) && !(notes[i]?.received < beat.when)))) {
      faults.push('Missing, late or off-grid ' + name);
    }
  }
  return { hiddenBeats: hidden.length, missed, faults };
}
