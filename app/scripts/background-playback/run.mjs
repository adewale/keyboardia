import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit } from '@playwright/test';
import { createServer } from 'vite';

function verify({ start, implementation, metrics, calls, beats, events, blocks, rate }) {
  const [begin, hide, show, end] = events;
  const missing = beats.filter(({ peaks: [kick, snare, master, reference] }) =>
    !(kick > .02 && snare > .008 && master > .02 && reference === .5));
  const hidden = beats.filter(b => b.when >= hide?.audio && b.when + .17 <= show?.audio);
  console.log({ start, implementation, rate, events, metrics, hiddenBeats: hidden.length,
    rendered: calls.length, missing: missing.map(b => b.index) });
  assert.deepEqual(events.map(e => e.visibility), ['visible', 'hidden', 'visible', 'visible']);
  assert(events.every(e => e.state === 'running'));
  assert(show.ms - hide.ms > 10000 && show.audio - hide.audio > 10 && hidden.length >= 20);
  assert.equal(beats.length, 32);
  assert(blocks[0][0] / rate <= begin.audio && blocks.at(-1)[0] / rate >= end.audio - .05);
  for (let i = 1; i < blocks.length; i++) {
    assert.equal(blocks[i][0], blocks[i - 1][0] + blocks[i - 1][1], 'Discontinuous audio clock');
  }
  assert.equal(metrics.rendererUnavailableCount, 0);
  assert.equal(metrics.droppedNoteCount, 0);
  assert.deepEqual(missing, []);
  assert.equal(calls.length, 64);
  for (const name of ['kick', 'acoustic-snare']) {
    const notes = calls.filter(call => call.instrument === name);
    assert.equal(notes.length, 32);
    for (const beat of beats) {
      const { when, received } = notes[beat.index];
      assert(Math.abs(when - beat.when) < .06, 'Off-grid ' + name + ' at beat ' + beat.index);
      if (hidden.includes(beat)) assert(received < beat.when, 'Late hidden ' + name);
    }
  }
  assert.equal(start, 'worklet');
  assert.equal(implementation, 'worklet');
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
  plugins: [{ name: 'playback-probe', configureServer(server) {
    server.middlewares.use((req, res, next) => {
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
  } }],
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
  writeFileSync('test-results/background-playback.json', JSON.stringify(result));
  verify(result);
} finally {
  timers.forEach(clearTimeout);
  await server.close();
}
