import type { AddonStatusRow } from '@nicotind/addon-sdk';

/**
 * The commit this image was built from (CI stamps `ADDON_BUILD_COMMIT`), as a
 * status-panel row. The manifest version does not move between `:edge` builds,
 * so it cannot say whether the host already runs a fix; this row can.
 */
export function buildRow(env: NodeJS.ProcessEnv): AddonStatusRow {
  const commit = env.ADDON_BUILD_COMMIT?.trim();
  return {
    key: 'build',
    label: 'Build',
    value: commit && /^[0-9a-f]{7,40}$/.test(commit) ? commit.slice(0, 7) : 'unknown (not a CI image)',
  };
}
