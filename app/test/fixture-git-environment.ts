import { execFileSync } from 'node:child_process';

/** Commands in a temporary repository must resolve its own index, refs and
 * config even when the caller is a hook in a linked worktree. */
export function isolateFixtureRepositories(env: NodeJS.ProcessEnv = process.env): void {
  const names = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' });
  for (const name of names.trim().split('\n')) delete env[name];
}
