import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const key = "agent:test:webchat:YOUR-SESSION-HERE";
const sourceFile = fileURLToPath(new URL("../index.js", import.meta.url));
const iso = (ms) => new Date(ms).toISOString();

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; }
}

async function harness(run, options = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "schedule-wake-test-"));
  const state = path.join(dir, "wakes.json"), cli = path.join(dir, "cli.mjs");
  const entryFile = path.join(dir, "session-entry.json"), patchLog = path.join(dir, "patches.log");
  const previous = { state: process.env.OPENCLAW_WAKES_FILE, cli: process.env.OPENCLAW_DIST_INDEX, env: {} };
  for (const name of Object.keys(options.env || {})) previous.env[name] = process.env[name];
  const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
  const timers = new Map(); let serial = 0, service;
  process.env.OPENCLAW_WAKES_FILE = state; process.env.OPENCLAW_DIST_INDEX = cli;
  for (const [name, value] of Object.entries(options.env || {})) process.env[name] = String(value);
  writeFileSync(entryFile, JSON.stringify(options.entry || { sessionId: "YOUR-SESSION-ID-HERE", icon: "" }));
  // The fake CLI distinguishes sessions.send from sessions.patch; a patch
  // mutates the same entry document the fake runtime hands back.
  const cliSource = [
    'import { readFileSync, writeFileSync, appendFileSync } from "node:fs";',
    'const method = process.argv[4];',
    'const params = process.argv[6] ? JSON.parse(process.argv[6]) : {};',
    'if (method === "sessions.patch") {',
    '  appendFileSync(' + JSON.stringify(patchLog) + ', JSON.stringify(params) + "|");',
    '  const entry = JSON.parse(readFileSync(' + JSON.stringify(entryFile) + ', "utf8"));',
    '  if (params.expectedSessionId && entry.sessionId && params.expectedSessionId !== entry.sessionId) {',
    '    console.log(JSON.stringify({ status: "error", error: "session changed" }));',
    '    process.exitCode = 1;',
    '  } else {',
    '    entry.icon = params.icon;',
    '    writeFileSync(' + JSON.stringify(entryFile) + ', JSON.stringify(entry));',
    '    console.log(JSON.stringify({ ok: true, status: "patched" }));',
    '  }',
    '} else if (method === "agent.wait") {',
    '  console.log(JSON.stringify({ status: "ok" }));',
    '} else {',
    '  console.log(JSON.stringify({ status: "started", runId: "YOUR-RUN-ID-HERE" }));',
    '}',
  ].join("\n");
  writeFileSync(cli, cliSource);
  globalThis.setInterval = (fn, ms) => { const id = ++serial; timers.set(id, { fn, ms }); return id; };
  globalThis.clearInterval = (id) => timers.delete(id);
  const runtime = options.marker
    ? { agent: { session: { async getSessionEntryAsync() { return readJson(entryFile, null); } } } }
    : (options.runtime || {});
  try {
    const original = readFileSync(sourceFile, "utf8");
    const sdk = 'import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";';
    assert.equal(original.split(sdk).length - 1, 1);
    const code = original.replace(sdk, "const definePluginEntry = (entry) => entry;");
    const module = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64") + "#" + randomUUID());
    const methods = new Map();
    const logger = { info() {}, warn() {} };
    module.default.register({ logger, runtime, registerGatewayMethod(name, fn, policy) { methods.set(name, { fn, policy }); }, registerService(s) { service = s; }, session: { controls: { registerControlUiDescriptor() {} } } });
    const call = (method, params = {}) => methods.get("sessionwakes.wakes." + method).fn({ params });
    const callMethod = (name, params = {}) => methods.get("sessionwakes." + name).fn({ params });
    const controller = new AbortController();
    const h = { state, cli, entryFile, patchLog, methods, timers, service, controller, call, callMethod, defaultCli: cliSource,
      create: (params = {}) => call("create", { key, ...params }),
      settings: () => callMethod("settings.get"),
      setSettings: (settings) => callMethod("settings.set", { settings }),
      gcStatus: () => callMethod("gc.status"),
      gcRun: () => callMethod("gc.run"),
      markerStatus: () => callMethod("markers.status"),
      read: () => {
        const parsed = readJson(state, null);
        if (Array.isArray(parsed)) return { version: 2, wakes: parsed, markers: {} };
        return parsed || { version: 2, wakes: [], markers: {} };
      },
      entry: () => readJson(entryFile, null),
      setEntry: (value) => writeFileSync(entryFile, JSON.stringify(value)),
      patches: () => {
        try { return readFileSync(patchLog, "utf8").split("|").filter(Boolean).map((line) => JSON.parse(line)); }
        catch { return []; }
      },
      start: () => service.start({ logger, signal: controller.signal }),
      tick: () => [...timers.values()][0].fn(),
    };
    await run(h);
  } finally {
    service?.stop(); globalThis.setInterval = realSet; globalThis.clearInterval = realClear;
    if (previous.state === undefined) delete process.env.OPENCLAW_WAKES_FILE; else process.env.OPENCLAW_WAKES_FILE = previous.state;
    if (previous.cli === undefined) delete process.env.OPENCLAW_DIST_INDEX; else process.env.OPENCLAW_DIST_INDEX = previous.cli;
    for (const [name, value] of Object.entries(previous.env)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true }); // Only files created by this isolated test.
  }
}

test("read is read-only; create/delete require write scope", () => harness(async h => {
  assert.equal(h.methods.get("sessionwakes.wakes.list").policy.scope, "operator.read");
  for (const name of ["create", "delete", "runNow"]) assert.equal(h.methods.get("sessionwakes.wakes." + name).policy.scope, "operator.write");
  assert.deepEqual(await h.call("list"), { wakes: [] });
  const { wake } = await h.create(); assert.equal(wake.key, key); assert.equal(wake.message, "继续");
  assert.equal(wake.deliverAt, null); assert.equal(wake.status, "pending");
  await assert.rejects(h.create({ key: "not-a-session" }));
  await assert.rejects(h.create({ deliverAt: "bad-time" }));
  assert.equal(h.read().wakes.length, 1);
  assert.deepEqual(await h.call("delete", { id: wake.id }), { removed: true });
  assert.deepEqual(await h.call("delete", { id: wake.id }), { removed: false });
}));

test("settings are scoped, validated, and drive the empty-message fallback", () => harness(async h => {
  assert.equal(h.methods.get("sessionwakes.settings.get").policy.scope, "operator.read");
  assert.equal(h.methods.get("sessionwakes.settings.set").policy.scope, "operator.write");
  const initial = await h.settings();
  assert.equal(initial.settings.defaultMessage, "继续");
  assert.equal(initial.settings.quickTimes.length, 4);

  const custom = {
    defaultMessage: "YOUR-DEFAULT-MESSAGE-HERE",
    quickTimes: [{ id: "next-9", label: "下一个 09:00", kind: "clock", time: "09:00" }],
    gc: { enabled: false, intervalHours: 12, retentionDays: 7, maxTerminal: 50 },
  };
  assert.deepEqual((await h.setSettings(custom)).settings, custom);
  assert.deepEqual(h.read().settings, custom);
  const gc = await h.gcStatus();
  assert.equal(gc.gc.enabled, false);
  assert.equal(gc.gc.intervalHours, 12);
  assert.equal(gc.gc.retentionDays, 7);
  assert.equal(gc.gc.maxTerminal, 50);

  const { wake } = await h.create({ message: "" });
  assert.equal(wake.message, custom.defaultMessage);
  const { wake: whitespace } = await h.create({ message: "   " });
  assert.equal(whitespace.message, custom.defaultMessage);

  await assert.rejects(h.setSettings({ defaultMessage: "", quickTimes: [] }), /defaultMessage/);
  await assert.rejects(
    h.setSettings({ defaultMessage: "x", quickTimes: [{ id: "bad", label: "bad", kind: "clock", time: "24:00" }] }),
    /invalid/,
  );
  await assert.rejects(
    h.setSettings({ defaultMessage: "x", quickTimes: [custom.quickTimes[0], custom.quickTimes[0]] }),
    /duplicate/,
  );
  await assert.rejects(
    h.setSettings({ defaultMessage: "x", quickTimes: [], gc: { enabled: true, intervalHours: 0, retentionDays: 7, maxTerminal: 50 } }),
    /intervalHours/,
  );
  await assert.rejects(
    h.setSettings({ defaultMessage: "x", quickTimes: [], gc: { enabled: true, intervalHours: 24, retentionDays: -1, maxTerminal: 50 } }),
    /retentionDays/,
  );
}));

test("GC status reports counts and manual cleanup removes only fired wakes", () => harness(async h => {
  assert.equal(h.methods.get("sessionwakes.gc.status").policy.scope, "operator.read");
  assert.equal(h.methods.get("sessionwakes.gc.run").policy.scope, "operator.write");
  const now = Date.now();
  const old = new Date(now - 40 * 86400000).toISOString();
  const recent = new Date(now - 86400000).toISOString();
  const future = new Date(now + 3600000).toISOString();
  writeFileSync(h.state, JSON.stringify({
    version: 2,
    markers: {},
    settings: { defaultMessage: "继续", quickTimes: [] },
    wakes: [
      { id: "old-fired", key, message: "", deliverAt: null, status: "fired", attempts: 1, firedAt: old, createdAt: old },
      { id: "recent-fired", key, message: "", deliverAt: null, status: "fired", attempts: 1, firedAt: recent, createdAt: recent },
      { id: "pending", key, message: "", deliverAt: future, status: "pending", attempts: 0, createdAt: recent },
      { id: "failed", key, message: "", deliverAt: future, status: "failed", attempts: 3, createdAt: recent, lastError: "x" },
    ],
  }));

  const before = await h.gcStatus();
  assert.equal(before.gc.enabled, true);
  assert.equal(before.gc.retentionDays, 30);
  assert.equal(before.gc.maxTerminal, 1000);
  assert.deepEqual(before.gc.counts, { pending: 1, fired: 2, failed: 1, total: 4 });

  const result = await h.gcRun();
  assert.equal(result.removed, 1);
  assert.equal(result.gc.lastRemoved, 1);
  assert.deepEqual(result.gc.counts, { pending: 1, fired: 1, failed: 1, total: 3 });
  assert.equal(typeof result.gc.lastRunAt, "string");
  assert.equal(h.read().wakes.some((wake) => wake.id === "old-fired"), false);
  assert.equal(h.read().wakes.some((wake) => wake.id === "recent-fired"), true);
  assert.equal(h.read().wakes.some((wake) => wake.id === "pending"), true);
  assert.equal(h.read().wakes.some((wake) => wake.id === "failed"), true);
}));

test("GC status reports disabled and startup leaves history intact", () => harness(async h => {
  const now = Date.now();
  const old = new Date(now - 40 * 86400000).toISOString();
  writeFileSync(h.state, JSON.stringify({
    version: 2,
    markers: {},
    settings: { defaultMessage: "继续", quickTimes: [] },
    wakes: [{ id: "old-fired", key, message: "", deliverAt: null, status: "fired", attempts: 1, firedAt: old, createdAt: old }],
  }));
  const status = await h.gcStatus();
  assert.equal(status.gc.enabled, false);
  assert.equal(status.gc.nextRunAt, null);
  h.start();
  await h.tick();
  assert.equal(h.read().wakes.length, 1, "disabled GC must not prune at startup");
}, { env: { SESSION_WAKES_GC_INTERVAL_HOURS: "0" } }));

test("saved GC settings override environment defaults", () => harness(async h => {
  const now = Date.now();
  const old = new Date(now - 40 * 86400000).toISOString();
  writeFileSync(h.state, JSON.stringify({
    version: 2,
    markers: {},
    settings: {
      defaultMessage: "继续",
      quickTimes: [],
      gc: { enabled: false, intervalHours: 12, retentionDays: 0, maxTerminal: 0 },
    },
    wakes: [{ id: "old-fired", key, message: "", deliverAt: null, status: "fired", attempts: 1, firedAt: old, createdAt: old }],
  }));
  const before = await h.gcStatus();
  assert.equal(before.gc.enabled, false);
  assert.equal(before.gc.retentionDays, 0);
  assert.equal((await h.gcRun()).removed, 0);

  await h.setSettings({
    defaultMessage: "继续",
    quickTimes: [],
    gc: { enabled: true, intervalHours: 12, retentionDays: 7, maxTerminal: 100 },
  });
  const after = await h.gcStatus();
  assert.equal(after.gc.enabled, true);
  assert.equal(after.gc.intervalHours, 12);
  assert.equal(after.gc.retentionDays, 7);
  assert.equal((await h.gcRun()).removed, 1);
}));

test("marker status reports marked sessions and last reconciliation", () => harness(async h => {
  assert.equal(h.methods.get("sessionwakes.markers.status").policy.scope, "operator.read");
  const empty = await h.markerStatus();
  assert.equal(empty.status.marked, 0);
  assert.equal(empty.status.lastReconcileAt, null);

  const { wake } = await h.create();
  await h.service.whenIdle();
  const active = await h.markerStatus();
  assert.equal(active.status.marked, 1);
  assert.equal(active.status.applied, 1);
  assert.equal(active.status.detached, 0);
  assert.equal(typeof active.status.lastReconcileAt, "string");
  assert.equal(active.status.lastError, "");

  await h.call("delete", { id: wake.id });
  await h.service.whenIdle();
  const cleared = await h.markerStatus();
  assert.equal(cleared.status.marked, 0);
}, { marker: true }));

test("start, stop and abort clean up the timer", () => harness(async h => {
  h.start(); assert.equal(h.timers.size, 1); assert.equal([...h.timers.values()][0].ms, 10000);
  h.start(); assert.equal(h.timers.size, 1);
  h.service.stop(); assert.equal(h.timers.size, 0);
  h.start(); h.controller.abort(); assert.equal(h.timers.size, 0);
  h.start(); assert.equal(h.timers.size, 0, "already-aborted lifetime cannot start polling");
}));

test("due wake is delivered once through a fake local CLI; future wake is retained", () => harness(async h => {
  const { wake } = await h.create();
  const { wake: future } = await h.create({ deliverAt: new Date(Date.now() + 3600000).toISOString() });
  h.start(); await h.tick(); await h.tick();
  const result = h.read().wakes.find(w => w.id === wake.id); assert.equal(result.status, "fired"); assert.equal(result.attempts, 1);
  assert.equal(h.read().wakes.find(w => w.id === future.id).attempts, 0);
}));

test("attempt cap persists failure without launching another delivery", () => harness(async h => {
  const { wake } = await h.create(); const list = h.read().wakes; list[0].attempts = 3; writeFileSync(h.state, JSON.stringify(list));
  h.start(); await h.tick(); const result = h.read().wakes.find(w => w.id === wake.id);
  assert.equal(result.status, "failed"); assert.equal(result.attempts, 3); assert.match(result.lastError, /max attempts/);
}));

test("delivery result preserves concurrent creation and does not resurrect deletion", () => harness(async h => {
  writeFileSync(h.cli, 'setTimeout(() => console.log(JSON.stringify({status:"started",runId:"YOUR-RUN-ID-HERE"})), 100);');
  const { wake } = await h.create(); h.start(); const delivery = h.tick();
  const { wake: future } = await h.create({ message: "YOUR-NEW-MESSAGE-HERE", deliverAt: new Date(Date.now() + 3600000).toISOString() });
  await h.call("delete", { id: wake.id }); await delivery;
  assert.deepEqual(h.read().wakes.map(w => w.id), [future.id]);
}));

test("malformed or unknown-version state is surfaced and never overwritten", () => harness(async h => {
  const invalidStates = ["not-json", "{}", '{"version":3,"wakes":[]}', '{"version":2,"wakes":{}}'];
  for (const invalid of invalidStates) {
    writeFileSync(h.state, invalid); await assert.rejects(h.call("list")); await assert.rejects(h.create());
    assert.equal(readFileSync(h.state, "utf8"), invalid);
  }
}));

test("legacy array state stays readable and upgrades to v2 on the first write", () => harness(async h => {
  const legacy = [{ id: "legacy-1", key, message: "old", deliverAt: null, status: "pending", attempts: 0, createdAt: iso(Date.now()) }];
  writeFileSync(h.state, JSON.stringify(legacy));
  assert.deepEqual((await h.call("list")).wakes.map(w => w.id), ["legacy-1"]);
  await h.create();
  const doc = JSON.parse(readFileSync(h.state, "utf8"));
  assert.equal(doc.version, 2);
  assert.equal(doc.wakes.length, 2);
  assert.equal(doc.wakes[0].id, "legacy-1");
  assert.deepEqual(doc.markers, {});
}));

test("failed fake CLI replies retry at most three times", () => harness(async h => {
  writeFileSync(h.cli, 'console.log(JSON.stringify({status:"error"})); process.exitCode=1;');
  await h.create(); h.start();
  for (let i = 1; i <= 3; i++) { await h.tick(); assert.equal(h.read().wakes[0].attempts, i); }
  assert.equal(h.read().wakes[0].status, "failed"); await h.tick(); assert.equal(h.read().wakes[0].attempts, 3);
}));

test("turn error right after delivery marks a non-retryable failure", () => harness(async h => {
  writeFileSync(h.cli, [
    'const method = process.argv[4];',
    'if (method === "agent.wait") { console.log(JSON.stringify({ status: "error", error: "provider down" })); process.exit(0); }',
    'console.log(JSON.stringify({ status: "started", runId: "YOUR-RUN-ID-HERE" }));'
  ].join("\n"));
  await h.create(); h.start(); await h.tick(); await h.service.whenIdle();
  const result = h.read().wakes[0];
  assert.equal(result.status, "failed");
  assert.equal(result.retryable, false);
  assert.match(result.lastError, /provider down/);
  await h.tick(); assert.equal(h.read().wakes[0].attempts, 1, "accepted send must never be re-injected");
}));

test("completed or timed-out turn stays delivered", () => harness(async h => {
  for (const wait of [{ status: "ok" }, { status: "timeout" }, { status: "pending" }]) {
    const script = [
      'const method = process.argv[4];',
      'if (method === "agent.wait") { console.log(JSON.stringify(' + JSON.stringify(wait) + ')); process.exit(0); }',
      'console.log(JSON.stringify({ status: "started", runId: "YOUR-RUN-ID-HERE" }));'
    ].join("\n");
    writeFileSync(h.cli, script);
    await h.create(); h.start(); await h.tick(); await h.service.whenIdle();
    const result = h.read().wakes.find(w => w.status !== "pending");
    assert.equal(result.status, "fired");
    assert.equal(result.lastError, "");
    assert.equal(result.runId, "YOUR-RUN-ID-HERE");
    h.service.stop();
  }
}));

test("Run now preserves identity and schedule and races safely with polling", () => harness(async h => {
  const deliverAt = new Date(Date.now() + 3600000).toISOString();
  const { wake } = await h.create({ deliverAt });
  const log = h.cli + ".log";
  writeFileSync(h.cli, 'import { appendFileSync } from "node:fs"; appendFileSync(' + JSON.stringify(log) + ', process.argv[6]); console.log(JSON.stringify({status:"accepted"}));');
  h.start();
  const click = h.call("runNow", { id: wake.id });
  const poll = h.tick();
  assert.deepEqual(await h.call("runNow", { id: wake.id }), { queued: false });
  assert.equal((await click).queued, true);
  await poll;
  await h.service.whenIdle();
  await h.tick();
  assert.deepEqual(JSON.parse(readFileSync(log, "utf8")), { key, message: wake.message, idempotencyKey: wake.id });
  assert.equal(h.read().wakes[0].deliverAt, deliverAt);
  assert.equal(h.read().wakes[0].status, "fired");
  assert.equal(h.read().wakes[0].attempts, 1);
}));

test("Run now rejects ineligible wakes; a stopped injector preserves the request", () => harness(async h => {
  const deliverAt = new Date(Date.now() + 3600000).toISOString();
  const { wake } = await h.create({ deliverAt });
  const { wake: deleted } = await h.create({ deliverAt });
  await h.call("delete", { id: deleted.id });
  const original = [wake, { ...wake, id: "due", deliverAt: null }, { ...wake, id: "exhausted", attempts: 3 },
    ...["cancelled", "fired", "failed"].map(status => ({ ...wake, id: status, status }))];
  writeFileSync(h.state, JSON.stringify(original));
  await assert.rejects(h.call("runNow", {}), /wake id required/);
  for (const id of [deleted.id, ...original.slice(1).map(w => w.id)]) {
    assert.deepEqual(await h.call("runNow", { id }), { queued: false });
  }
  assert.deepEqual(h.read().wakes, original);
  const result = await h.call("runNow", { id: wake.id });
  assert.equal(result.queued, true);
  assert.deepEqual(h.read().wakes[0], { ...wake, runNowAt: result.wake.runNowAt });
  h.start(); await h.tick(); await h.service.whenIdle();
  assert.equal(h.read().wakes[0].status, "fired");
}));

test("a pending wake borrows the session icon once and restores it after the last wake", () => harness(async h => {
  const first = (await h.create({ message: "one" })).wake;
  await h.service.whenIdle();
  assert.equal(h.entry().icon, "⏳");
  const marker = h.read().markers[key];
  assert.equal(marker.previousIcon, "");
  assert.equal(marker.markerIcon, "⏳");
  assert.equal(marker.phase, "applied");
  assert.equal(marker.sessionId, "YOUR-SESSION-ID-HERE");
  assert.equal(h.patches().length, 1);
  assert.deepEqual(h.patches()[0], { key, icon: "⏳", expectedSessionId: "YOUR-SESSION-ID-HERE" });

  const second = (await h.create({ message: "two" })).wake;
  await h.service.whenIdle();
  assert.equal(h.patches().length, 1, "a second pending wake reuses the existing marker");

  await h.call("delete", { id: first.id });
  await h.service.whenIdle();
  assert.equal(h.entry().icon, "⏳", "the icon stays while another wake is pending");
  assert.equal(h.read().markers[key].phase, "applied");

  await h.call("delete", { id: second.id });
  await h.service.whenIdle();
  assert.equal(h.entry().icon, "")
  assert.deepEqual(h.read().markers, {});
  assert.deepEqual(h.patches().at(-1), { key, icon: "", expectedSessionId: "YOUR-SESSION-ID-HERE" });
}, { marker: true }));

test("the previous non-empty icon is restored exactly", () => harness(async h => {
  const { wake } = await h.create();
  await h.service.whenIdle();
  assert.equal(h.entry().icon, "⏳");
  assert.equal(h.read().markers[key].previousIcon, "🦀");
  await h.call("delete", { id: wake.id });
  await h.service.whenIdle();
  assert.equal(h.entry().icon, "🦀");
  assert.deepEqual(h.read().markers, {});
}, { marker: true, entry: { sessionId: "YOUR-SESSION-ID-HERE", icon: "🦀" } }));

test("a user icon change detaches the marker and is never reverted", () => harness(async h => {
  const first = (await h.create()).wake;
  await h.service.whenIdle();
  assert.equal(h.entry().icon, "⏳");
  h.setEntry({ sessionId: "YOUR-SESSION-ID-HERE", icon: "🐙" });
  const second = (await h.create()).wake;
  await h.service.whenIdle();
  assert.equal(h.read().markers[key].detached, true);
  assert.equal(h.entry().icon, "🐙");
  const before = h.patches().length;
  await h.call("delete", { id: first.id });
  await h.call("delete", { id: second.id });
  await h.service.whenIdle();
  assert.equal(h.entry().icon, "🐙", "detached markers never overwrite the user icon");
  assert.deepEqual(h.read().markers, {});
  assert.equal(h.patches().length, before, "detached cleanup must not patch the icon");
}, { marker: true }));

test("an icon that already matches the marker is never claimed", () => harness(async h => {
  const { wake } = await h.create();
  await h.service.whenIdle();
  assert.equal(h.entry().icon, "⏳");
  assert.deepEqual(h.read().markers, {});
  assert.equal(h.patches().length, 0);
  await h.call("delete", { id: wake.id });
  await h.service.whenIdle();
  assert.equal(h.entry().icon, "⏳");
}, { marker: true, entry: { sessionId: "YOUR-SESSION-ID-HERE", icon: "⏳" } }));

test("delivery and failure updates keep the marker table intact", () => harness(async h => {
  const due = (await h.create()).wake;
  const future = (await h.create({ deliverAt: new Date(Date.now() + 3600000).toISOString() })).wake;
  h.start(); await h.tick(); await h.service.whenIdle();
  assert.equal(h.read().wakes.find(w => w.id === due.id).status, "fired");
  assert.equal(h.read().wakes.find(w => w.id === future.id).status, "pending");
  assert.equal(h.read().markers[key].phase, "applied");
  assert.equal(h.entry().icon, "⏳");
}, { marker: true }));

test("a failed wake keeps the session marker while another wake is pending", () => harness(async h => {
  const doomed = (await h.create()).wake;
  await h.create({ deliverAt: new Date(Date.now() + 3600000).toISOString() });
  await h.service.whenIdle();
  const doc = h.read();
  doc.wakes.find(w => w.id === doomed.id).attempts = 3;
  writeFileSync(h.state, JSON.stringify(doc));
  h.start(); await h.tick(); await h.service.whenIdle();
  assert.equal(h.read().wakes.find(w => w.id === doomed.id).status, "failed");
  assert.equal(h.read().markers[key].phase, "applied");
  assert.equal(h.entry().icon, "⏳");
}, { marker: true }));

test("an interrupted applying marker converges on restart", () => harness(async h => {
  writeFileSync(h.state, JSON.stringify({
    version: 2,
    wakes: [{ id: "w1", key, message: "m", deliverAt: null, status: "pending", attempts: 0, createdAt: iso(Date.now()) }],
    markers: { [key]: { previousIcon: "", markerIcon: "⏳", sessionId: "YOUR-SESSION-ID-HERE", phase: "applying", detached: false, attempts: 0, lastError: "", updatedAt: iso(Date.now()) } },
  }));
  h.start();
  await h.service.whenIdle();
  assert.equal(h.read().markers[key].phase, "applied");
  assert.equal(h.entry().icon, "⏳");
  assert.equal(h.patches().length, 1);
}, { marker: true }));

test("a marker without pending wakes is cleared and the icon restored on start", () => harness(async h => {
  writeFileSync(h.state, JSON.stringify({
    version: 2,
    wakes: [],
    markers: { [key]: { previousIcon: "🦀", markerIcon: "⏳", sessionId: "YOUR-SESSION-ID-HERE", phase: "applied", detached: false, attempts: 1, lastError: "", updatedAt: iso(Date.now()) } },
  }));
  h.setEntry({ sessionId: "YOUR-SESSION-ID-HERE", icon: "⏳" });
  h.start();
  await h.service.whenIdle();
  assert.equal(h.entry().icon, "🦀");
  assert.deepEqual(h.read().markers, {});
}, { marker: true, entry: { sessionId: "YOUR-SESSION-ID-HERE", icon: "🦀" } }));

test("a failed icon patch is retried from the applying record", () => harness(async h => {
  writeFileSync(h.cli, 'console.log(JSON.stringify({ status: "error", error: "forbidden" })); process.exitCode = 1;');
  await h.create();
  await h.service.whenIdle();
  const marker = h.read().markers[key];
  assert.equal(marker.phase, "applying");
  assert.ok(marker.attempts >= 1);
  assert.match(marker.lastError, /forbidden/);
  assert.equal(h.entry().icon, "");
  writeFileSync(h.cli, h.defaultCli);
  await h.create();
  await h.service.whenIdle();
  assert.equal(h.read().markers[key].phase, "applied");
  assert.equal(h.entry().icon, "⏳");
}, { marker: true }));

test("SESSION_WAKES_MARK_ICON=0 performs no icon patch", () => harness(async h => {
  const { wake } = await h.create();
  await h.service.whenIdle();
  h.start(); await h.tick(); await h.service.whenIdle();
  assert.equal(h.patches().length, 0);
  assert.deepEqual(h.read().markers, {});
  assert.equal(h.entry().icon, "");
  assert.equal(h.read().wakes.find(w => w.id === wake.id).status, "fired");
}, { marker: true, env: { SESSION_WAKES_MARK_ICON: "0" } }));

test("disabling marking still restores an existing borrowed icon", () => harness(async h => {
  writeFileSync(h.state, JSON.stringify({
    version: 2,
    wakes: [],
    markers: { [key]: { previousIcon: "🦀", markerIcon: "⏳", sessionId: "YOUR-SESSION-ID-HERE", phase: "applied", detached: false, attempts: 1, lastError: "", updatedAt: iso(Date.now()) } },
  }));
  h.start(); await h.service.whenIdle();
  assert.equal(h.entry().icon, "🦀");
  assert.deepEqual(h.read().markers, {});
  assert.deepEqual(h.patches().at(-1), { key, icon: "🦀", expectedSessionId: "YOUR-SESSION-ID-HERE" });
}, { marker: true, entry: { sessionId: "YOUR-SESSION-ID-HERE", icon: "⏳" }, env: { SESSION_WAKES_MARK_ICON: "0" } }));

test("GC prunes fired wakes older than the retention window and nothing else", () => harness(async h => {
  const now = Date.now();
  const old = iso(now - 40 * 86400000), fresh = iso(now - 1000);
  writeFileSync(h.state, JSON.stringify([
    { id: "old-fired", key, message: "m", status: "fired", firedAt: old, createdAt: old },
    { id: "fresh-fired", key, message: "m", status: "fired", firedAt: fresh, createdAt: fresh },
    { id: "old-failed", key, message: "m", status: "failed", waitedAt: old, createdAt: old },
    { id: "old-pending", key, message: "m", status: "pending", deliverAt: null, createdAt: old },
  ]));
  h.start();
  assert.equal(h.timers.size, 1, "GC must not add a second timer");
  assert.deepEqual(h.read().wakes.map(w => w.id).sort(), ["fresh-fired", "old-failed", "old-pending"]);
}));

test("GC keeps only the newest fired records up to the configured cap", () => harness(async h => {
  const now = Date.now();
  const wakes = [];
  for (let i = 0; i < 5; i++) wakes.push({ id: "fired-" + i, key, message: "m", status: "fired", firedAt: iso(now - (5 - i) * 1000), createdAt: iso(now) });
  wakes.push({ id: "failed-1", key, message: "m", status: "failed", waitedAt: iso(now - 9000), createdAt: iso(now) });
  writeFileSync(h.state, JSON.stringify(wakes));
  h.start();
  assert.deepEqual(h.read().wakes.map(w => w.id).sort(), ["failed-1", "fired-2", "fired-3", "fired-4"]);
}, { env: { SESSION_WAKES_MAX_TERMINAL: "3", SESSION_WAKES_RETENTION_DAYS: "0" } }));

test("retention days and the terminal cap can each be disabled", () => harness(async h => {
  const now = Date.now();
  const wakes = [];
  for (let i = 0; i < 3; i++) wakes.push({ id: "fired-" + i, key, message: "m", status: "fired", firedAt: iso(now - (i + 40) * 86400000), createdAt: iso(now) });
  writeFileSync(h.state, JSON.stringify(wakes));
  h.start();
  assert.equal(h.read().wakes.length, 3);
}, { env: { SESSION_WAKES_RETENTION_DAYS: "0", SESSION_WAKES_MAX_TERMINAL: "0" } }));

test("the 10s tick does not re-scan for retention before the GC interval", () => harness(async h => {
  h.start();
  writeFileSync(h.state, JSON.stringify([
    { id: "old-fired", key, message: "m", status: "fired", firedAt: iso(Date.now() - 40 * 86400000), createdAt: iso(Date.now()) },
  ]));
  await h.tick();
  assert.deepEqual(h.read().wakes.map(w => w.id), ["old-fired"]);
}, { env: { SESSION_WAKES_GC_INTERVAL_HOURS: "24" } }));
