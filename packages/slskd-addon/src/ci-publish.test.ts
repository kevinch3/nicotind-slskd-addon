import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The image contract NicotinD core's compose relies on (core's
 * docs/deployment.md): `:edge` moves with main and is what the host runs,
 * `:release` moves with a v* tag and is what a self-hoster pins, and a red
 * test run publishes nothing (#32).
 */
const ci = readFileSync(resolve(import.meta.dir, '../../../.github/workflows/ci.yml'), 'utf8');
const docker = ci.slice(ci.indexOf('\n  docker:\n'));

describe('image publishing contract', () => {
  it('publishes only after the tests pass', () => {
    expect(docker).toMatch(/^\s+needs: ci$/m);
  });

  it('moves :edge with the default branch and :release with a v* tag', () => {
    expect(docker).toContain('type=raw,value=edge,enable={{is_default_branch}}');
    expect(docker).toContain("type=raw,value=release,enable=${{ startsWith(github.ref, 'refs/tags/v') }}");
  });
});
