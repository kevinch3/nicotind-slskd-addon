# nicotind-slskd-addon

The **Soulseek (slskd) acquisition addon** for [NicotinD](https://github.com/kevinch3/NicotinD) —
an out-of-process, Torrentio-style HTTP addon that speaks the NicotinD **acquisition addon protocol
v1**. NicotinD core carries zero slskd code; you register this addon by URL + token and it lights up
the blended search, album-hunt, and download lanes with no core changes.

It owns the whole hunt/retry/fallback engine (skewed queries, per-track fallback across peers,
auto-retry) and delivers finished files to core over HTTP; core organizes and scans them.

## Layout

A self-contained [Bun](https://bun.com) workspace:

| Package | Purpose |
| --- | --- |
| `packages/slskd-addon` | The HTTP addon: protocol routes, hunt engine, own SQLite job ledger, slskd supervisor |
| `packages/slskd-client` | Typed client for slskd's REST API (`/api/v0/*`) |
| `packages/addon-sdk` | The published protocol SDK — v1 DTOs/schemas, hunt-query helpers, logger |

> **Transitional note:** `@nicotind/addon-sdk` is vendored here as a workspace member so the repo
> builds standalone today. Once it is published to npm, `slskd-addon`/`slskd-client` can depend on
> the published `@nicotind/addon-sdk` and drop the vendored copy — a two-line change to their
> `package.json` deps plus removing `packages/addon-sdk`.
>
> Until then, keep the vendored copy's `title-match.ts` (and its test) byte-identical to NicotinD's
> `packages/addon-sdk/src/title-match.ts` — the host skips a folder by the same rule this addon
> scopes an album job with (NicotinD#1209, #1468).

The published protocol contract lives in [`docs/addon-protocol/v1.md`](docs/addon-protocol/v1.md)
(+ generated `docs/addon-protocol/v1/schema.json`, regenerate with `bun run gen:schema`).
How failed transfers are retried, by reason, and how to read the retry ledger:
[`docs/download-retries.md`](docs/download-retries.md).

## Run

### Docker (recommended)

```bash
docker run -d --name slskd-addon \
  -p 8585:8585 \
  -v /srv/slskd-addon:/data \
  -e SLSKD_ADDON_TOKEN=<a-long-random-secret> \
  -e SLSKD_ADDON_SLSKD_URL=http://slskd:5030 \
  -e SLSKD_ADDON_SLSKD_USERNAME=<slskd-user> \
  -e SLSKD_ADDON_SLSKD_PASSWORD=<slskd-pass> \
  ghcr.io/kevinch3/nicotind-slskd-addon:edge
```

Tags: **`:edge`** is every build of `main` (what NicotinD core runs), **`:release`** is the newest
`v*` tag from now on, and `:X.Y.Z` holds one. `:latest` still follows `main` for compose files that
predate these tags, and will be dropped.

Then in NicotinD → **Extensions → Add addon**, register `http://<host>:8585` with the same token.

### Local dev

```bash
bun install
SLSKD_ADDON_TOKEN=dev SLSKD_ADDON_SLSKD_URL=http://127.0.0.1:5030 bun start
```

### Same host, no Docker

Run it as above with `SLSKD_ADDON_HOST=127.0.0.1`, so only this machine can reach it, and
register `http://127.0.0.1:8585` under **Extensions → Add a remote addon** with the same token.

### Before you connect: the Soulseek account

- **Use a dedicated Soulseek account.** The network allows one login per account: when the addon
  signs in, any other client using that account (your desktop Soulseek, Nicotine+) is
  disconnected, and the two keep kicking each other off.
- **Sharing is off by default, and that has a cost.** With no `SLSKD_ADDON_MUSIC_DIR`, nothing is
  shared back. Many peers refuse or deprioritise users who share nothing, so some downloads queue
  forever or are denied. Pointing `SLSKD_ADDON_MUSIC_DIR` at your library (read-only) shares it with
  the network: decide that deliberately, since what you share is visible to every peer.

## Configuration

| Env var | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SLSKD_ADDON_TOKEN` | **yes** | — | Bearer token core authenticates with; the addon refuses to start without it |
| `SLSKD_ADDON_SLSKD_URL` | yes | — | Base URL of the slskd instance to drive |
| `SLSKD_ADDON_SLSKD_USERNAME` / `_PASSWORD` | if slskd auth is on | — | slskd API credentials |
| `SLSKD_ADDON_SOULSEEK_USERNAME` / `_PASSWORD` | — | — | Soulseek network credentials pushed to slskd |
| `SLSKD_ADDON_PORT` | — | `8585` | HTTP listen port |
| `SLSKD_ADDON_HOST` | — | `0.0.0.0` | Listen address; `127.0.0.1` when NicotinD runs on the same host (keeps it off the LAN) |
| `SLSKD_ADDON_DB` | — | `/data/slskd-addon.sqlite` | Job-ledger SQLite path |
| `SLSKD_ADDON_DOWNLOADS_DIR` | — | `/data/downloads` | Where slskd lands transfers before HTTP delivery |
| `SLSKD_ADDON_MUSIC_DIR` | — | — | Read-only music dir to share back to Soulseek peers |

Only `GET /addon/v1/manifest` and `GET /addon/v1/health` are unauthenticated; every other route
requires the bearer token.

## Develop

```bash
bun run typecheck   # tsc --build across the workspace
bun run test        # bun test (hunt engine, replay fixtures, protocol routes)
bun run gen:schema  # regenerate the published JSON Schema from the Zod DTOs
```

CI (`.github/workflows/ci.yml`) runs typecheck + test and builds the image, publishing
`ghcr.io/kevinch3/nicotind-slskd-addon` on pushes to `main` (`:edge`) and version tags (`:release`,
`:X.Y.Z`), only once the tests pass.

## Debugging memory

Two authenticated routes look inside the running process (NicotinD#1137):

```bash
# RSS, JS heap and the 30 most numerous object types. Read it twice, minutes apart:
# rss climbing with heapSize flat means native memory; a climbing topTypes count names the culprit.
curl -s -H "Authorization: Bearer $SLSKD_ADDON_TOKEN" http://127.0.0.1:8585/addon/v1/debug/memory

# A V8 heap snapshot for Chrome DevTools' Memory tab, written beside the job ledger.
curl -s -X POST -H "Authorization: Bearer $SLSKD_ADDON_TOKEN" http://127.0.0.1:8585/addon/v1/debug/heap
```

A snapshot of a large heap is itself large, so take it while the container is well below its memory
cap: two snapshots some 30 minutes apart, compared in DevTools, show what accumulated.

Two more, for a growth that is native rather than JavaScript:

```bash
# Force a full collection and see what it gives back. A large drop means garbage the collector
# was not being asked to free (native buffers it does not count), not a leak.
curl -s -X POST -H "Authorization: Bearer $SLSKD_ADDON_TOKEN" http://127.0.0.1:8585/addon/v1/debug/gc

# Stop one background loop (transfer-poller, retry, retention), read /debug/memory twice, start it again.
curl -s -X POST -H "Authorization: Bearer $SLSKD_ADDON_TOKEN" http://127.0.0.1:8585/addon/v1/debug/pollers/transfer-poller/stop
curl -s -H "Authorization: Bearer $SLSKD_ADDON_TOKEN" http://127.0.0.1:8585/addon/v1/debug/pollers
```

A stopped loop stays stopped until it is started again or the container restarts.

## License

AGPL-3.0-only, matching NicotinD.
