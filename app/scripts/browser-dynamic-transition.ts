/**
 * Exercise the same loaded voices under different Web Audio decoders.
 * Run from app/ with an instrument ID, optionally a local candidate directory.
 * Browser delivery is restricted to the declared bank and this checkout.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, webkit } from '@playwright/test';
import { createServer } from 'vite';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';

import { velocitySweepOptions, verifyVelocitySweep } from './sample-dynamic-transition';

const { id, directory, check } = velocitySweepOptions();
const manifest: InstrumentManifest = JSON.parse(readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
if (id !== manifest.id) throw new Error('Expected an instrument id');
const files = new Set(['manifest.json', ...manifest.samples.map(s => s.file)]);
const server = await createServer({
  configFile: false, publicDir: false, appType: 'custom', logLevel: 'warn',
  server: { host: '127.0.0.1', port: 0, hmr: false },
});
try {
  server.middlewares.use((req, res, next) => {
    const url = req.url?.split('?')[0];
    if (url === '/') return res.end('<!doctype html><title>Keyboardia dynamics</title>');
    if (!url?.startsWith('/instruments/')) return next();
    const file = path.basename(url);
    if (!files.has(file) || url !== '/instruments/' + id + '/' + file) {
      res.statusCode = 404;
      return res.end();
    }
    return res.end(readFileSync(path.join(directory, file)));
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw Error('No local server');
  const results = [];
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto('http://127.0.0.1:' + address.port);
      for (const rate of [44100, 48000]) {
        const report = await page.evaluate(async ({ file, id, rate }) => {
          const module: typeof import('./render-dynamic-transition') = await import(file);
          const bank = await fetch('/instruments/' + id + '/manifest.json').then(r => r.json());
          return module.renderDynamicTransitions(bank, rate);
        }, { file: '/scripts/render-dynamic-transition.ts', id, rate });
        if (errors.length) throw new Error(errors.join('\n'));
        results.push({ browser: engine.name(), version: browser.version(), ...report });
      }
    } finally {
      await browser.close();
    }
  }
  console.log(JSON.stringify(results, null, 2));
  if (check) results.forEach(verifyVelocitySweep);
} finally {
  await server.close();
}
