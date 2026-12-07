# OpenClaw Schedule Wake

Schedule a message for an existing OpenClaw session, without using a model to run the scheduler. The target session's resulting turn can still consume model quota.

Plugin ID: `session-wakes`. Native UI: **Session Wakes**.

## Features

- Choose a session, a local delivery time, and a message. The message field opens empty and shows the configurable default message (initially `继续`) as a placeholder.
- Configure the quick-time choices in the page: relative offsets or a “next HH:MM” anchor. The next anchor resolves to the next local occurrence and shows the resolved time.
- Leave the time empty for delivery on the next scheduler check.
- Inspect pending, delivered, and failed tasks; delete any record from its row, or reuse a previous message from its row when the composer is empty.
- Use **立即触发** (Run now) to make a future pending wake due without changing its planned timestamp or creating a new wake.
- While a session has at least one pending wake, its Control UI icon shows `⏳` as a borrowed marker, and the original icon is restored when the last wake leaves the queue.
- Fired history is pruned automatically (30 days / 1000 records by default); failed records are never pruned automatically. The queue header shows GC policy, last/next run, last removed count and current counts, with a **立即清理** action.
- The same settings area lets users enable or disable automatic cleanup and edit the cleanup interval, retention days, and maximum fired records.
- The queue header also shows marker status: how many sessions currently carry the borrowed hourglass, how many are applied or detached, the last reconciliation time, and the last reconciliation error.
- Right-click a session and choose **唤醒设置** to open its scoped settings; **查看全部会话** restores the global queue.
- Dark/light styles, responsive layout, explicit loading/error states and safe text rendering.

## Install

Use a compatible OpenClaw host with native custom-plugin UI support:

This zero-dependency plugin installs directly from Git; no build or lifecycle scripts are required:

```sh
openclaw plugins install 'git:github.com/gsmainagent/openclaw-schedule-wake@main' --accept-capabilities
```

The backend entry is the authored root `index.js`. The only authoritative browser sources live in dist/control-ui/source/ because the native UI contract requires a dedicated dist subdirectory. Those are plain hand-authored JavaScript/CSS, not generated duplicates or bundled artifacts. The build command only checks syntax. Pin a full commit instead of main when reproducibility is required.

Review the plugin before accepting its `page`, `navigation`, and `action` UI capabilities. Native UI requires the host's Custom plugin UI setting and an authenticated HTTPS or trusted-loopback Control UI. Installation support depends on the host's installer; this repository is not an official-catalog or ClawHub package.

Reload the Control UI after activation. The session-menu action only navigates; opening settings never creates or deletes a wake. Native menu registration and navigation follow the host SDK rather than patching the host DOM.

## State file (v2)

All state lives in one JSON table, `session-wakes/wakes.json` under the OpenClaw state directory (`OPENCLAW_WAKES_FILE` overrides the path):

```json
{
  "version": 2,
  "wakes": [ { "id": "wake-…", "key": "agent:…", "message": "…", "status": "pending" } ],
  "markers": {
    "agent:<agent>:<surface>:<uuid>": {
      "previousIcon": "",
      "markerIcon": "⏳",
      "sessionId": "…",
      "phase": "applying",
      "detached": false,
      "attempts": 1,
      "lastError": "",
      "updatedAt": "2026-01-01T00:00:00.000Z"
    }
  },
  "settings": {
    "defaultMessage": "继续",
    "quickTimes": [
      { "id": "relative-30m", "label": "+30 分钟", "kind": "relative", "amount": 30, "unit": "minute" },
      { "id": "clock-09", "label": "下一个 09:00", "kind": "clock", "time": "09:00" }
    ],
    "gc": {
      "enabled": true,
      "intervalHours": 24,
      "retentionDays": 30,
      "maxTerminal": 1000
    }
  },
  "gc": {
    "lastRunAt": "2026-01-01T00:00:00.000Z",
    "lastRemoved": 12,
    "lastError": ""
  }
}
```

- A legacy bare-array `wakes.json` is still read as `{ version: 2, wakes: <array>, markers: {} }` with default settings and an empty GC record; the first write upgrades it in place.
- `version: 2` with an array `wakes` is accepted; missing `markers`, `settings`, or `gc` fields fall back to `{}` or their defaults.
- Any other shape or unknown `version` is an error. The plugin refuses to read it and never overwrites it with an empty queue.
- Every mutation is a synchronous read-modify-write followed by a temp-file + rename, so a wake created while an icon patch is in flight is preserved and wake writes never drop markers.
- Downgrading to an older plugin build is not supported once the file is v2. Back up (or export) `wakes.json` before switching builds.

## Session icon marker (icon borrowing)

A session with at least one `pending` wake (including one promoted by **立即触发**) is marked in the Control UI so the queue is visible from the session list.

- Only the icon is borrowed. The plugin reads the session entry, stores `previousIcon`, then calls `sessions.patch` with `icon: "⏳"` and `expectedSessionId`. Nothing else on the session is changed, and the patch does not touch the session's `updatedAt`.
- `SESSION_WAKES_MARKER_ICON` changes the marker glyph; it defaults to `⏳`.
- One marker per session. Additional pending wakes for the same session reuse it and never patch twice.
- The marker is a temporary ledger entry and exists only while a wake is pending. When the last pending wake ends and the icon was restored successfully, the `markers[key]` record is deleted immediately.
- The original icon is restored exactly, including the empty string (which clears the icon).
- If the user changes the session icon while a wake is pending, the marker is marked `detached`: the plugin never overwrites or restores the icon again, and only deletes its own record.
- If no marker record exists but the current icon already equals the marker glyph, no record is created: the plugin cannot distinguish the user's icon from an orphaned marker, so it leaves it alone.
- If the target session no longer exists (deleted or archived away), the next reconcile drops the marker record without patching an icon.
- Known cost: if the state file loses its `markers` table (manual edit, restore from an old backup) while wakes are pending, a `⏳` can be left behind on the session. This is why the state file must be treated as one table.
- `SESSION_WAKES_MARK_ICON=0` stops new borrows. An existing borrowed marker is still restored (one `sessions.patch`) and its record removed; no new marker records are written.
- `sessions.patch` requires the `operator.write` scope. If the runtime session-entry API is unavailable, the plugin logs one warning and skips marking; wake delivery is unaffected.
- Marker patching is reconciled serially and debounced from create/delete/run-now, from state changes, and on service start. A marker failure never blocks or fails a wake delivery, and a wake failure never blocks marker reconciliation.

## Retention and wake GC

Only `fired` records are collected automatically:

- `SESSION_WAKES_RETENTION_DAYS` (default `30`, `0` disables the time rule): a fired record is pruned when its terminal time is older than the window. The terminal time is the first parseable of `firedAt`, `waitedAt`, `lastAttemptAt`, `createdAt`.
- `SESSION_WAKES_MAX_TERMINAL` (default `1000`, `0` disables the count rule): beyond the cap, the oldest fired records are dropped first, keeping the newest terminal records.
- `failed` records are never pruned automatically; they stay until deleted with the per-row delete button in the UI.
- `pending` records are never pruned.
- Pruning runs once at service start and then on the existing 10-second tick at most once per `SESSION_WAKES_GC_INTERVAL_HOURS` (default `24`, `0` disables periodic pruning). No extra timer is created.
- Pruning uses the same atomic state mutation as everything else and never touches markers.

If the single state table grows unexpectedly large (for example many failed records awaiting manual deletion), open an issue; we will consider migrating marker/wake state to plugin session extensions.

## Build and test

There are no build dependencies:

```sh
npm run build
npm test
```

The backend suite drives the real plugin entry against an isolated temp state file and a fake local CLI that distinguishes `sessions.send`, `sessions.patch`, and `agent.wait`. It covers state migration and refusal, settings validation and default-message fallback, concurrent create/delete during delivery, icon marking, detach and restore, marker convergence after restart, marker status, editable GC settings, GC status and manual cleanup, and every GC rule.

Browser regression tests use an isolated synthetic host, not real conversations or a real Gateway:

```sh
PLAYWRIGHT_MODULE_PATH=/YOUR-PLAYWRIGHT-ENTRY-HERE CHROME_BIN=/YOUR-CHROME-BINARY-HERE SW_UI_ARTIFACT_DIR=/YOUR-ARTIFACT-DIRECTORY-HERE npm run ui:test
```

Supply an installed `playwright-core` module and a compatible Chrome executable. Put artifacts outside this source directory. The tests exercise computed styles, dark/light and narrow layouts, queue interactions, navigation targeting and disposal. They are not proof of real-host menu interaction.

`npm pack` builds an allowlisted archive. It excludes lab configuration, credentials, real test records, local state, dependencies and screenshots. Only the authored UI source files are tracked under dist/control-ui/source/; other generated outputs are ignored.

## Runtime and permissions

- Backend methods: `sessionwakes.wakes.list`, `sessionwakes.settings.get`, `sessionwakes.gc.status`, and `sessionwakes.markers.status` (`operator.read`); `sessionwakes.wakes.create`, `.delete`, `.runNow`, `sessionwakes.settings.set`, and `sessionwakes.gc.run` (`operator.write`).
- State defaults to the current user's OpenClaw state directory under `session-wakes/wakes.json`. Override `OPENCLAW_WAKES_FILE` to choose a separate state file.
- The injector resolves the installed OpenClaw CLI; `OPENCLAW_DIST_INDEX` can override its entry module. Do not point it at an untrusted program.
- Checks run every 10 seconds. Past timestamps become due on the next check; timing is not exact to the second.
- Run now persists the request before attempting delivery. If the injector is busy or stopped, it picks up the request on a subsequent scheduler check.
- Only an unaccepted send is retried, at most three times. Once the gateway accepts a wake, its turn is never re-injected; the stable `idempotencyKey` also protects transport retries from running the turn twice.
- After acceptance the plugin waits (`SESSION_WAKES_WAIT_MS`, default 120000 ms) for the turn outcome. A turn that ends in `error` moves the wake to `failed` with `retryable: false`; `ok`, `timeout`, and `pending` all stay `fired`. Errors that happen later, outside the wake turn, do not affect the record.
- Failed or ambiguous CLI replies may be retried. Delivery is not guaranteed exactly-once; do not use this plugin for irreversible commands.
- Deleting a record cannot retract a message whose delivery is already in flight. Malformed state is surfaced rather than overwritten with an empty queue.
- The service clears its timer on stop/abort. Runtime state stays outside the plugin package and must not be checked into Git.

Environment variables: `OPENCLAW_WAKES_FILE`, `OPENCLAW_DIST_INDEX`, `SESSION_WAKES_WAIT_MS`, `SESSION_WAKES_MARK_ICON`, `SESSION_WAKES_MARKER_ICON`, `SESSION_WAKES_RETENTION_DAYS`, `SESSION_WAKES_MAX_TERMINAL`, `SESSION_WAKES_GC_INTERVAL_HOURS`.

The backend uses the raw plugin-entry contract. The build deliberately does not claim to pass the separate native tool/feature-authoring metadata builder.

## License

No open-source license has been granted (`UNLICENSED`). Public repository visibility does not grant additional reuse rights.
