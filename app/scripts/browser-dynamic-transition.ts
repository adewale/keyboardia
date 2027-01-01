/**
 * Exercise the same loaded voices under different Web Audio decoders.
 * Run from app/ with an instrument ID, optionally a local candidate directory.
 * Browser delivery is restricted to the declared banks and this checkout.
 */
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from '@playwright/test';
import { createServer } from 'vite';
import { snapshotVelocityBank } from './velocity-bank-source';
import { velocitySweepOptions, verifyVelocitySweep } from './sample-dynamic-transition';

/** Share a local server and browser, but isolate sample caches by bank. */
export async function* browserVelocityReports(
  engine: 'chromium' | 'webkit',
  banks: readonly { id: string; directory: string }[],
  midi?: number,
  fullVelocity = false,
) {
  // Each rate and each WebKit witness fetches its own copy. Snapshot the
  // candidate once so a concurrent bank rebuild cannot mix two revisions.
  const assets = new Map<string, Buffer>();
  const snapshots = banks.map(({ id, directory }) => {
    const bank = snapshotVelocityBank(id, directory);
    for (const [url, bytes] of bank.assets) {
      if (assets.has(url)) throw Error('Duplicate instrument id ' + id);
      assets.set(url, bytes);
    }
    return { id, source: bank.source };
  });
  const server = await createServer({
    configFile: false, publicDir: false, appType: 'custom', logLevel: 'warn',
    server: { host: '127.0.0.1', port: 0, hmr: false },
  });
  try {
    server.middlewares.use((req, res, next) => {
      const url = req.url?.split('?')[0];
      if (url === '/') return res.end('<!doctype html><title>Keyboardia dynamics</title>');
      if (!url?.startsWith('/instruments/')) return next();
      const file = assets.get(url);
      if (!file) {
        res.statusCode = 404;
        return res.end();
      }
      return res.end(file);
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') throw Error('No local server');
    const browser = await (engine === 'chromium' ? chromium : webkit).launch();
    try {
      for (const { id, source } of snapshots) {
        const page = await browser.newPage();
        try {
          const errors: string[] = [];
          page.on('pageerror', e => errors.push(e.message));
          await page.goto('http://127.0.0.1:' + address.port);
          for (const rate of [44100, 48000]) {
            const report = await page.evaluate(async ({ file, id, rate, midi, engine, fullVelocity }) => {
              const module: typeof import('./render-dynamic-transition') = await import(file);
              const bank = await fetch('/instruments/' + id + '/manifest.json').then(r => r.json());
              return module.renderDynamicTransitions(bank, rate, undefined, undefined, midi,
                engine === 'webkit' ? 'webkit-paired' : 'single', fullVelocity);
            }, { file: '/scripts/render-dynamic-transition.ts', id, rate, midi, engine, fullVelocity });
            if (errors.length) throw new Error(errors.join('\n'));
            yield { browser: engine, version: browser.version(), ...report, source };
          }
        } finally {
          await page.close();
        }
      }
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { id, directory, check } = velocitySweepOptions();
  const results = [];
  for (const engine of ['chromium', 'webkit'] as const) {
    for await (const report of browserVelocityReports(engine, [{ id, directory }])) results.push(report);
  }
  console.log(JSON.stringify(results, null, 2));
  if (check) results.forEach(verifyVelocitySweep);
}
