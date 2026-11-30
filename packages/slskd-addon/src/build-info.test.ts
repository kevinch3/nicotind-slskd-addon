import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildRow } from './build-info.js';
import { buildManifest } from './manifest.js';

describe('build status row', () => {
  it('shows the short commit CI stamped', () => {
    expect(buildRow({ ADDON_BUILD_COMMIT: '1302722a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e' })).toEqual({
      key: 'build',
      label: 'Build',
      value: '1302722',
    });
  });

  it('says unknown rather than inventing one', () => {
    expect(buildRow({}).value).toBe('unknown (not a CI image)');
    expect(buildRow({ ADDON_BUILD_COMMIT: 'not a sha' }).value).toBe('unknown (not a CI image)');
  });

  it('is declared in the manifest statusFields', () => {
    expect(buildManifest().statusFields?.map((f) => f.key)).toContain('build');
  });

  it('CI passes the commit and the Dockerfile turns it into the env the row reads', () => {
    const root = resolve(import.meta.dir, '../../..');
    expect(readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')).toContain(
      'ADDON_BUILD_COMMIT=${{ github.sha }}',
    );
    const dockerfile = readFileSync(resolve(root, 'Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/^ARG ADDON_BUILD_COMMIT/m);
    expect(dockerfile).toMatch(/^ENV ADDON_BUILD_COMMIT=\$\{ADDON_BUILD_COMMIT\}$/m);
  });
});
