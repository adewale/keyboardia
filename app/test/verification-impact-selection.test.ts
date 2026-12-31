import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import ts from 'typescript';
import { isolateFixtureRepositories } from './fixture-git-environment';
import inventory from '../e2e/verification-impact.json';
import {
  readChangedPaths,
  selectVerificationScope,
} from '../scripts/select-verification-scope.mjs';
import {
  collectValidatorImportGraph,
  findValidatorOwnershipGaps,
  isTrackedValidatorInput,
  resolveValidatorRuntimeSpecifier,
  type VerificationImpactInventory,
} from '../scripts/verification-impact-graph';

isolateFixtureRepositories();
const temporaryRepositories: string[] = [];
const sampleValidatorGraph = collectValidatorImportGraph('samples');
const workerValidatorGraph = collectValidatorImportGraph('worker');

afterEach(() => {
  for (const repository of temporaryRepositories.splice(0)) {
    rmSync(repository, { recursive: true, force: true });
  }
});

describe('cost-aware verification impact selection', () => {
  it('does not spend browser minutes for documentation-only changes', () => {
    const result = selectVerificationScope([
      'docs/TEST-AUDIT-2026-07.md',
      'specs/ADSR-OVERHAUL-v2.md',
    ], inventory);

    expect(result.selected).toEqual({
      browser: false,
      worker: false,
      audio: false,
      visual: false,
      samples: false,
      mobile: false,
    });
  });

  it('runs Worker conformance when only its formal fixture changes', () => {
    const { selected } = selectVerificationScope(['specs/formal/clients/worker-traces.json'], inventory);
    expect(selected.worker).toBe(true);
    expect(selected.audio).toBe(false);
  });

  it('selects overlapping contracts for an audio engine change', () => {
    const result = selectVerificationScope(['app/src/audio/sample-voice.ts'], inventory);

    expect(result.selected).toMatchObject({ browser: true, audio: true, samples: true });
    expect(result.selected.worker).toBe(false);
    expect(result.selected.visual).toBe(false);
  });

  it('selects every T1 profile for an unclassified code path', () => {
    const result = selectVerificationScope(['tooling/new-runtime-check.ts'], inventory);

    expect(Object.values(result.selected)).toEqual([true, true, true, true, true, true]);
    expect(result.reasons[0]).toContain('unmatched path');
  });

  it('selects every T1 profile when the policy itself changes', () => {
    const result = selectVerificationScope(['.github/workflows/ci.yml'], inventory);

    expect(Object.values(result.selected)).toEqual([true, true, true, true, true, true]);
  });

  it.each([
    ['app/src/music/music-theory.ts', { browser: true, worker: true }],
    ['app/src/context/MultiplayerContext.tsx', { browser: true, worker: true }],
    ['app/src/shared/instrument-classification.ts', {
      browser: true, worker: true, samples: true,
    }],
    ['app/src/App.tsx', { browser: true, worker: true, visual: true, mobile: true }],
    ['app/src/App.css', { browser: true, visual: true, mobile: true }],
    ['app/e2e/mobile-iphone.spec.ts', {
      browser: true, worker: true, audio: true, visual: true, mobile: true,
    }],
  ])('selects every owning profile for %s', (path, expected) => {
    expect(selectVerificationScope([path], inventory).selected).toMatchObject(expected);
  });

  it('selects each validator profile for all imported and declared runtime dependencies', () => {
    expect(sampleValidatorGraph.entrypoints).toContain('app/scripts/validate-sustain-ceiling.ts');
    expect(sampleValidatorGraph.modules).toContain('app/src/shared/instrument-classification.ts');
    expect(sampleValidatorGraph.inputs).toContain('app/public/instruments/');
    expect(sampleValidatorGraph.inputs).toContain('app/src/audio/velocity-filter-anchors.json');
    expect(workerValidatorGraph.entrypoints).toEqual(['app/scripts/validate-sync-checklist.ts']);
    expect(workerValidatorGraph.inputs).toContain('app/src/worker/types.ts');
    expect(findValidatorOwnershipGaps(
      inventory as VerificationImpactInventory,
      'samples',
      sampleValidatorGraph,
    )).toEqual([]);
    expect(findValidatorOwnershipGaps(
      inventory as VerificationImpactInventory,
      'worker',
      workerValidatorGraph,
    )).toEqual([]);
  });

  it('fails closed when a transitive validator dependency loses sample ownership', () => {
    const brokenInventory = structuredClone(inventory) as VerificationImpactInventory;
    brokenInventory.profiles.samples.files = brokenInventory.profiles.samples.files
      .filter(path => path !== 'app/src/shared/instrument-classification.ts');

    const gaps = findValidatorOwnershipGaps(brokenInventory, 'samples', sampleValidatorGraph);
    expect(gaps).toContainEqual({
      dependency: 'app/src/shared/instrument-classification.ts',
      importPath: [
        'app/scripts/validate-sustain-ceiling.ts',
        'app/src/shared/instrument-classification.ts',
      ],
    });
  });

  it('fails closed when a declared filesystem input loses profile ownership', () => {
    const brokenInventory = structuredClone(inventory) as VerificationImpactInventory;
    brokenInventory.profiles.samples.files = brokenInventory.profiles.samples.files
      .filter(path => path !== 'app/src/audio/velocity-filter-anchors.json');

    expect(findValidatorOwnershipGaps(
      brokenInventory,
      'samples',
      sampleValidatorGraph,
    )).toContainEqual({
      dependency: 'app/src/audio/velocity-filter-anchors.json',
      importPath: [
        'app/scripts/simulate-velocity-filter.ts',
        'app/src/audio/velocity-filter-anchors.json',
      ],
    });
  });

  it('accepts only declared inputs that exist in a clean checkout', () => {
    expect(isTrackedValidatorInput('app/public/instruments/', true)).toBe(true);
    expect(isTrackedValidatorInput('app/.ignored-validator-input')).toBe(false);
  });

  it('resolves repository-local path aliases while ignoring external packages', () => {
    const importer = resolve('scripts/validate-sustain-ceiling.ts');
    const compilerOptions: ts.CompilerOptions = {
      baseUrl: process.cwd(),
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      paths: { '@validator/*': ['src/shared/*'] },
      target: ts.ScriptTarget.ESNext,
    };

    expect(resolveValidatorRuntimeSpecifier(
      importer,
      '@validator/instrument-classification',
      compilerOptions,
    )).toBe('app/src/shared/instrument-classification.ts');
    expect(resolveValidatorRuntimeSpecifier(importer, 'typescript', compilerOptions)).toBeNull();
  });

  it('isolates a nested git init from a linked worktree hook environment', () => {
    const outer = mkdtempSync(join(tmpdir(), 'verification-parent-'));
    temporaryRepositories.push(outer);
    const child = join(outer, 'child');
    mkdirSync(child);
    const env = {
      ...process.env,
      GIT_DIR: join(outer, '.git'),
      GIT_WORK_TREE: outer,
      GIT_INDEX_FILE: join(outer, 'hook-index'),
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'user.name',
      GIT_CONFIG_VALUE_0: 'Parent hook',
    };
    isolateFixtureRepositories(env);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: child, env, encoding: 'utf8' }).trim();
    git('init', '--quiet');
    expect(git('rev-parse', '--absolute-git-dir')).toBe(realpathSync(join(child, '.git')));
    expect(git('rev-parse', '--git-path', 'index')).toBe('.git/index');
    expect(env).not.toHaveProperty('GIT_CONFIG_COUNT');
  });

  it('includes deletions and both sides of renames from the real git diff', () => {
    const repository = mkdtempSync(join(tmpdir(), 'verification-impact-'));
    temporaryRepositories.push(repository);
    const git = (...args: string[]) => execFileSync('git', args, {
      cwd: repository,
      encoding: 'utf8',
    }).trim();

    git('init', '--quiet');
    git('config', 'user.name', 'Verification Test');
    git('config', 'user.email', 'verification@example.test');
    mkdirSync(join(repository, 'app/src'), { recursive: true });
    writeFileSync(join(repository, 'app/src/deleted.ts'), 'export const deleted = true;\n');
    writeFileSync(join(repository, 'app/src/old-name.ts'), 'export const renamed = true;\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'base');
    const base = git('rev-parse', 'HEAD');

    rmSync(join(repository, 'app/src/deleted.ts'));
    renameSync(join(repository, 'app/src/old-name.ts'), join(repository, 'app/src/new-name.ts'));
    git('add', '-A');
    git('commit', '--quiet', '-m', 'change');
    const head = git('rev-parse', 'HEAD');

    expect(readChangedPaths(base, head, repository).sort()).toEqual([
      'app/src/deleted.ts',
      'app/src/new-name.ts',
      'app/src/old-name.ts',
    ]);
  });
});
