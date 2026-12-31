// Usage and interpretation are in README.md. No network or production writes.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('.', import.meta.url));
const checker = process.env.EVERYSTATE || 'everystate';
const models = {
  clients: ['SharedSession', 'ClientOrder', 'SocketRoom', 'SaveRace', 'WriteReceipt', 'RejectedCapture'],
  machines: ['ActionLatch', 'CacheGrowth', 'Delivery', 'Playback', 'Recovery', 'Registry',
    'Runtime', 'SampleLoad', 'SessionLoad', 'SessionQueue', 'Transport'],
  interactions: ['BankHandoff', 'EditorHandoff', 'RoomHandoff', 'Ensemble', 'SaveReplay', 'Preparation'],
};
const graphs = process.argv[3] && resolve(process.argv[3]);
const read = filename => readFileSync(filename, 'utf8');
const scratch = mkdtempSync(join(tmpdir(), 'keyboardia-tla-'));
const checks = {}, traces = {};
const paths = new Map();

function run(cmd, args, expected = 0, cwd = root) {
  const result = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 120000 });
  if (result.error) throw result.error;
  assert.equal(result.status, expected, [cmd, ...args, result.stderr, result.stdout].join(' '));
  return result.stdout.trim();
}

function replay(name, trace, kind) {
  const path = paths.get(name.split('.')[0]);
  assert(path, `No model for ${name}`);
  const label = kind === 'scenario' ? name + '.scenario' : name;
  assert(!Object.hasOwn(traces, label), `Duplicate trace for ${label}`);
  assert(trace.length > 1, `Missing transitions for ${name}`);
  const file = join(scratch, name + '.json');
  const args = ['conform', '-json', '-trace', file, path];
  writeFileSync(file, JSON.stringify(trace));
  const result = JSON.parse(run(checker, args));
  assert.equal(result.status, 'conforms');
  assert.equal(result.matched, trace.length);
  assert.equal(result.ignored, 0);

  // Require the checker to reject a changed value, not a malformed log.
  const invalid = structuredClone(trace);
  const last = invalid.at(-1).state;
  const key = Object.keys(last)[0];
  assert(key, `Missing final observation for ${name}`);
  const value = last[key];
  last[key] = Array.isArray(value) ? [...value, 999] :
    typeof value === 'boolean' ? !value : typeof value === 'number' ? value + 1000 : 'unreachable';
  writeFileSync(file, JSON.stringify(invalid));
  const rejected = JSON.parse(run(checker, args, 20));
  assert.equal(rejected.status, 'mismatch');
  assert.equal(rejected.matched, trace.length - 1);
  traces[label] = { kind, trace, result, rejected };
  console.log(name, kind, trace.length, 'observations matched, altered last step rejected');
}

try {
  if (graphs) mkdirSync(graphs, { recursive: true });
  const version = run(checker, ['--version']);
  let states = 0;
  for (const [group, names] of Object.entries(models)) {
    const files = readdirSync(join(root, group));
    for (const ext of ['.tla', '.cfg']) {
      assert.deepEqual(files.filter(file => file.endsWith(ext)).sort(),
        names.map(name => name + ext).sort(), `Unregistered or missing ${group} ${ext} file`);
    }
    for (const name of names) {
      const path = join(root, group, name + '.tla');
      const config = read(join(root, group, name + '.cfg'));
      paths.set(name, path);
      const dump = graphs ? ['-dump', 'dot,actionlabels', join(graphs, name)] : [];
      const result = JSON.parse(run(checker, ['-json', ...dump, path]));
      assert.equal(result.status, 'ok');
      assert.equal(result.queue, 0);
      assert(result.distinct > 1);
      states += result.distinct;
      checks[name] = result;

      const faults = new Set(Array.from(read(path).matchAll(/Fault\s*[=#]\s*"(\w+)"/g), m => m[1]));
      const invariant = config.match(/^INVARIANT (\w+)$/m)[1];
      assert(faults.size > 0);
      for (const fault of faults) {
        const file = join(scratch, name + '.' + fault + '.cfg');
        writeFileSync(file, config.replace('"none"', '"' + fault + '"'));
        const failure = JSON.parse(run(checker, ['-json', '-config', file, path], 12));
        assert.equal(failure.status, 'invariant');
        assert.equal(failure.name, invariant);
        assert(failure.trace.length > 1);
        checks[name + '.' + fault] = failure;
      }
      console.log(name, result.distinct, 'states and', faults.size, 'faults detected');
    }
  }
  const observed = JSON.parse(run(process.execPath, ['--import', 'tsx', join(root, 'observe.mjs')],
    0, resolve(root, '../../app')));
  for (const [name, trace] of Object.entries(observed)) replay(name, trace, 'implementation');
  for (const [name, trace] of Object.entries(JSON.parse(read(join(root, 'app-traces.json'))))) {
    replay(name, trace, 'App fixture');
  }
  for (const [name, trace] of Object.entries(JSON.parse(read(join(root, 'scenarios.json'))))) {
    replay(name, trace, 'scenario');
  }

  for (const [name, trace] of Object.entries(JSON.parse(read(join(root, 'clients/worker-traces.json'))))) {
    replay(name, trace, 'Worker fixture');
  }

  // Additional paths through a model (e.g. RejectedCapture.unchanged)
  // cannot substitute for the primary trace or for an unrelated model.
  const bound = Object.keys(traces).filter(name => !name.includes('.') && traces[name].kind !== 'scenario');
  assert.deepEqual(bound.sort(), [...paths.keys()].sort(), 'Every model needs a code-backed trace');
  const totals = { models: paths.size, states, faults: Object.keys(checks).length - paths.size,
    traces: Object.keys(traces).length, observations: Object.values(traces).reduce((n, t) => n + t.trace.length, 0) };
  console.log(version, totals);
  if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify({ version, totals, checks, traces }, null, 2) + '\n');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
