import { Slskd } from '@nicotind/slskd-client';
import { createLogger, type AddonStatusRow } from '@nicotind/addon-sdk';
import { getDatabase } from './db.js';
import { resolveConfig } from './config.js';
import { createAddonApp } from './server.js';
import { listenAddress } from './listen.js';
import { AlbumHunterService } from './services/album-hunter.service.js';
import { TrackHunterService } from './services/track-hunter.service.js';
import { AlbumFallbackService } from './services/album-fallback.service.js';
import { SearchLanes } from './services/search-lanes.js';
import { DownloadRetentionService, measureDownloadsDir } from './services/download-retention.service.js';
import { DownloadRetryService } from './services/download-retry.service.js';
import { makeAddonFallbackHost } from './services/addon-fallback-host.js';
import { SourceConnection } from './services/source-connection.js';
import { TransferPoller } from './services/transfer-poller.js';
import { markItemsCompletedByTransfer } from './services/job-store.js';
import { buildSlskdStatus } from './services/slskd-status.js';
import { buildRow } from './build-info.js';

const log = createLogger('slskd-addon');

const db = getDatabase();
let config = resolveConfig(db);

if (!config.token) {
  log.error('SLSKD_ADDON_TOKEN is not set — refusing to start without an access token');
  process.exit(1);
}

function makeSlskd(): Slskd {
  return new Slskd({
    baseUrl: config.slskdUrl,
    username: config.slskdUsername,
    password: config.slskdPassword,
    searchMinIntervalMs: config.searchMinIntervalMs,
  });
}

const slskdRef = { current: makeSlskd() };

// The source runs two searches at a time; every search session in the process
// (hunt, track hunt, fallback wave) takes its turn here (#1049).
const lanes = new SearchLanes();

// One view of "is Soulseek logged in" for the health probe and the fallback
// sweep alike — the same question, and the same throttled reconnect nudge.
const sourceConnection = new SourceConnection(slskdRef);

// Hunt/fallback/retry engine over the addon's own tables. The fallback host
// mirrors wave events onto the protocol job ledger the core host polls.
const fallback = new AlbumFallbackService(slskdRef.current, {
  db,
  lanes,
  host: makeAddonFallbackHost(db),
  autoRetryExhausted: true,
  isSourceReady: () => sourceConnection.isReady(),
});
const retry = new DownloadRetryService(slskdRef.current, {
  db,
  isSourceReady: () => sourceConnection.isReady(),
  onSweep: () => fallback.sweep(),
});
retry.start();

// The backstop for files no job release ever frees (NicotinD#1052). Reads its
// window live so a pushed config change takes effect without a restart, and
// stays inert until an operator sets one.
const retention = new DownloadRetentionService(slskdRef.current, {
  db,
  downloadsDir: () => config.downloadsDir,
  retentionDays: () => config.downloadRetentionDays,
  dryRun: config.downloadRetentionDryRun,
});
retention.start();

// Completion tracking: resolve finished transfers to files under downloadsDir
// and mark the owning job items file-ready for GET jobs/:id/files/:itemId.
const poller = new TransferPoller(slskdRef.current, {
  db,
  rootDir: config.downloadsDir,
  onCompleted: (files) => {
    markItemsCompletedByTransfer(
      db,
      files.map((f) => ({
        username: f.username,
        filename: f.filename,
        fileReady: f.relativePath !== null,
      })),
    );
  },
});
poller.start();

async function statusRows(): Promise<AddonStatusRow[]> {
  const slskd = slskdRef.current;
  const [serverState, downloads, uploads, options, appInfo] = await Promise.all([
    slskd.server.getState().catch(() => null),
    slskd.transfers.getDownloads().catch(() => null),
    slskd.transfers.getUploads().catch(() => null),
    slskd.options.get().catch(() => null),
    slskd.application.getInfo().catch(() => null),
  ]);
  const status = buildSlskdStatus({
    enabled: true,
    available: serverState !== null,
    serverState,
    downloads,
    uploads,
    options,
    appInfo,
  });
  const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(2)} MB/s`;
  const rows: AddonStatusRow[] = [
    {
      key: 'connection',
      label: 'Connection',
      value: status.connection?.isConnected ? 'Connected' : 'Disconnected',
    },
    { key: 'downloadSpeed', label: 'Download speed', value: mb(status.speeds.downloadBytesPerSec) },
    { key: 'uploadSpeed', label: 'Upload speed', value: mb(status.speeds.uploadBytesPerSec) },
    { key: 'downloading', label: 'Downloading', value: String(status.counts.downloading) },
    { key: 'queued', label: 'Queued', value: String(status.counts.queued) },
  ];
  // Surface the retention backstop's own target, so "is it worth turning on"
  // is a glance here rather than a shell into the host (NicotinD#1052).
  try {
    const { bytes, files } = measureDownloadsDir(config.downloadsDir);
    const gb = (bytes / 1_000_000_000).toFixed(2);
    rows.push({ key: 'downloadsStaging', label: 'Downloads staging', value: `${gb} GB · ${files} files` });
  } catch {
    /* status is best-effort */
  }
  rows.push(buildRow(process.env));
  return rows;
}

const app = createAddonApp({
  db,
  slskdRef,
  sourceConnection,
  token: config.token,
  statusRows,
  pollers: { 'transfer-poller': poller, retry, retention },
  onConfigChanged: () => {
    config = resolveConfig(db);
    slskdRef.current = makeSlskd();
    log.info('config updated — slskd client rebuilt');
  },
  engine: {
    hunter: () => new AlbumHunterService(slskdRef.current, undefined, lanes),
    trackHunter: () => new TrackHunterService(slskdRef.current, { lanes }),
    downloadsDir: () => config.downloadsDir,
  },
});

const { hostname, port } = listenAddress(process.env);
Bun.serve({ hostname, port, fetch: app.fetch });
log.info({ hostname, port }, 'slskd addon listening');
