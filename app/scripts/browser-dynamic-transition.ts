/**
 * Exercise the same loaded voices under different Web Audio decoders.
 * Run from app/ with an instrument ID, optionally a local candidate directory.
 * Browser delivery is restricted to the declared banks and this checkout.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from '@playwright/test';
import { createServer } from 'vite';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';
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
  for (const { id, directory } of banks) {
    const bytes = readFileSync(path.join(directory, 'manifest.json'));
    const manifest: InstrumentManifest = JSON.parse(bytes.toString('utf8'));
    if (id !== manifest.id || !/^[a-z0-9-]+$/.test(id)) throw new Error('Unexpected instrument id ' + id);
    assets.set('/instruments/' + id + '/manifest.json', bytes);
    for (const file of new Set(manifest.samples.map(s => s.file))) {
      if (!file || file === 'manifest.json' || !/^[\w.-]+$/.test(file)) throw new Error('Unexpected asset ' + file);
      assets.set('/instruments/' + id + '/' + file, readFileSync(path.join(directory, file)));
    }
  }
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
      for (const { id } of banks) {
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
            yield { browser: engine, version: browser.version(), ...report };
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
