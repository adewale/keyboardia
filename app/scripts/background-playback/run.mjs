import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit } from '@playwright/test';
import { createServer } from 'vite';
import { assessPlayback, recoverTimestamps } from './assess.mjs';

const mode = process.argv[2] ?? 'regular';
assert(['regular', 'module-error', 'processor-error'].includes(mode), 'Unknown background test mode');
let faultServed = false;
function verify(trace) {
  const { start, implementation, metrics, calls, events, rate } = trace;
  const assessment = assessPlayback(trace);
  console.log({ start, implementation, rate, events, metrics, startup: trace.startup, rendered: calls.length, ...assessment });
  assert.deepEqual(assessment.faults, []);
  assert.deepEqual(events.map(e => e.visibility), ['visible', 'hidden', 'visible', 'visible']);
  assert.equal(events[1].implementation, start, 'Scheduler changed before hiding the window');
  assert.equal(events[2].implementation, implementation, 'Scheduler changed after restoring the window');
  // A repeated timestamp can describe two different, contiguous audio blocks.
  // A repeated source block can arrive with perfectly continuous timestamps.
  const repeat = structuredClone(trace);
  const i = repeat.blocks.findIndex((_, index, rows) => index >= 2048
    && rows.slice(index - 2, index + 3).every(row => row.length === 8));
  assert(i >= 2048 && i + 2 < repeat.blocks.length);
  repeat.blocks[i][0] = repeat.blocks[i - 1][0];
  const timestamp = assessPlayback(repeat);
  assert.deepEqual(timestamp.faults, ['Incomplete audio clock capture']);
  assert.equal(timestamp.clock.wrongTimestamps, 1);
  assert.equal(timestamp.clock.badBlocks, 0);
  const recovered = { ...repeat, blocks: recoverTimestamps(repeat.blocks, repeat.clockStart) };
  assert.deepEqual(recovered.blocks[i], [...trace.blocks[i], trace.blocks[i - 1][0]]);
  assert.deepEqual(assessPlayback(recovered).faults, []);
  assert.equal(assessPlayback(recovered).clock.recoveredTimestamps, assessment.clock.recoveredTimestamps + 1);
  recovered.blocks[i][8]++;
  assert.deepEqual(assessPlayback(recovered).faults, ['Incomplete audio clock capture']);
  const setup = { ...trace, setupBlocks: [3, 2, 1].map(n => [trace.clockStart - n * 128, 128, 0, 0, 0, 0, 0, 0]) };
  setup.setupBlocks[1][0] = setup.setupBlocks[0][0];
  assert.equal(assessPlayback(setup).clock.setupRepeats, 1);
  assert.deepEqual(assessPlayback(setup).faults, []);
  setup.setupBlocks.splice(1, 1);
  assert.deepEqual(assessPlayback(setup).faults, ['Incomplete audio clock capture']);
  for (const change of [
    rows => { rows[i][7] = 1; },                           // Silence inside the reference
    rows => { rows[i][6] = rows[i - 1][6]; },              // Repeated source block
    rows => { rows[i + 1][0] = rows[i][0]; },              // No clock recovery
    rows => { rows.splice(i, 1); },                        // Missing callback
  ]) {
    const broken = structuredClone(repeat);
    change(broken.blocks);
    broken.blocks = recoverTimestamps(broken.blocks, broken.clockStart);
    assert(assessPlayback(broken).faults.includes('Incomplete audio clock capture'));
  }
  const slip = structuredClone(trace);
  slip.blocks[i][6] = slip.blocks[i - 1][6];
  slip.blocks[i + 1][7] = 1;
  const audio = assessPlayback(slip);
  assert.deepEqual(audio.faults, ['Discontinuous reference audio']);
  assert.equal(audio.clock.wrongTimestamps, 0);
  assert.equal(audio.clock.badBlocks, 2);
  // The signal and dispatch checks must each be able to reject a real trace.
  const damaged = structuredClone(trace);
  damaged.beats[8].peaks[1] = 0;
  assert.deepEqual(assessPlayback(damaged).missed, [8]);
  damaged.calls[0].when = trace.beats[0].when + .061;
  assert.equal(assessPlayback(damaged).timingErrors[0].beat, 1);
  damaged.calls.splice(16, 1);
  const incomplete = assessPlayback(damaged);
  assert(incomplete.faults.includes('Incomplete note delivery'));
  assert.deepEqual(incomplete.timingErrors.map(error => error.beat), [1, 9]);
  assert.equal(faultServed, mode !== 'regular');
  assert.equal(start, mode === 'module-error' ? 'main-thread' : 'worklet');
  assert.equal(implementation, mode === 'regular' ? 'worklet' : 'main-thread');
}

let view, result, error;
const timers = [];
const page = `<!doctype html><title>Keyboardia background playback</title><script type="module">
  const send = (stage, data) => fetch('/probe/' + stage, {method: 'POST', body: JSON.stringify(data)});
  const fail = reason => send('error', String(reason) + ' ' + reason?.stack);
  window.onerror = fail;
  window.onunhandledrejection = e => fail(e.reason);
  try {
    const { measure } = await import('/scripts/background-playback/probe.mjs');
    window.begin = () => measure(() => send('start', true)).then(data => send('done', data)).catch(fail);
    await send('ready', true);
  } catch (e) { fail(e); }
</script>`;

const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'warn', cacheDir: 'node_modules/.vite-hidden',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  plugins: [{ name: 'playback-probe', enforce: 'pre',
    transform(source, id) {
      if (mode !== 'processor-error' || !id.split('?')[0].endsWith('/worklets/scheduler.worklet.ts')
          || id.includes('worker&url')) return;
      // Fail in the native processor, after the window has been hidden.
      faultServed = true;
      return `const registerProcessor = (name, Base) => globalThis.registerProcessor(name, class extends Base {
        constructor() {
          super();
          const post = this.port.postMessage.bind(this.port);
          this.port.postMessage = event => {
            if (event.type === 'step' && event.totalStepsScheduled === 29) throw Error('Injected processor failure');
            post(event);
          };
        }
      });` + source;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (mode === 'module-error' && req.url.startsWith('/src/audio/worklets/scheduler.worklet.ts?')
            && req.url.includes('worker_file')) {
          faultServed = true;
          res.writeHead(503);
          return res.end('Scheduler unavailable');
        }
        if (req.url === '/') {
          res.setHeader('Content-Type', 'text/html');
          return res.end(page);
        }
        if (req.method !== 'POST' || !req.url.startsWith('/probe/')) return next();
        let body = '';
        req.setEncoding('utf8');
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          res.end('ok');
          console.log(req.url);
          if (req.url === '/probe/ready') return view.stdin.write('p');
          if (req.url === '/probe/start') {
            timers.push(setTimeout(() => view.stdin.write('h'), 1800));
            timers.push(setTimeout(() => view.stdin.write('s'), 13400));
            return;
          }
          if (req.url === '/probe/done') result = JSON.parse(body);
          else error = Error(body);
          view.stdin.end('q');
        });
      });
    },
  }],
});

try {
  await server.listen();
  const root = resolve(dirname(webkit.executablePath()), 'minibrowser-gtk');
  const runner = fileURLToPath(new URL('view.py', import.meta.url));
  view = spawn('python3', [runner, server.resolvedUrls.local[0]], {
    stdio: ['pipe', 'inherit', 'inherit'],
    env: {
      ...process.env, GDK_BACKEND: 'x11', GSK_RENDERER: 'cairo',
      WEBKIT_EXEC_PATH: root + '/bin', WEBKIT_INJECTED_BUNDLE_PATH: root + '/lib',
      WEBKIT_INSPECTOR_RESOURCES_PATH: root + '/share',
      LD_LIBRARY_PATH: [root + '/lib', root + '/sys/lib', process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
    },
  });
  await new Promise((resolve, reject) => {
    view.on('error', reject);
    view.on('exit', code => code === 0 ? resolve() : reject(Error('GTK exited ' + code)));
  });
  if (error) throw error;
  mkdirSync('test-results', { recursive: true });
  const suffix = mode === 'regular' ? '' : '-' + mode;
  writeFileSync(`test-results/background-playback${suffix}.json`, JSON.stringify({ mode, faultServed, ...result }));
  verify(result);
} finally {
  timers.forEach(clearTimeout);
  await server.close();
}
