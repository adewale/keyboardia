// Real browser regression for scheduler activation and recovery. Run from app/
// with npm run audit:scheduler-recovery.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';

// Keep instrumentation out of shipped code. Throw inside the native processor,
// just before publishing its fifth step. No synthetic processorerror events.
const audit = {
  name: 'scheduler-recovery-audit',
  enforce: 'pre',
  configureServer(server) {
    server.middlewares.use('/audit', (_, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end('<button>Play</button>');
    });
    server.middlewares.use('/missing-scheduler.js', (_, response) => {
      response.writeHead(503).end();
    });
  },
  transform(source, id) {
    const file = id.split('?')[0];
    if (file.endsWith('/audio/note-dispatcher.ts')) {
      return source.replace('export function dispatchResolvedNote(', 'function dispatchOriginal(') + `
        export function dispatchResolvedNote(event, ...args) {
          globalThis.captureRequest(event, args[0]);
          return dispatchOriginal(event, ...args);
        }`;
    }
    if (file.endsWith('/worklets/scheduler.worklet.ts') && id.includes('processor-failure')) {
      return `
        const registerProcessor = (name, Base) => globalThis.registerProcessor(name, class extends Base {
          constructor() {
            super();
            const post = this.port.postMessage.bind(this.port);
            this.port.postMessage = event => {
              if (event.type === 'step' && event.totalStepsScheduled === 5) {
                throw new Error('Injected failure before ordinal 4');
              }
              post(event);
            };
          }
        });
      ` + source;
    }
  },
};

async function installProbe(mode) {
  const [{ audioEngine: engine }, transport, { features }, { audioMetrics }] = await Promise.all([
    import('/src/audio/engine.ts'), import('/src/audio/scheduler.ts'),
    import('/src/config/features.ts'), import('/src/audio/metrics/audio-metrics.ts'),
  ]);
  if (!features.workletScheduler) throw new Error('Enable VITE_FEATURE_WORKLET_SCHEDULER=true');
  // Warm Vite's development transforms before the product's startup deadline.
  await import('/src/audio/scheduler-worklet-host.ts');
  const { default: processor } = await import('/src/audio/worklets/scheduler.worklet.ts?worker&url');
  await fetch(processor);
  const { DEFAULT_LATENESS_POLICY: policy } = await import('/src/audio/lateness-policy.ts');
  const implementation = () => audioMetrics.getSnapshot().implementation;
  const stamp = () => engine.getCurrentTime();
  const requests = [];
  const calls = [];
  const steps = [];
  const beats = [];
  const track = id => ({
    id, name: id, sampleId: 'synth:lead', steps: Array(128).fill(true),
    stepCount: 16, parameterLocks: Array(128).fill(null), volume: 0.2,
    pan: 0, muted: false, soloed: false, transpose: 0, swing: 0,
  });
  const anchor = track('anchor');
  const probe = track('probe');
  let state = { tempo: 120, swing: 0, tracks: [anchor, probe] };
  const nativeLoad = Worklet.prototype.addModule;
  let loads = 0;
  Worklet.prototype.addModule = function (url, ...args) {
    if (String(url).includes('scheduler.worklet')) {
      loads++;
      if (mode === 'module-error') url = '/missing-scheduler.js';
      if (mode === 'processor-error') {
        const fault = new URL(url, location.href);
        fault.searchParams.set('processor-failure', '1');
        url = fault.href;
      }
    }
    return nativeLoad.call(this, url, ...args);
  };
  // Register before initialization so a lost callback or server clock fails.
  transport.scheduler.setOnStepChange(step => steps.push(step));
  transport.scheduler.setOnBeat(beat => beats.push(beat));
  transport.scheduler.setMultiplayerMode(true, () => 1062.5);
  const play = engine.playSynthNote.bind(engine);
  engine.playSynthNote = (...args) => {
    calls.push({ id: args[0], when: args[3] });
    return play(...args);
  };
  let anchors = 0;
  // Preserve partial evidence when the page-side promise rejects before verify().
  // Wall time includes intentional parking. Only the audio clock should pause.
  const progress = [];
  const mark = phase => progress.push({
    phase, wallMs: performance.now(), audioSec: stamp(),
    context: engine.getAudioContext()?.state, visibility: document.visibilityState,
    scheduler: implementation(), playing: transport.scheduler.isPlaying(),
    anchors, requests: requests.length, calls: calls.length, steps: steps.length, beats: beats.length,
  });
  window.auditSnapshot = () => {
    mark('failure');
    return { progress, requests, calls, steps, beats, loads };
  };
  window.captureRequest = ({ noteId, when, trackId }, now) => {
    requests.push({ id: noteId, when, wallMs: performance.now(), audioSec: now, earliest: now + policy.minimumLead, scheduler: implementation() });
    if (trackId === 'anchor') anchors++;
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function reach(count) {
    // Drive edits by observed progress, not wall time on a busy runner.
    const deadline = performance.now() + 8000;
    let sampleAt = performance.now() + 1000;
    mark('waiting for ' + count);
    while (anchors < count) {
      if (performance.now() > deadline) throw new Error('Playback stalled after ' + anchors + ' steps');
      if (performance.now() >= sampleAt) {
        mark('still waiting for ' + count);
        sampleAt = performance.now() + 1000;
      }
      await wait(10);
    }
    return anchors;
  }
  document.querySelector('button').onclick = () => {
    window.result = (async () => {
      engine.syncGridAudioState(state);
      if (!await engine.prepareForPlayback(state.tracks)) throw new Error('Audio not ready');
      await engine.initializeTone();
      const initial = implementation();
      const context = engine.getAudioContext();
      context.addEventListener('statechange', () => mark('statechange'));
      mark('starting');
      const before = stamp();
      transport.scheduler.start(() => state, 1000);
      const after = stamp();
      const synchronous = calls.map(call => call.id);
      // Inject the page events, then observe a real suspension of the browser
      // clock. The interval oracle below also spans this wall-clock gap.
      await reach(6);
      const freeze = mode === 'regular';
      const transition = entering => {
        if (freeze) document.dispatchEvent(new Event(entering ? 'freeze' : 'resume'));
        else window.dispatchEvent(new PageTransitionEvent(entering ? 'pagehide' : 'pageshow', { persisted: true }));
      };
      mark(freeze ? 'freeze' : 'pagehide');
      transition(true);
      await wait(100);
      const parked = { time: stamp(), state: context.state, notes: calls.length };
      mark('parked');
      await wait(250);
      const held = { time: stamp(), state: context.state, notes: calls.length };
      mark(freeze ? 'resume' : 'pageshow');
      transition(false);
      const muted = await reach(7);
      state = { ...state, tempo: 90, tracks: [anchor, { ...probe, muted: true }] };
      engine.syncGridAudioState(state);
      transport.scheduler.updateState(state);
      const restored = await reach(muted + 4);
      state = { ...state, tracks: [anchor, probe] };
      transport.scheduler.updateState(state);
      await reach(restored + 4);
      const active = implementation();
      const playing = transport.scheduler.isPlaying();
      transport.scheduler.stop();
      const stopped = [requests.length, calls.length, steps.length, beats.length];
      await wait(200);
      await engine.shutdown();
      return { loads, initial, active, playing, disposed: implementation(), synchronous, before, after,
        parked, held, muted, restored, requests, calls, steps, beats, stopped, progress };
    })();
  };
}

function verify(mode, data) {
  const { requests, calls, steps, beats, muted, restored } = data;
  assert.equal(data.loads, 1);
  assert.equal(data.parked.state, 'suspended');
  assert.deepEqual(data.held, data.parked);
  assert.equal(data.initial, mode === 'module-error' ? 'main-thread' : 'worklet');
  assert.equal(data.active, mode === 'regular' ? 'worklet' : 'main-thread');
  assert.equal(data.playing, true);
  assert.equal(data.disposed, 'main-thread');
  assert.deepEqual(data.stopped, [requests.length, calls.length, steps.length, beats.length]);
  assert(steps.length > 1 && beats.length > 1, 'presentation callbacks missing');
  const anchor = requests.filter(({ id }) => id.startsWith('anchor:'));
  const ids = new Set(requests.map(({ id }) => id));
  const expected = [];
  const voice = (track, ordinal) => track + ':voice:1:' + ordinal;
  assert.deepEqual(data.synchronous, [voice('anchor', 0), voice('probe', 0)]);
  // A half-step multiplayer join at 120 BPM lands 62.5 ms after start.
  const origin = anchor[0].when - 0.0625;
  const close = (a, b) => Math.abs(a - b) < 1e-7;
  assert(origin >= data.before - 1e-7 && origin <= data.after + 1e-7, 'lost server clock');
  let boundary = anchor[0].when;
  for (let ordinal = 0; ordinal < anchor.length; ordinal++) {
    const audible = ids.has(voice('probe', ordinal));
    if (ordinal < muted || ordinal > restored) assert(audible, 'missing probe at ' + ordinal);
    if (ordinal > muted && ordinal < restored) assert(!audible, 'mute ignored at ' + ordinal);
    for (const track of audible ? ['anchor', 'probe'] : ['anchor']) {
      const request = requests[expected.length];
      expected.push(voice(track, ordinal));
      assert(close(request.when, boundary), 'off-grid request ' + request.id);
    }
    // The first unsent step keeps its boundary. The tempo change and mute
    // belong to one snapshot, even if a port message was already in flight.
    boundary += audible && ordinal < restored ? 0.125 : 1 / 6;
  }
  assert.deepEqual(requests.map(r => r.id), expected);
  assert.deepEqual(calls.map(c => c.id), expected);
  for (const [i, call] of calls.entries()) {
    const request = requests[i];
    assert(close(call.when, Math.max(request.when, request.earliest)), 'unexpected renderer time ' + call.id);
    if (i > 0) assert(call.when >= calls[i - 1].when, 'renderer reordered ' + call.id);
  }
  if (mode === 'processor-error') {
    assert.equal(anchor[3].scheduler, 'worklet');
    assert.equal(anchor[4].scheduler, 'main-thread');
  }
}

const server = await createServer({
  configFile: false, logLevel: 'error', cacheDir: 'node_modules/.vite-scheduler-audit',
  server: { host: '127.0.0.1', port: 0, hmr: false }, plugins: [audit],
});
try {
  await server.listen();
  for (const type of [webkit, chromium]) {
    const browser = await type.launch();
    try {
      for (const mode of ['regular', 'module-error', 'processor-error']) {
        const page = await browser.newPage();
        const errors = [];
        const warnings = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => {
          if (['warning', 'error'].includes(message.type())) warnings.push(message.text());
        });
        let data;
        try {
          await page.goto(server.resolvedUrls.local[0] + 'audit');
          await page.evaluate(installProbe, mode);
          await page.click('button');
          await page.waitForFunction(() => window.result.then(() => true));
          data = await page.evaluate(() => window.result);
          await page.close();
          assert.deepEqual(errors, []);
          verify(mode, data);
        } catch (error) {
          const snapshot = data ?? await page.evaluate(() => window.auditSnapshot?.()).catch(() => null);
          console.error(type.name(), mode, JSON.stringify({ ...snapshot, errors, warnings }));
          throw error;
        }
        // A passing trace may have required a WebKit clock restart. Distinguish
        // exercised recovery from ordinary playback without changing the oracle.
        const retries = warnings.filter(text => text.includes('AudioContext clock remained parked'));
        const failed = warnings.filter(text => text.includes('AudioContext clock did not recover'));
        for (const warning of [...retries, ...failed]) console.warn(type.name(), mode, warning);
        console.log(type.name(), mode, data.initial, '→', data.active, data.calls.length, 'notes verified,',
          retries.length, 'parked clock retries,', failed.length, 'failed clock checks');
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
