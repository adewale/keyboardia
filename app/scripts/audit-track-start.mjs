// Run from app/ with node scripts/audit-track-start.mjs.
// Chrome and WebKit can fade the first transient on a newly created limiter.
// A steady-state test that starts reading 250 ms into a tone misses that loss.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';

async function measure({ sampleRate, handoff }) {
  const { TrackBusManager } = await import('/src/audio/track-bus-manager.ts');
  const { TRACK_SAMPLE_PEAK_CEILING } = await import('/src/audio/constants.ts');
  const { LATE_NOTE_CONTROL_LEAD } = await import('/src/audio/lateness-policy.ts');
  const { SampledInstrument } = await import('/src/audio/sampled-instrument.ts');
  const { getPresetTrackEnvelopeV2 } = await import('/src/shared/envelope.ts');

  async function pair(kind, lead) {
    const context = new OfflineAudioContext(2, sampleRate, sampleRate);
    const destination = context.createGain();
    destination.connect(context.destination);
    const manager = new TrackBusManager(context, destination);
    // Mirror prepareForPlayback's wait on the offline timeline. The zero-lead
    // control bypasses preparation to expose the original first-hit loss.
    const dispatch = lead ? manager.primeForPlayback([{ id: 'pulse' }]) : 0;
    const bus = manager.getOrCreateBus('pulse');
    const times = [dispatch + lead, dispatch + lead + 0.5];
    if (kind === '808-hihat-closed') {
      const hat = new SampledInstrument(kind);
      hat.initialize(context, bus.getInput());
      if (!await hat.ensureLoaded()) throw new Error('Could not load closed hat');
      const voices = times.map(time => {
        // MIDI 60 from the scheduler plays the unshifted sample at its own root.
        const voice = hat.playVoice({
          id: 'strike-' + time, midiNote: 60, time, mode: 'trigger', velocity: 127,
          envelope: getPresetTrackEnvelopeV2('sampled:' + kind),
        });
        if (!voice) throw new Error('Could not schedule closed hat');
        return voice;
      });
      // The second strike can schedule a choke on the first one.
      if (handoff) for (const voice of voices) voice.handoffToOfflineContext(context);
    } else {
      const impulse = context.createBuffer(1, 1, sampleRate);
      impulse.getChannelData(0)[0] = kind === 'quiet' ? 0.1 : 10;
      for (const time of times) {
        const source = context.createBufferSource();
        source.buffer = impulse;
        source.connect(bus.getInput());
        source.start(time);
      }
    }
    const rendered = await context.startRendering();
    const levels = times.map(time => {
      let peak = 0;
      let energy = 0;
      const start = Math.round(time * sampleRate);
      for (let channel = 0; channel < 2; channel++) {
        const pcm = new Float32Array(rendered.length);
        rendered.copyFromChannel(pcm, channel);
        for (let i = start; i < start + Math.round(sampleRate * 0.15); i++) {
          peak = Math.max(peak, Math.abs(pcm[i]));
          energy += pcm[i] * pcm[i];
        }
      }
      if (!(peak > 0 && peak <= TRACK_SAMPLE_PEAK_CEILING + 1e-6)) {
        throw new Error(kind + ' pulse outside track limits: ' + peak);
      }
      return { peak, energy };
    });
    const [early, late] = levels;
    manager.dispose();
    return {
      kind, lead, peakDb: 20 * Math.log10(early.peak), referenceDb: 20 * Math.log10(late.peak),
      peakDeltaDb: 20 * Math.log10(early.peak / late.peak),
      energyDeltaDb: 10 * Math.log10(early.energy / late.energy),
    };
  }

  const results = [];
  for (const kind of ['quiet', '808-hihat-closed', 'overload']) {
    for (const lead of [0, LATE_NOTE_CONTROL_LEAD, 0.2]) results.push(await pair(kind, lead));
  }
  return results;
}

const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error', cacheDir: 'node_modules/.vite-track-start',
  server: { host: '127.0.0.1', port: 0, hmr: false },
});
const failures = [];
try {
  server.middlewares.use('/audit', (_, res) => res.setHeader('Content-Type', 'text/html').end('<title>Track start</title>'));
  await server.listen();
  for (const type of [chromium, webkit]) {
    const browser = await type.launch();
    try {
      // Separate pages keep the decoded sample cache specific to each rate.
      for (const rate of [44_100, 48_000]) {
        const page = await browser.newPage();
        await page.goto(server.resolvedUrls.local[0] + 'audit');
        const rows = await page.evaluate(measure, { sampleRate: rate, handoff: type === webkit });
        await page.close();
        for (const row of rows) {
          const label = [type.name(), rate, row.kind, row.lead * 1000 + 'ms'].join(' ');
          console.log(label, JSON.stringify(row));
          // Frame zero is the unprimed control. Production requests have at
          // least the dispatcher's minimum lead. The ceiling applies to all.
          if (row.lead && (Math.abs(row.peakDeltaDb) > 0.25 || Math.abs(row.energyDeltaDb) > 0.25)) {
            failures.push(label);
          }
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
assert.deepEqual(failures, [], 'First hits differed from isolated repeats by more than 0.25 dB');
