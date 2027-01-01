// Run from app/ with node scripts/audit-webkit-offline.mjs.
// Check both the native source cursor and the production measurement path.
import assert from 'node:assert/strict';
import { webkit } from 'playwright';
import { createServer } from 'vite';

async function checkOffline(rate) {
  const { ManagedSampleVoice } = await import('/src/audio/sample-voice.ts');
  const { renderDynamicTransitions } = await import('/scripts/render-dynamic-transition.ts');
  const channels = 32;
  const frames = Math.round(.65 * rate);
  // Binary fractions encode the exact source frame. Sharing decoded buffers
  // between contexts mirrors the sampler. Each source has a separate cursor.
  const expected = Float32Array.from({ length: frames }, (_, i) => (i + 1) / 65536);
  const samples = Array.from({ length: channels }, () => {
    const buffer = new AudioBuffer({ numberOfChannels: 1, length: frames, sampleRate: rate });
    buffer.copyToChannel(expected, 0);
    return buffer;
  });

  function schedule(context) {
    const merger = context.createChannelMerger(channels);
    merger.connect(context.destination);
    return samples.map((buffer, channel) => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      const gain = context.createGain();
      source.connect(gain);
      gain.connect(merger, 0, channel);
      const voice = new ManagedSampleVoice({
        id: 'clock-' + channel, mode: 'trigger', startedAtSeconds: 0,
        envelope: { model: 'ar', attackSeconds: 0 },
      });
      voice.addPrimaryComponent({ source, gain, peak: 1, start: () => source.start(0) });
      // Disable the attack in the cursor fixture only.
      gain.gain.cancelScheduledValues(0);
      gain.gain.setValueAtTime(1, 0);
      source.stop(frames / rate);
      voice.handoffToOfflineContext(context);
      if (voice.sourceCount || voice.primarySource) throw Error('Retained a source after handoff');
      return voice;
    });
  }

  const batches = 32;
  const data = new Float32Array(frames);
  for (let batch = 0; batch < batches; batch++) {
    const context = new OfflineAudioContext(channels, frames, rate);
    const voices = schedule(context);
    const rendered = await context.startRendering();
    for (let channel = 0; channel < channels; channel++) {
      rendered.copyFromChannel(data, channel);
      for (let i = 0; i < frames; i++) {
        if (data[i] !== expected[i]) throw Error(`Source cursor shifted at ${rate} Hz, batch ${batch}, channel ${channel}, frame ${i}`);
      }
    }
    await Promise.all(voices.map(v => v.completion));
  }

  const bank = await fetch('/instruments/clarinet/manifest.json').then(r => r.json());
  const measure = Offline => renderDynamicTransitions(bank, rate, Offline, '/instruments', 60, 'webkit-paired');
  const { summary } = await measure(OfflineAudioContext);

  // Same signature as the captured WebKit defect. Corrupt only the right
  // channel of the second copy, after the real native render has finished.
  class Interrupted extends OfflineAudioContext {
    async startRendering() {
      const result = await super.startRendering();
      const channel = result.numberOfChannels / 2 + 1;
      result.copyFromChannel(data, channel);
      data.copyWithin(1664, 1536);
      data.fill(0, 1536, 1664);
      result.copyToChannel(data, channel);
      return result;
    }
  }
  let detected = false;
  try {
    await measure(Interrupted);
  } catch (error) {
    if (!/Offline source mismatch.*channel 1, frame 1536:/.test(error.message)) throw error;
    detected = true;
  }
  return { rate, sources: batches * channels, renders: summary.renders, verified: summary.verifiedStereoPairs, detected };
}

const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error', cacheDir: 'node_modules/.vite-webkit-offline',
  server: { host: '127.0.0.1', port: 0, hmr: false },
});
try {
  server.middlewares.use('/audit', (_, res) => res.setHeader('Content-Type', 'text/html').end('<title>WebKit offline audit</title>'));
  await server.listen();
  const browser = await webkit.launch();
  try {
    for (const rate of [44_100, 48_000]) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(server.resolvedUrls.local[0] + 'audit');
      const report = await page.evaluate(checkOffline, rate);
      await page.close();
      assert.deepEqual(errors, []);
      assert(report.renders > 0);
      assert.equal(report.verified, report.renders);
      assert.equal(report.detected, true);
      console.log('WebKit', browser.version(), report);
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
