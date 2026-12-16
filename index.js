import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";

const STATE_FILE = process.env.OPENCLAW_WAKES_FILE
  || path.join(os.homedir(), ".openclaw", "session-wakes", "wakes.json");
const TICK_MS = 10000;
const MAX_ATTEMPTS = 3;
const WAIT_TIMEOUT_MS = Number(process.env.SESSION_WAKES_WAIT_MS || 120000);
const STATE_VERSION = 2;
const DEFAULT_MARKER_ICON = "\u23f3";
const DAY_MS = 86400000;
const DEFAULT_MESSAGE = "继续";
const MAX_QUICK_TIMES = 20;
const DEFAULT_QUICK_TIMES = [
  { id: "relative-30m", label: "+30 分钟", kind: "relative", amount: 30, unit: "minute" },
  { id: "relative-1h", label: "+1 小时", kind: "relative", amount: 1, unit: "hour" },
  { id: "relative-2h", label: "+2 小时", kind: "relative", amount: 2, unit: "hour" },
  { id: "relative-5h", label: "+5 小时", kind: "relative", amount: 5, unit: "hour" },
];

function defaultSettings() {
  return {
    defaultMessage: DEFAULT_MESSAGE,
    quickTimes: DEFAULT_QUICK_TIMES.map((item) => ({ ...item })),
    gc: envGcSettings(),
  };
}

function coerceQuickTime(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const id = typeof item.id === "string" ? item.id.trim() : "";
  const label = typeof item.label === "string" ? item.label.trim() : "";
  if (!id || !label || label.length > 40) return null;
  if (item.kind === "relative") {
    const amount = Number(item.amount);
    const unit = String(item.unit || "");
    if (!Number.isInteger(amount) || amount <= 0 || amount > 100000) return null;
    if (!["minute", "hour", "day"].includes(unit)) return null;
    return { id, label, kind: "relative", amount, unit };
  }
  if (item.kind === "clock") {
    const time = String(item.time || "");
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
    return { id, label, kind: "clock", time };
  }
  return null;
}

function normalizeSettings(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const defaultMessage = typeof source.defaultMessage === "string" && source.defaultMessage.trim()
    ? source.defaultMessage
    : DEFAULT_MESSAGE;
  let quickTimes;
  if (Array.isArray(source.quickTimes)) {
    quickTimes = source.quickTimes
      .map(coerceQuickTime)
      .filter(Boolean)
      .slice(0, MAX_QUICK_TIMES);
  } else {
    quickTimes = DEFAULT_QUICK_TIMES.map((item) => ({ ...item }));
  }
  return { defaultMessage, quickTimes, gc: normalizeGcSettings(source.gc) };
}

function validateSettings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("settings must be an object");
  const defaultMessage = typeof raw.defaultMessage === "string" ? raw.defaultMessage : "";
  if (!defaultMessage.trim()) throw new Error("defaultMessage must be non-empty");
  if (!Array.isArray(raw.quickTimes)) throw new Error("quickTimes must be an array");
  if (raw.quickTimes.length > MAX_QUICK_TIMES) throw new Error("too many quick times");
  const ids = new Set();
  const quickTimes = raw.quickTimes.map((item, index) => {
    const normalized = coerceQuickTime(item);
    if (!normalized) throw new Error("quickTimes[" + index + "] is invalid");
    if (ids.has(normalized.id)) throw new Error("duplicate quick time id: " + normalized.id);
    ids.add(normalized.id);
    return normalized;
  });
  return { defaultMessage, quickTimes, gc: validateGcSettings(raw.gc) };
}

function normalizeGc(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const parsed = Date.parse(source.lastRunAt);
  return {
    lastRunAt: Number.isNaN(parsed) ? null : new Date(parsed).toISOString(),
    lastRemoved: Number.isFinite(Number(source.lastRemoved)) && Number(source.lastRemoved) >= 0
      ? Math.floor(Number(source.lastRemoved))
      : 0,
    lastError: typeof source.lastError === "string" ? source.lastError : "",
  };
}

function emptyState() {
  return { version: STATE_VERSION, wakes: [], markers: {}, settings: defaultSettings(), gc: normalizeGc(null) };
}

// Accepts the legacy bare-array file and the v2 table. Anything else is an
// error: a malformed file must never be replaced by an empty queue.
function normalizeState(parsed) {
  if (Array.isArray(parsed)) {
    return {
      version: STATE_VERSION,
      wakes: parsed,
      markers: {},
      settings: defaultSettings(),
      gc: normalizeGc(null),
    };
  }
  if (parsed && typeof parsed === "object") {
    if (parsed.version !== STATE_VERSION) {
      throw new Error("unsupported wake state version: " + String(parsed.version));
    }
    if (!Array.isArray(parsed.wakes)) throw new Error("wake state v2 requires a wakes array");
    const markers = parsed.markers && typeof parsed.markers === "object" && !Array.isArray(parsed.markers)
      ? parsed.markers
      : {};
    return {
      version: STATE_VERSION,
      wakes: parsed.wakes,
      markers: markers,
      settings: normalizeSettings(parsed.settings),
      gc: normalizeGc(parsed.gc),
    };
  }
  throw new Error("wake state must be a v2 object or a legacy array");
}

function readState() {
  let text;
  try {
    text = readFileSync(STATE_FILE, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return emptyState();
    throw error; // Never overwrite unreadable state with an empty queue.
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("wake state is not valid JSON; refusing to overwrite it");
  }
  return normalizeState(parsed);
}

function writeState(state) {
  const payload = {
    version: STATE_VERSION,
    wakes: state.wakes,
    markers: state.markers,
    settings: state.settings,
    gc: state.gc,
  };
  mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  const temporary = STATE_FILE + ".tmp-" + process.pid;
  writeFileSync(temporary, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, STATE_FILE);
}

// One synchronous read-modify-write for every mutation: a wake created while
// an icon patch is in flight is preserved, and a wake-only save can never drop
// the marker table. Returning NO_WRITE skips the write when nothing changed.
const NO_WRITE = Symbol("no-write");
function mutateState(fn) {
  const state = readState();
  const result = fn(state);
  if (result !== NO_WRITE) writeState(state);
  return result === NO_WRITE ? undefined : result;
}

function loadWakes() {
  return readState().wakes;
}

function envNumber(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const trimmed = String(raw).trim();
  if (trimmed === "") return fallback;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function markersEnabled() {
  const raw = process.env.SESSION_WAKES_MARK_ICON;
  if (raw === undefined) return true;
  return !/^(0|false|no|off)$/i.test(String(raw).trim());
}

function currentMarkerIcon() {
  const raw = process.env.SESSION_WAKES_MARKER_ICON;
  return raw === undefined || String(raw) === "" ? DEFAULT_MARKER_ICON : String(raw);
}

function iconOf(entry) {
  const value = entry && entry.icon;
  return value === undefined || value === null ? "" : String(value);
}

function envGcSettings() {
  const intervalHours = envNumber("SESSION_WAKES_GC_INTERVAL_HOURS", 24);
  return {
    enabled: intervalHours > 0,
    intervalHours,
    retentionDays: envNumber("SESSION_WAKES_RETENTION_DAYS", 30),
    maxTerminal: envNumber("SESSION_WAKES_MAX_TERMINAL", 1000),
  };
}

function normalizeGcSettings(raw) {
  const base = envGcSettings();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const number = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
    intervalHours: number(raw.intervalHours, base.intervalHours),
    retentionDays: number(raw.retentionDays, base.retentionDays),
    maxTerminal: number(raw.maxTerminal, base.maxTerminal),
  };
}

function validateGcSettings(raw) {
  if (raw === undefined) return envGcSettings();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("gc settings must be an object");
  if (typeof raw.enabled !== "boolean") throw new Error("gc.enabled must be a boolean");
  for (const name of ["intervalHours", "retentionDays", "maxTerminal"]) {
    const n = Number(raw[name]);
    if (!Number.isFinite(n) || n < 0) throw new Error("gc." + name + " must be a non-negative number");
  }
  const intervalHours = Number(raw.intervalHours);
  if (raw.enabled && intervalHours <= 0) throw new Error("gc.intervalHours must be positive when enabled");
  return {
    enabled: raw.enabled,
    intervalHours,
    retentionDays: Number(raw.retentionDays),
    maxTerminal: Number(raw.maxTerminal),
  };
}

// Terminal time for retention: first parseable of firedAt, waitedAt,
// lastAttemptAt, createdAt.
function terminalTimestamp(wake) {
  for (const field of ["firedAt", "waitedAt", "lastAttemptAt", "createdAt"]) {
    const value = Date.parse(wake && wake[field]);
    if (!Number.isNaN(value)) return value;
  }
  return null;
}

// Only "fired" records are ever collected automatically. Failed records wait
// for the UI delete button; pending records are never removed.
function planGc(wakes, now, settings) {
  const drops = new Set();
  const fired = wakes.filter((wake) => wake && wake.status === "fired");
  if (fired.length === 0) return drops;
  let kept = fired;
  if (settings.retentionDays > 0) {
    const cutoff = now - settings.retentionDays * DAY_MS;
    kept = fired.filter((wake) => {
      const at = terminalTimestamp(wake);
      return at === null || at >= cutoff; // No usable time: keep rather than guess.
    });
    const live = new Set(kept);
    for (const wake of fired) if (!live.has(wake)) drops.add(wake);
  }
  if (settings.maxTerminal > 0 && kept.length > settings.maxTerminal) {
    const ordered = kept
      .map((wake) => ({ wake: wake, at: terminalTimestamp(wake) ?? 0 }))
      .sort((a, b) => b.at - a.at);
    for (const item of ordered.slice(settings.maxTerminal)) drops.add(item.wake);
  }
  return drops;
}

function runGc(now) {
  let removed = 0;
  let error = "";
  try {
    mutateState((state) => {
      // Plan and apply on the same snapshot: wake objects are compared by
      // identity, so a second read would never match them.
      const drops = planGc(state.wakes, now, state.settings.gc);
      removed = drops.size;
      if (removed > 0) state.wakes = state.wakes.filter((wake) => !drops.has(wake));
      state.gc = { lastRunAt: new Date(now).toISOString(), lastRemoved: removed, lastError: "" };
    });
  } catch (e) {
    error = String(e);
    try {
      mutateState((state) => {
        state.gc = {
          lastRunAt: new Date(now).toISOString(),
          lastRemoved: 0,
          lastError: error,
        };
      });
    } catch {
      // A malformed state cannot be repaired here; the caller surfaces the error.
    }
  }
  return { removed, error };
}

function gcStatus() {
  const state = readState();
  const settings = state.settings.gc;
  const gc = state.gc || normalizeGc(null);
  const counts = { pending: 0, fired: 0, failed: 0, total: state.wakes.length };
  for (const wake of state.wakes) {
    const status = wake && wake.status;
    if (status === "pending" || status === "fired" || status === "failed") counts[status] += 1;
  }
  const lastRunMs = Date.parse(gc.lastRunAt);
  const enabled = settings.enabled && settings.intervalHours > 0;
  return {
    enabled,
    intervalHours: settings.intervalHours,
    retentionDays: settings.retentionDays,
    maxTerminal: settings.maxTerminal,
    lastRunAt: Number.isNaN(lastRunMs) ? null : new Date(lastRunMs).toISOString(),
    nextRunAt: enabled && !Number.isNaN(lastRunMs)
      ? new Date(lastRunMs + settings.intervalHours * 3600000).toISOString()
      : null,
    lastRemoved: Number(gc.lastRemoved) || 0,
    lastError: gc.lastError || "",
    counts,
  };
}

function newId() {
  return "wake-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}
function resolveOpenclawEntry(api) {
  if (process.env.OPENCLAW_DIST_INDEX) return process.env.OPENCLAW_DIST_INDEX;
  const candidates = [
    path.join(path.dirname(process.execPath), "..", "lib", "node_modules", "openclaw", "dist", "index.js"),
    "/usr/local/lib/node_modules/openclaw/dist/index.js",
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  try {
    const viaRuntime = api.runtime?.config ? null : null;
    void viaRuntime;
  } catch {}
  return null;
}
function callGateway(nodeBin, entry, method, params) {
  return new Promise((resolve) => {
    const child = spawn(nodeBin, [entry, "gateway", "call", method, "--params", JSON.stringify(params)], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => { out += String(d); });
    child.stderr.on("data", (d) => { out += String(d); });
    child.on("error", (err) => resolve({ code: -1, parsed: null, out: String(err) }));
    child.on("close", (code) => {
      let parsed = null;
      const s = out.indexOf("{"); const e = out.lastIndexOf("}");
      if (s >= 0 && e > s) { try { parsed = JSON.parse(out.slice(s, e + 1)); } catch {} }
      resolve({ code: code, parsed: parsed, out: out });
    });
  });
}
async function injectWake(nodeBin, entry, wake) {
  const r = await callGateway(nodeBin, entry, "sessions.send", {
    key: wake.key,
    message: wake.message,
    // Stable per-wake key: a transport retry after an ambiguous response is
    // deduplicated by the gateway instead of running the turn twice.
    idempotencyKey: wake.id,
  });
  const parsed = r.parsed;
  const runId = parsed && typeof parsed.runId === "string" ? parsed.runId : undefined;
  const ok = r.code === 0 && parsed && (parsed.status === "started" || parsed.status === "accepted" || runId);
  return { ok: ok, runId: runId, detail: String(r.out).slice(0, 400) };
}
// Success means "the wake turn did not come back as an error". A timeout is
// not evidence of failure, so it stays a delivery success and is never re-sent.
async function waitForWake(nodeBin, entry, runId) {
  const r = await callGateway(nodeBin, entry, "agent.wait", { runId: runId, timeoutMs: WAIT_TIMEOUT_MS });
  const parsed = r.parsed;
  if (!parsed) return { failed: false, detail: String(r.out).slice(0, 400) };
  if (parsed.status === "error") {
    return { failed: true, detail: String(parsed.error || r.out).slice(0, 400) };
  }
  return { failed: false, detail: "" };
}

export default definePluginEntry({
  id: "session-wakes",
  name: "Session Wakes",
  description: "Schedule deferred zero-token wake injections into sessions.",
  register(api) {
    let cachedEntry;
    let entryProbed = false;
    const inflight = new Set();
    function getEntry() {
      if (!entryProbed) {
        cachedEntry = resolveOpenclawEntry(api);
        entryProbed = true;
        try { api.logger.info("session-wakes injector entry: " + String(cachedEntry)); } catch {}
        try {
          const g = api.runtime && api.runtime.gateway;
          if (g) api.logger.info("runtime.gateway keys: " + Object.keys(g).join(","));
        } catch {}
      }
      return cachedEntry;
    }

    let markerTask = null;
    let markerDirty = false;
    let markerApiWarned = false;
    let lastMarkerRunAt = null;
    let lastMarkerError = "";

    function patchSessionIcon(key, sessionId, icon) {
      const entry = getEntry();
      if (!entry) return Promise.resolve({ ok: false, detail: "openclaw entry not found (set OPENCLAW_DIST_INDEX)" });
      const params = { key: key, icon: icon };
      if (sessionId) params.expectedSessionId = sessionId;
      return callGateway(process.execPath, entry, "sessions.patch", params).then((r) => {
        const parsed = r.parsed;
        const ok = r.code === 0 && !!parsed && !parsed.error && parsed.status !== "error";
        return { ok: ok, detail: ok ? "" : String(r.out).slice(0, 400) };
      });
    }

    async function readSessionEntry(key) {
      const sessionApi = api.runtime && api.runtime.agent && api.runtime.agent.session;
      const getEntryAsync = sessionApi && typeof sessionApi.getSessionEntryAsync === "function"
        ? sessionApi.getSessionEntryAsync
        : null;
      if (!getEntryAsync) {
        if (!markerApiWarned) {
          markerApiWarned = true;
          try { api.logger.warn("session-wakes: runtime session entry API unavailable; session icon markers are disabled"); } catch {}
        }
        return { available: false, entry: null };
      }
      const agentId = key.split(":")[1] || "";
      let result;
      try {
        result = await getEntryAsync.call(sessionApi, { agentId: agentId, sessionKey: key });
      } catch {
        return { available: true, entry: null };
      }
      const entry = result && typeof result === "object" && Object.hasOwn(result, "entry") ? result.entry : result;
      return { available: true, entry: entry || null };
    }

    function dropMarker(key) {
      mutateState((state) => { delete state.markers[key]; });
    }

    function mutateMarker(key, updater) {
      return mutateState((state) => {
        const marker = state.markers[key];
        if (!marker) return null;
        updater(marker);
        marker.updatedAt = new Date().toISOString();
        return marker;
      });
    }

    // Per-session ledger. A marker lives only while at least one wake for that
    // session is pending; markers are never mixed with wake records.
    async function reconcileKey(key) {
      const lookup = await readSessionEntry(key);
      if (!lookup.available) return;
      const entry = lookup.entry;
      const target = currentMarkerIcon();
      let state;
      try { state = readState(); } catch { return; }
      const marker = state.markers[key] || null;
      const pendingCount = state.wakes.filter((wake) =>
        wake && wake.status === "pending" && wake.key === key).length;
      const enabled = markersEnabled();

      // When marking is disabled, an existing marker is still restored; only
      // new borrows are suppressed. Otherwise SESSION_WAKES_MARK_ICON=0 could
      // strand a previously borrowed icon forever.
      if (pendingCount === 0 || !enabled) {
        if (!marker) return;
        if (!entry) { dropMarker(key); return; }
        const icon = iconOf(entry);
        // Detached, or the icon is not ours: drop the record without touching
        // whatever the user chose.
        if (marker.detached || icon !== (marker.markerIcon || target)) { dropMarker(key); return; }
        const result = await patchSessionIcon(key, entry.sessionId, marker.previousIcon || "");
        if (result.ok) dropMarker(key);
        else mutateMarker(key, (m) => {
          m.attempts = (m.attempts || 0) + 1;
          m.lastError = result.detail;
        });
        return;
      }

      if (!entry) return; // Session not resolvable yet: retry on the next trigger.
      if (!enabled) return;

      const icon = iconOf(entry);
      if (!marker) {
        // Already our icon: cannot tell a user icon from an orphaned marker.
        if (icon === target) return;
        mutateState((s) => {
          s.markers[key] = {
            previousIcon: icon,
            markerIcon: target,
            sessionId: entry.sessionId || "",
            phase: "applying",
            detached: false,
            attempts: 0,
            lastError: "",
            updatedAt: new Date().toISOString(),
          };
        });
        const result = await patchSessionIcon(key, entry.sessionId, target);
        mutateMarker(key, (m) => {
          m.attempts = (m.attempts || 0) + 1;
          m.phase = result.ok ? "applied" : "applying";
          m.lastError = result.ok ? "" : result.detail;
        });
        return;
      }

      if (marker.detached) return;
      const recorded = marker.markerIcon || target;
      if (icon === recorded) {
        if (marker.phase !== "applied") mutateMarker(key, (m) => { m.phase = "applied"; m.lastError = ""; });
        return;
      }
      if (marker.phase !== "applying") {
        // We had applied the marker and the icon changed: the user replaced it.
        mutateMarker(key, (m) => { m.detached = true; });
        return;
      }
      if (icon === (marker.previousIcon || "")) {
        // Ambiguous earlier failure: the patch never landed, so retry it.
        const result = await patchSessionIcon(key, entry.sessionId, recorded);
        mutateMarker(key, (m) => {
          m.attempts = (m.attempts || 0) + 1;
          if (result.ok) { m.phase = "applied"; m.lastError = ""; }
          else { m.lastError = result.detail; }
        });
        return;
      }
      // Applying, but the icon is neither ours nor the previous one: the user
      // edited it mid-flight. Never fight the user.
      mutateMarker(key, (m) => { m.detached = true; });
    }

    async function reconcileMarkersOnce() {
      let snapshot;
      try { snapshot = readState(); } catch { return; }
      const keys = new Set(Object.keys(snapshot.markers));
      if (markersEnabled()) {
        for (const wake of snapshot.wakes) {
          if (wake && wake.status === "pending" && wake.key) keys.add(wake.key);
        }
      }
      let lastError = "";
      for (const key of keys) {
        try {
          await reconcileKey(key);
        } catch (error) {
          lastError = String(error);
          try { api.logger.warn("session-wakes marker reconcile failed for " + key + ": " + String(error)); } catch {}
        }
      }
      lastMarkerRunAt = new Date().toISOString();
      lastMarkerError = lastError;
    }

    async function runMarkerLoop() {
      do {
        markerDirty = false;
        await reconcileMarkersOnce();
      } while (markerDirty);
    }

    // Serialized and debounced: concurrent triggers coalesce into one loop.
    function scheduleMarkerReconcile() {
      if (markerTask) { markerDirty = true; return markerTask; }
      const task = Promise.resolve().then(runMarkerLoop).catch((error) => {
        try { api.logger.warn("session-wakes marker reconcile failed: " + String(error)); } catch {}
      });
      markerTask = task;
      inflight.add(task);
      const settle = () => {
        inflight.delete(task);
        if (markerTask === task) markerTask = null;
      };
      task.then(settle, settle);
      return task;
    }

    let lastGcAt = 0;

    function maybeGc(now) {
      const settings = readState().settings.gc;
      if (!settings.enabled || settings.intervalHours <= 0) return 0;
      if (now - lastGcAt < settings.intervalHours * 3600000) return 0;
      lastGcAt = now;
      return runGc(now).removed;
    }

    api.registerGatewayMethod("sessionwakes.settings.get", async () => {
      return { settings: readState().settings };
    }, { scope: "operator.read" });

    api.registerGatewayMethod("sessionwakes.settings.set", async (request) => {
      const settings = validateSettings(request.params && request.params.settings);
      mutateState((state) => { state.settings = settings; });
      return { settings: settings };
    }, { scope: "operator.write" });

    api.registerGatewayMethod("sessionwakes.gc.status", async () => {
      return { gc: gcStatus() };
    }, { scope: "operator.read" });

    api.registerGatewayMethod("sessionwakes.gc.run", async () => {
      const result = runGc(Date.now());
      return { removed: result.removed, error: result.error, gc: gcStatus() };
    }, { scope: "operator.write" });

    api.registerGatewayMethod("sessionwakes.markers.status", async () => {
      const state = readState();
      const markers = Object.values(state.markers || {});
      return {
        status: {
          marked: markers.length,
          applied: markers.filter((marker) => marker && marker.phase === "applied").length,
          detached: markers.filter((marker) => marker && marker.detached).length,
          lastReconcileAt: lastMarkerRunAt,
          lastError: lastMarkerError,
        },
      };
    }, { scope: "operator.read" });

    api.registerGatewayMethod("sessionwakes.wakes.list", async () => {
      const wakes = loadWakes().sort((a, b) => String(a.deliverAt || "").localeCompare(String(b.deliverAt || "")));
      return { wakes: wakes };
    }, { scope: "operator.read" });

    api.registerGatewayMethod("sessionwakes.wakes.create", async (request) => {
      const p = request.params || {};
      const key = String(p.key || "").trim();
      const fallback = readState().settings.defaultMessage;
      const rawMessage = p.message == null ? "" : String(p.message);
      const message = rawMessage.trim() ? rawMessage : fallback;
      const deliverAt = p.deliverAt ? String(p.deliverAt) : null;
      if (!key.startsWith("agent:")) throw new Error("key must be a full sessionKey (agent:<agent>:<surface>:<uuid>)");
      if (!message) throw new Error("message required");
      if (deliverAt && Number.isNaN(Date.parse(deliverAt))) throw new Error("deliverAt must be an ISO time");
      const wake = { id: newId(), key: key, message: message, deliverAt: deliverAt, status: "pending", attempts: 0, createdAt: new Date().toISOString() };
      mutateState((state) => { state.wakes.push(wake); });
      void scheduleMarkerReconcile();
      return { wake: wake };
    }, { scope: "operator.write" });

    api.registerGatewayMethod("sessionwakes.wakes.delete", async (request) => {
      const id = String(request.params && request.params.id || "");
      const removed = mutateState((state) => {
        const next = state.wakes.filter((wake) => wake.id !== id);
        const changed = next.length !== state.wakes.length;
        state.wakes = next;
        return changed;
      });
      if (removed) void scheduleMarkerReconcile();
      return { removed: removed };
    }, { scope: "operator.write" });

    api.registerGatewayMethod("sessionwakes.wakes.runNow", async (request) => {
      const id = request.params?.id;
      if (typeof id !== "string" || !id.trim()) throw new Error("wake id required");
      const now = Date.now();
      const outcome = mutateState((state) => {
        const wake = state.wakes.find((item) => item.id === id);
        if (!wake || wake.status !== "pending" || wake.runNowAt ||
            !(Date.parse(wake.deliverAt) > now) || (wake.attempts || 0) >= MAX_ATTEMPTS ||
            wake.retryable === false || wake.runId) {
          return { queued: false };
        }
        wake.runNowAt = new Date(now).toISOString();
        return { queued: true, wake: wake };
      });
      if (!outcome.queued) return { queued: false };
      void scheduleMarkerReconcile();
      if (tick) {
        const task = tick(id).finally(() => inflight.delete(task));
        inflight.add(task);
      }
      return outcome;
    }, { scope: "operator.write" });

    let timer = null;
    let tick = null;
    let busy = false;
    let stopped = true;
    let removeAbortListener = () => {};
    const stopInjector = () => {
      stopped = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
      tick = null;
      removeAbortListener();
      removeAbortListener = () => {};
    };
    function persistWakeResult(wake) {
      mutateState((state) => {
        const current = state.wakes.find((item) => item.id === wake.id);
        if (!current) return; // Deletion during delivery must not resurrect a wake.
        for (const key of ["status", "attempts", "lastError", "firedAt", "runId", "retryable", "waitedAt"]) {
          if (Object.hasOwn(wake, key)) current[key] = wake[key];
        }
      }); // Preserve wakes created while the CLI request was in flight.
      void scheduleMarkerReconcile();
    }
    function markRunFailed(wake, runId, detail) {
      mutateState((state) => {
        const current = state.wakes.find((item) => item.id === wake.id);
        // Only a still-delivered wake may be downgraded; never resurrect a
        // deleted wake and never overwrite a newer delivery of the same wake.
        if (!current || current.status !== "fired" || current.runId !== runId) return;
        current.status = "failed";
        current.retryable = false;
        current.lastError = "wake turn failed: " + (detail || "error");
        current.waitedAt = new Date().toISOString();
      });
      void scheduleMarkerReconcile();
    }
    function watchRun(wake, runId, entry) {
      const task = (async () => {
        const result = await waitForWake(process.execPath, entry, runId);
        if (stopped || !result.failed) return;
        markRunFailed(wake, runId, result.detail);
      })().catch(() => {}).finally(() => inflight.delete(task));
      inflight.add(task);
    }
    api.registerService({
      id: "session-wakes-injector",
      // Test seam only: lets the suite await asynchronous run verification and
      // icon reconciliation.
      whenIdle: () => Promise.allSettled([...inflight]),
      start(ctx) {
        stopInjector();
        stopped = false;
        lastGcAt = Date.now();
        try {
          const gc = readState().settings.gc;
          if (gc.enabled && gc.intervalHours > 0) runGc(lastGcAt);
          else lastGcAt = Date.parse(readState().gc?.lastRunAt) || lastGcAt;
        } catch (e) {
          try { ctx.logger.warn("session-wakes gc failed: " + String(e)); } catch {}
        }
        void scheduleMarkerReconcile();
        tick = async (onlyId) => {
          if (stopped || busy) return;
          busy = true;
          try {
            const now = Date.now();
            if (!onlyId) {
              try { maybeGc(now); } catch (e) {
                try { ctx.logger.warn("session-wakes gc failed: " + String(e)); } catch {}
              }
            }
            const entry = getEntry();
            const ids = onlyId ? [onlyId] : loadWakes().map((wake) => wake.id);
            for (const id of ids) {
              if (stopped) break;
              // Earlier sends can yield to deletion or promotion of this record.
              const w = loadWakes().find((wake) => wake.id === id);
              if (!w || w.status !== "pending") continue;
              if (!w.runNowAt && w.deliverAt && Date.parse(w.deliverAt) > now) continue;
              if (!entry) { w.status = "failed"; w.lastError = "openclaw entry not found (set OPENCLAW_DIST_INDEX)"; persistWakeResult(w); continue; }
              if ((w.attempts || 0) >= MAX_ATTEMPTS) { w.status = "failed"; w.lastError = w.lastError || "max attempts reached"; persistWakeResult(w); continue; }
              const res = await injectWake(process.execPath, entry, w);
              w.attempts = (w.attempts || 0) + 1;
              if (res.ok) {
                w.status = "fired";
                w.firedAt = new Date().toISOString();
                w.lastError = "";
                w.retryable = false;
                if (res.runId) { w.runId = res.runId; }
              }
              else {
                w.lastError = res.detail;
                if (w.attempts >= MAX_ATTEMPTS) w.status = "failed";
              }
              persistWakeResult(w);
              // An accepted send is never retried: re-injecting would run the
              // turn twice. Only the outcome of the first turn may fail it.
              if (res.ok && res.runId) watchRun(w, res.runId, entry);
            }
          } catch (e) {
            try { ctx.logger.warn("session-wakes tick failed: " + String(e)); } catch {}
          } finally { busy = false; }
        };
        timer = setInterval(tick, TICK_MS);
        const signal = ctx.signal || api.runtime?.signal;
        if (signal && signal.addEventListener) {
          signal.addEventListener("abort", stopInjector, { once: true });
          removeAbortListener = () => signal.removeEventListener("abort", stopInjector);
          if (signal.aborted) stopInjector();
        }
      },
      stop: stopInjector,
    });

    api.session.controls.registerControlUiDescriptor({
      surface: "tab",
      id: "session-wakes",
      label: "Wakes",
      slug: "session-wakes",
      group: "control",
      requiredScopes: ["operator.read"],
    });
  },
});
