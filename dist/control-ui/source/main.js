const defineControlUiPlugin = (p) => p; // host injects ControlUiHost into activate()

const SVG_NS = "http://www.w3.org/2000/svg";
const FILTERS = [
  ["all", "全部"],
  ["pending", "待唤醒"],
  ["fired", "已投递"],
  ["failed", "失败"],
];
const STATUS_LABEL = {
  pending: "待唤醒",
  fired: "已投递",
  failed: "失败",
  unknown: "未知",
};

let mountSeq = 0;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function svgIcon(parts, cls) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  if (cls) svg.setAttribute("class", cls);
  for (const [tag, attrs] of parts) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const name of Object.keys(attrs)) child.setAttribute(name, attrs[name]);
    svg.appendChild(child);
  }
  return svg;
}

function clockIcon(cls) {
  return svgIcon(
    [
      ["circle", { cx: "12", cy: "12", r: "9" }],
      ["polyline", { points: "12 7 12 12 15.5 14" }],
    ],
    cls,
  );
}

function refreshIcon(cls) {
  return svgIcon(
    [
      ["path", { d: "M20 11a8 8 0 0 0-14.9-3M4 4v4h4" }],
      ["path", { d: "M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4" }],
    ],
    cls,
  );
}

function trashIcon(cls) {
  return svgIcon(
    [
      ["path", { d: "M4 7h16" }],
      ["path", { d: "M9 7V4h6v3" }],
      ["path", { d: "M6 7l1 13h10l1-13" }],
      ["path", { d: "M10 11v5M14 11v5" }],
    ],
    cls,
  );
}

function alertIcon(cls) {
  return svgIcon(
    [
      ["path", { d: "M12 4 3.5 19h17z" }],
      ["path", { d: "M12 9.5v4.5" }],
      ["path", { d: "M12 17h.01" }],
    ],
    cls,
  );
}

function inboxIcon(cls) {
  return svgIcon(
    [
      ["path", { d: "M4 6h16v12H4z" }],
      ["path", { d: "M4 13h5l1.5 2h3L15 13h5" }],
    ],
    cls,
  );
}

function shortKey(key) {
  const value = String(key || "");
  const match = /^agent:([^:]+):([^:]+):(.+)$/.exec(value);
  if (match) {
    const id = match[3];
    const shortId = id.length > 12 ? id.slice(0, 8) + "…" : id;
    return match[1] + ":" + match[2] + ":" + shortId;
  }
  if (value.length > 32) return value.slice(0, 14) + "…" + value.slice(-8);
  return value;
}

function fmtLocal(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const opts = {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  };
  if (date.getFullYear() !== now.getFullYear()) opts.year = "numeric";
  try {
    return new Intl.DateTimeFormat("zh-CN", opts).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function fmtClock(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return date.toLocaleTimeString();
  }
}

function fmtDuration(ms) {
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return mins + " 分钟";
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  if (hours < 24) return rest ? hours + " 小时 " + rest + " 分钟" : hours + " 小时";
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours ? days + " 天 " + remHours + " 小时" : days + " 天";
}

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function updatedAtMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function errorText(error) {
  let text = "";
  if (error && typeof error === "object" && "message" in error) text = String(error.message || "");
  else if (error != null) text = String(error);
  text = text.replace(/^Error:\s*/i, "").trim();
  if (!text) text = "未知错误";
  return text.length > 240 ? text.slice(0, 240) + "…" : text;
}

function localInputValue(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    date.getFullYear() +
    "-" +
    pad(date.getMonth() + 1) +
    "-" +
    pad(date.getDate()) +
    "T" +
    pad(date.getHours()) +
    ":" +
    pad(date.getMinutes())
  );
}

const DEFAULT_MESSAGE = "继续";
const DEFAULT_QUICK_TIMES = [
  { id: "relative-30m", label: "+30 分钟", kind: "relative", amount: 30, unit: "minute" },
  { id: "relative-1h", label: "+1 小时", kind: "relative", amount: 1, unit: "hour" },
  { id: "relative-2h", label: "+2 小时", kind: "relative", amount: 2, unit: "hour" },
  { id: "relative-5h", label: "+5 小时", kind: "relative", amount: 5, unit: "hour" },
];
const QUICK_UNIT_MS = { minute: 60000, hour: 3600000, day: 86400000 };
const DEFAULT_GC_SETTINGS = { enabled: true, intervalHours: 24, retentionDays: 30, maxTerminal: 1000 };

function cloneGcSettings(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const number = (raw, fallback) => {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    enabled: typeof source.enabled === "boolean" ? source.enabled : DEFAULT_GC_SETTINGS.enabled,
    intervalHours: number(source.intervalHours, DEFAULT_GC_SETTINGS.intervalHours),
    retentionDays: number(source.retentionDays, DEFAULT_GC_SETTINGS.retentionDays),
    maxTerminal: number(source.maxTerminal, DEFAULT_GC_SETTINGS.maxTerminal),
  };
}

function cloneQuickTime(item) {
  if (!item || typeof item !== "object") return null;
  if (item.kind === "relative") {
    return {
      id: String(item.id || ""),
      label: String(item.label || ""),
      kind: "relative",
      amount: Number(item.amount) || 0,
      unit: String(item.unit || "minute"),
    };
  }
  if (item.kind === "clock") {
    return {
      id: String(item.id || ""),
      label: String(item.label || ""),
      kind: "clock",
      time: String(item.time || ""),
    };
  }
  return null;
}

function cloneSettings(value) {
  const source = value && typeof value === "object" ? value : {};
  const quickTimes = Array.isArray(source.quickTimes)
    ? source.quickTimes.map(cloneQuickTime).filter(Boolean)
    : DEFAULT_QUICK_TIMES.map((item) => ({ ...item }));
  return {
    defaultMessage:
      typeof source.defaultMessage === "string" && source.defaultMessage.trim()
        ? source.defaultMessage
        : DEFAULT_MESSAGE,
    quickTimes: quickTimes,
    gc: cloneGcSettings(source.gc),
  };
}

function defaultSettings() {
  return cloneSettings({ defaultMessage: DEFAULT_MESSAGE, quickTimes: DEFAULT_QUICK_TIMES });
}

function newQuickId() {
  return "quick-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
}

function quickTimeDate(item, now = new Date()) {
  if (!item) return null;
  if (item.kind === "relative") {
    const unit = QUICK_UNIT_MS[item.unit] || 0;
    const amount = Number(item.amount);
    if (!unit || !Number.isFinite(amount) || amount <= 0) return null;
    return new Date(now.getTime() + unit * amount);
  }
  if (item.kind === "clock") {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(item.time || ""));
    if (!match) return null;
    const date = new Date(now);
    date.setHours(Number(match[1]), Number(match[2]), 0, 0);
    if (date.getTime() <= now.getTime()) date.setDate(date.getDate() + 1);
    return date;
  }
  return null;
}

function sessionKeyValue(value) {
  return typeof value === "string" && /^agent:[^\s:]+:[^\s]+$/.test(value) ? value : "";
}

function statusOf(wake) {
  const raw = wake && wake.status != null ? String(wake.status) : "";
  return STATUS_LABEL[raw] ? raw : "unknown";
}

function statusLabel(wake) {
  return STATUS_LABEL[statusOf(wake)] || STATUS_LABEL.unknown;
}

export default defineControlUiPlugin({
  id: "session-wakes",
  activate(host) {
    const disposers = [];

    const page = {
      id: "session-wakes",
      label: "Wakes",
      mount(mountContainer, ctx) {
        // The host owns the mount element and may set display: contents inline.
        // Keep layout, padding and gaps on a plugin-owned element instead.
        mountContainer.textContent = "";
        const container = el("div");
        mountContainer.appendChild(container);
        mountSeq += 1;
        const uid = "sw-" + mountSeq;
        const ids = {
          session: uid + "-session",
          sessionHelp: uid + "-session-help",
          sessionKey: uid + "-session-key",
          time: uid + "-time",
          timeHelp: uid + "-time-help",
          message: uid + "-message",
          messageHelp: uid + "-message-help",
          feedback: uid + "-feedback",
          composerTitle: uid + "-composer-title",
          queueTitle: uid + "-queue-title",
        };

        container.textContent = "";
        container.classList.add("sw-root");
        container.dataset.swMount = uid;

        let disposed = false;
        let pollTimer = null;
        let listInFlight = false;
        let listQueued = false;
        let listSeq = 0;
        let wakes = [];
        let settings = defaultSettings();
        let settingsDraft = cloneSettings(settings);
        let settingsLoaded = false;
        let settingsDirty = false;
        let settingsError = "";
        let savingSettings = false;
        let gcStatus = null;
        let gcError = "";
        let gcRunning = false;
        let gcPanelEl = null;
        let gcTextEl = null;
        let gcRunButton = null;
        let settingsPanelEl = null;
        let settingsDefaultInput = null;
        let settingsQuickList = null;
        let settingsStatus = null;
        let settingsSave = null;
        let settingsGcEnabled = null;
        let settingsGcInterval = null;
        let settingsGcRetention = null;
        let settingsGcMax = null;
        let markerStatus = null;
        let markerError = "";
        let markerTextEl = null;
        let loadedOnce = false;
        let listError = null;
        let lastLoadedAt = null;
        let submitting = false;
        let filter = "all";
        let scopedKey = sessionKeyValue(ctx && ctx.props && ctx.props.sessionKey);
        let selectedKey = scopedKey;
        let sessionSignature = "";
        let sessionLookup = new Map();
        let connected = false;
        const deleting = new Set();
        const triggering = new Set();
        const triggered = new Set();
        const triggerErrors = new Map();
        const deleteErrors = new Map();
        const removedIds = new Set();

        /* ---------------- header ---------------- */

        const header = el("header", "sw-head sw-header");
        const identity = el("div", "sw-identity");
        const logo = el("span", "sw-logo");
        logo.setAttribute("aria-hidden", "true");
        logo.appendChild(clockIcon("sw-icon sw-icon--lg"));

        const heading = el("div", "sw-heading");
        const title = el("h2", "sw-title", "Session Wakes");
        const subtitle = el(
          "p",
          "sw-subtitle",
          "安排定时唤醒，到点向指定会话投递一条消息。",
        );
        heading.append(title, subtitle);
        identity.append(logo, heading);

        const connection = el("div", "sw-connection");
        connection.setAttribute("role", "status");
        connection.setAttribute("aria-live", "polite");
        connection.dataset.state = "unknown";
        const connectionDot = el("span", "sw-conn-dot");
        connectionDot.setAttribute("aria-hidden", "true");
        const connectionText = el("span", "sw-conn-text", "正在检测连接…");
        connection.append(connectionDot, connectionText);
        header.append(identity, connection);

        container.appendChild(header);

        const scopeBanner = el("div", "sw-banner sw-scope");
        scopeBanner.hidden = !scopedKey;
        scopeBanner.setAttribute("aria-label", "会话筛选");
        const scopeCopy = el("div", "sw-banner-copy");
        const scopeText = el("span", "sw-banner-text");
        const showAll = el("button", "sw-banner-action", "查看全部会话");
        showAll.type = "button";
        showAll.addEventListener("click", () => navigateScope(""));
        scopeCopy.append(scopeText, showAll);
        scopeBanner.appendChild(scopeCopy);
        container.appendChild(scopeBanner);

        /* ---------------- overview ---------------- */

        const overview = el("section", "sw-metrics");
        overview.setAttribute("aria-label", "队列概览");
        overview.title = "基于最近一次同步的队列数据";
        const metricValues = {};
        for (const [key, label] of [
          ["pending", "待唤醒"],
          ["fired", "已投递"],
          ["failed", "失败"],
        ]) {
          const tile = el("div", "sw-metric");
          tile.dataset.tone = key;
          const dot = el("span", "sw-metric-dot");
          dot.setAttribute("aria-hidden", "true");
          const name = el("span", "sw-metric-label", label);
          const value = el("span", "sw-metric-value", "—");
          tile.append(dot, name, value);
          overview.appendChild(tile);
          metricValues[key] = value;
        }
        container.appendChild(overview);

        /* ---------------- layout ---------------- */

        const layout = el("div", "sw-layout");

        /* ---------------- composer ---------------- */

        const composer = el("section", "sw-card sw-panel sw-composer");
        composer.setAttribute("aria-labelledby", ids.composerTitle);

        const composerHead = el("div", "sw-panel-head");
        const composerTitle = el("h3", "sw-panel-title", "安排唤醒");
        composerTitle.id = ids.composerTitle;
        const composerSubtitle = el(
          "p",
          "sw-panel-sub",
          "选会话、定时间、写消息，提交后进入队列。",
        );
        const composerTitleWrap = el("div");
        composerTitleWrap.append(composerTitle, composerSubtitle);
        composerHead.appendChild(composerTitleWrap);

        const form = el("form", "sw-form");
        form.noValidate = true;

        const fieldSession = el("div", "sw-field");
        const headSession = el("div", "sw-field-head");
        const stepSession = el("span", "sw-step", "1");
        stepSession.setAttribute("aria-hidden", "true");
        const labelSession = el("label", "sw-label", "目标会话");
        labelSession.htmlFor = ids.session;
        headSession.append(stepSession, labelSession);
        fieldSession.appendChild(headSession);

        const select = el("select", "sw-key");
        select.id = ids.session;
        select.required = true;
        select.setAttribute(
          "aria-describedby",
          ids.sessionHelp + " " + ids.sessionKey,
        );
        const placeholder = el("option", null, "选择目标会话…");
        placeholder.value = "";
        select.appendChild(placeholder);
        fieldSession.appendChild(select);

        const sessionHelp = el(
          "p",
          "sw-help",
          "列表按最近活跃排序，最多显示 200 个会话。",
        );
        sessionHelp.id = ids.sessionHelp;
        fieldSession.appendChild(sessionHelp);

        const keyLine = el("p", "sw-key-line is-empty");
        keyLine.id = ids.sessionKey;
        keyLine.appendChild(el("span", "sw-key-line-label", "完整会话键"));
        const keyCode = el("code", "sw-key-full", "尚未选择会话");
        keyLine.appendChild(keyCode);
        fieldSession.appendChild(keyLine);
        form.appendChild(fieldSession);

        const fieldTime = el("div", "sw-field");
        const headTime = el("div", "sw-field-head");
        const stepTime = el("span", "sw-step", "2");
        stepTime.setAttribute("aria-hidden", "true");
        const labelTime = el("label", "sw-label", "投递时间");
        labelTime.htmlFor = ids.time;
        const optional = el("span", "sw-optional", "可选");
        headTime.append(stepTime, labelTime, optional);
        fieldTime.appendChild(headTime);

        const atInput = el("input", "sw-at");
        atInput.id = ids.time;
        atInput.type = "datetime-local";
        atInput.setAttribute("aria-describedby", ids.timeHelp);
        atInput.autocomplete = "off";
        fieldTime.appendChild(atInput);

        const presets = el("div", "sw-presets");
        presets.setAttribute("role", "group");
        presets.setAttribute("aria-label", "快捷时间");
        fieldTime.appendChild(presets);

        const timeNote = el("p", "sw-help sw-time-note");
        timeNote.id = ids.timeHelp;
        fieldTime.appendChild(timeNote);
        form.appendChild(fieldTime);

        const fieldMessage = el("div", "sw-field");
        const headMessage = el("div", "sw-field-head");
        const stepMessage = el("span", "sw-step", "3");
        stepMessage.setAttribute("aria-hidden", "true");
        const labelMessage = el("label", "sw-label", "消息");
        labelMessage.htmlFor = ids.message;
        const counter = el("span", "sw-counter", "0 字");
        headMessage.append(stepMessage, labelMessage, counter);
        fieldMessage.appendChild(headMessage);

        const msg = el("textarea", "sw-msg");
        msg.id = ids.message;
        msg.rows = 3;
        msg.value = "";
        msg.placeholder = settings.defaultMessage;
        msg.setAttribute("aria-describedby", ids.messageHelp);
        fieldMessage.appendChild(msg);

        const messageHelp = el(
          "p",
          "sw-help",
          "到点后作为一条消息发送；留空时发送默认消息「" + settings.defaultMessage + "」。",
        );
        messageHelp.id = ids.messageHelp;
        fieldMessage.appendChild(messageHelp);
        form.appendChild(fieldMessage);

        const addBtn = el("button", "sw-add sw-primary");
        addBtn.type = "submit";
        addBtn.setAttribute("data-testid", "sw-create");
        const buttonIcon = el("span", "sw-btn-icon");
        buttonIcon.setAttribute("aria-hidden", "true");
        buttonIcon.appendChild(clockIcon("sw-icon"));
        const buttonSpinner = el("span", "sw-spinner");
        buttonSpinner.hidden = true;
        buttonSpinner.setAttribute("aria-hidden", "true");
        const buttonLabel = el("span", "sw-btn-label", "安排唤醒");
        addBtn.append(buttonIcon, buttonSpinner, buttonLabel);
        form.appendChild(addBtn);

        const feedback = el("p", "sw-formmsg sw-feedback");
        feedback.id = ids.feedback;
        feedback.setAttribute("role", "status");
        feedback.setAttribute("aria-live", "polite");
        feedback.setAttribute("aria-atomic", "true");
        form.appendChild(feedback);

        settingsPanelEl = buildSettingsPanel();
        composer.append(composerHead, form, settingsPanelEl);
        layout.appendChild(composer);

        /* ---------------- queue ---------------- */

        const queueCard = el("section", "sw-card sw-panel sw-queue");
        queueCard.setAttribute("aria-labelledby", ids.queueTitle);

        const queueHead = el("div", "sw-panel-head sw-queue-head");
        const queueTitleWrap = el("div");
        const queueTitle = el("h3", "sw-panel-title", "唤醒队列");
        queueTitle.id = ids.queueTitle;
        const queueSub = el("p", "sw-panel-sub");
        const updated = el("span", "sw-updated", "尚未同步");
        const sep = el("span", "sw-sep", "·");
        sep.setAttribute("aria-hidden", "true");
        const autoNote = el("span", null, "每 20 秒自动刷新");
        queueSub.append(updated, sep, autoNote);
        queueTitleWrap.append(queueTitle, queueSub);

        const refreshBtn = el("button", "sw-iconbtn sw-refresh");
        refreshBtn.type = "button";
        refreshBtn.setAttribute("data-testid", "sw-refresh");
        refreshBtn.setAttribute("aria-label", "刷新队列");
        refreshBtn.title = "刷新队列";
        refreshBtn.appendChild(refreshIcon("sw-icon"));
        queueHead.append(queueTitleWrap, refreshBtn);
        queueCard.appendChild(queueHead);

        gcPanelEl = el("div", "sw-gc");
        gcPanelEl.setAttribute("data-testid", "sw-gc");
        gcTextEl = el("span", "sw-gc-text", "GC 状态读取中…");
        gcRunButton = el("button", "sw-secondary sw-gc-run", "立即清理");
        gcRunButton.type = "button";
        gcRunButton.setAttribute("data-testid", "sw-gc-run");
        gcRunButton.addEventListener("click", () => void handleGcRun());
        gcPanelEl.append(gcTextEl, gcRunButton);
        queueCard.appendChild(gcPanelEl);

        const markerPanelEl = el("div", "sw-marker");
        markerPanelEl.setAttribute("data-testid", "sw-marker");
        markerTextEl = el("span", "sw-marker-text", "标记状态读取中…");
        markerPanelEl.appendChild(markerTextEl);
        queueCard.appendChild(markerPanelEl);

        const filters = el("div", "sw-filters");
        filters.setAttribute("role", "group");
        filters.setAttribute("aria-label", "按状态筛选队列");
        const filterRefs = {};
        for (const [value, label] of FILTERS) {
          const button = el("button", "sw-filter");
          button.type = "button";
          button.dataset.filter = value;
          button.setAttribute("aria-label", label);
          button.setAttribute("data-testid", "sw-filter-" + value);
          button.setAttribute("aria-pressed", value === filter ? "true" : "false");
          const filterLabel = el("span", "sw-filter-label", label);
          const filterCount = el("span", "sw-filter-count", "—");
          filterCount.setAttribute("aria-hidden", "true");
          button.append(filterLabel, filterCount);
          button.addEventListener("click", () => {
            if (filter === value) return;
            filter = value;
            syncFilters();
            renderQueue();
          });
          filters.appendChild(button);
          filterRefs[value] = { button, count: filterCount };
        }
        queueCard.appendChild(filters);

        const queueBody = el("div", "sw-queue-body");
        queueCard.appendChild(queueBody);
        const queueLive = el("p", "sw-sr-only");
        queueLive.setAttribute("role", "status");
        queueLive.setAttribute("aria-live", "polite");
        queueCard.appendChild(queueLive);
        layout.appendChild(queueCard);
        container.appendChild(layout);

        /* ---------------- shared helpers ---------------- */

        function readConnected() {
          try {
            return !!(host.connection && host.connection.connected);
          } catch {
            return false;
          }
        }

        function updateConnection(force) {
          if (disposed) return;
          const next = readConnected();
          if (!force && next === connected) return;
          connected = next;
          connection.dataset.state = next ? "online" : "offline";
          connectionText.textContent = next ? "已连接" : "未连接";
          connection.title = next ? "与网关的连接正常" : "与网关的连接已断开";
          connection.setAttribute(
            "aria-label",
            next ? "连接状态：已连接" : "连接状态：未连接",
          );
          updateCreateAvailability();
        }

        function setFeedback(text, tone) {
          if (disposed) return;
          feedback.textContent = text || "";
          feedback.dataset.tone = tone || "";
        }

        function setSubmitting(next) {
          submitting = next;
          if (disposed) return;
          addBtn.classList.toggle("is-loading", next);
          addBtn.setAttribute("aria-busy", next ? "true" : "false");
          buttonIcon.hidden = next;
          buttonSpinner.hidden = !next;
          buttonLabel.textContent = next ? "正在安排…" : "安排唤醒";
          updateCreateAvailability();
        }

        function updateCreateAvailability() {
          if (disposed) return;
          const disabled = submitting || !connected;
          addBtn.disabled = disabled;
          addBtn.setAttribute("aria-disabled", disabled ? "true" : "false");
          if (submitting) addBtn.title = "正在安排唤醒…";
          else if (!connected) addBtn.title = "连接断开时无法安排唤醒";
          else addBtn.title = "";
        }

        function updateTimeHint() {
          if (disposed) return;
          timeNote.classList.remove("is-warn");
          if (!atInput.value) {
            timeNote.textContent = "留空表示立即投递。";
            return;
          }
          const date = new Date(atInput.value);
          if (Number.isNaN(date.getTime())) {
            timeNote.textContent = "时间格式无效，请重新选择。";
            timeNote.classList.add("is-warn");
            return;
          }
          if (date.getTime() < Date.now()) {
            timeNote.textContent = "该时间已过，服务端会在下一轮检查时立即投递。";
            timeNote.classList.add("is-warn");
          } else {
            timeNote.textContent = "按本地时间投递；注入器约每 10 秒检查一次。";
          }
        }

        function updateCounter() {
          if (disposed) return;
          const length = Array.from(msg.value).length;
          counter.textContent = length + " 字";
        }

        function updateMessageHelp() {
          if (disposed) return;
          messageHelp.textContent =
            "到点后作为一条消息发送；留空时发送默认消息「" + settings.defaultMessage + "」。";
        }

        function renderPresets() {
          if (disposed) return;
          presets.textContent = "";
          for (const item of settings.quickTimes) {
            const button = el("button", "sw-preset");
            button.type = "button";
            button.dataset.quickId = item.id;
            const label = el("span", "sw-preset-label", item.label || "快捷时间");
            button.appendChild(label);
            if (item.kind === "clock") {
              const when = quickTimeDate(item);
              button.appendChild(
                el("span", "sw-preset-when", when ? fmtLocal(when) : "时间无效"),
              );
            }
            const when = quickTimeDate(item);
            button.title = when ? item.label + " · " + fmtLocal(when) : item.label;
            button.addEventListener("click", () => {
              const date = quickTimeDate(item);
              if (!date) return;
              atInput.value = localInputValue(date);
              updateTimeHint();
            });
            presets.appendChild(button);
          }
          const clearPreset = el("button", "sw-preset", "清空");
          clearPreset.type = "button";
          clearPreset.addEventListener("click", () => {
            atInput.value = "";
            updateTimeHint();
          });
          presets.appendChild(clearPreset);
        }

        function updatePresetTimes() {
          if (disposed) return;
          for (const button of presets.querySelectorAll("[data-quick-id]")) {
            const item = settings.quickTimes.find((candidate) => candidate.id === button.dataset.quickId);
            if (!item || item.kind !== "clock") continue;
            const when = quickTimeDate(item);
            const node = button.querySelector(".sw-preset-when");
            if (node) node.textContent = when ? fmtLocal(when) : "时间无效";
            button.title = when ? item.label + " · " + fmtLocal(when) : item.label;
          }
        }

        function renderSettingsStatus() {
          if (disposed || !settingsStatus) return;
          if (settingsError) {
            settingsStatus.textContent = "设置错误：" + settingsError;
            settingsStatus.dataset.tone = "error";
          } else if (savingSettings) {
            settingsStatus.textContent = "正在保存…";
            settingsStatus.dataset.tone = "";
          } else if (settingsDirty) {
            settingsStatus.textContent = "有未保存的更改";
            settingsStatus.dataset.tone = "warn";
          } else if (settingsLoaded) {
            settingsStatus.textContent = "已保存";
            settingsStatus.dataset.tone = "ok";
          } else {
            settingsStatus.textContent = "";
            settingsStatus.dataset.tone = "";
          }
          if (settingsSave) settingsSave.disabled = savingSettings;
        }

        function markSettingsDirty() {
          settingsDirty = true;
          settingsError = "";
          renderSettingsStatus();
        }

        function quickRow(item, index) {
          const row = el("div", "sw-quick-row");
          row.setAttribute("data-testid", "sw-quick-row");
          row.dataset.index = String(index);

          const label = el("input", "sw-settings-input sw-quick-label");
          label.type = "text";
          label.maxLength = 40;
          label.value = item.label;
          label.setAttribute("aria-label", "快捷项名称");
          label.setAttribute("data-testid", "sw-quick-label");
          label.addEventListener("input", () => {
            item.label = label.value;
            markSettingsDirty();
          });
          row.appendChild(label);

          const kind = el("select", "sw-settings-input sw-quick-kind");
          kind.setAttribute("aria-label", "快捷项类型");
          kind.setAttribute("data-testid", "sw-quick-kind");
          for (const [value, text] of [
            ["relative", "相对时间"],
            ["clock", "下一个时间"],
          ]) {
            const option = el("option", null, text);
            option.value = value;
            kind.appendChild(option);
          }
          kind.value = item.kind;
          kind.addEventListener("change", () => {
            if (kind.value === "clock") {
              item.kind = "clock";
              delete item.amount;
              delete item.unit;
              item.time = item.time || "09:00";
            } else {
              item.kind = "relative";
              delete item.time;
              item.amount = item.amount || 30;
              item.unit = item.unit || "minute";
            }
            markSettingsDirty();
            renderSettingsEditor();
          });
          row.appendChild(kind);

          if (item.kind === "relative") {
            const amount = el("input", "sw-settings-input sw-quick-amount");
            amount.type = "number";
            amount.min = "1";
            amount.step = "1";
            amount.value = String(item.amount || 30);
            amount.setAttribute("aria-label", "数量");
            amount.setAttribute("data-testid", "sw-quick-amount");
            amount.addEventListener("input", () => {
              item.amount = Number(amount.value) || 0;
              markSettingsDirty();
            });
            row.appendChild(amount);

            const unit = el("select", "sw-settings-input sw-quick-unit");
            unit.setAttribute("aria-label", "单位");
            unit.setAttribute("data-testid", "sw-quick-unit");
            for (const [value, text] of [
              ["minute", "分钟"],
              ["hour", "小时"],
              ["day", "天"],
            ]) {
              const option = el("option", null, text);
              option.value = value;
              unit.appendChild(option);
            }
            unit.value = item.unit || "minute";
            unit.addEventListener("change", () => {
              item.unit = unit.value;
              markSettingsDirty();
            });
            row.appendChild(unit);
          } else {
            const time = el("input", "sw-settings-input sw-quick-time");
            time.type = "time";
            time.value = item.time || "09:00";
            time.setAttribute("aria-label", "时间");
            time.setAttribute("data-testid", "sw-quick-time");
            time.addEventListener("input", () => {
              item.time = time.value;
              markSettingsDirty();
            });
            row.appendChild(time);
          }

          const actions = el("div", "sw-quick-actions");
          const up = el("button", "sw-quick-btn", "↑");
          up.type = "button";
          up.setAttribute("aria-label", "上移");
          up.disabled = index === 0;
          up.addEventListener("click", () => moveQuick(index, -1));
          const down = el("button", "sw-quick-btn", "↓");
          down.type = "button";
          down.setAttribute("aria-label", "下移");
          down.disabled = index === settingsDraft.quickTimes.length - 1;
          down.addEventListener("click", () => moveQuick(index, 1));
          const del = el("button", "sw-quick-btn sw-quick-delete", "×");
          del.type = "button";
          del.setAttribute("aria-label", "删除快捷项");
          del.addEventListener("click", () => {
            settingsDraft.quickTimes.splice(index, 1);
            markSettingsDirty();
            renderSettingsEditor();
          });
          actions.append(up, down, del);
          row.appendChild(actions);
          return row;
        }

        function moveQuick(index, delta) {
          const next = index + delta;
          if (next < 0 || next >= settingsDraft.quickTimes.length) return;
          const [item] = settingsDraft.quickTimes.splice(index, 1);
          settingsDraft.quickTimes.splice(next, 0, item);
          markSettingsDirty();
          renderSettingsEditor();
        }

        function addQuickTime() {
          settingsDraft.quickTimes.push({
            id: newQuickId(),
            label: "+30 分钟",
            kind: "relative",
            amount: 30,
            unit: "minute",
          });
          markSettingsDirty();
          renderSettingsEditor();
        }

        function renderSettingsEditor() {
          if (disposed || !settingsQuickList) return;
          settingsDefaultInput.value = settingsDraft.defaultMessage;
          if (settingsGcEnabled) settingsGcEnabled.checked = settingsDraft.gc.enabled;
          if (settingsGcInterval) settingsGcInterval.value = String(settingsDraft.gc.intervalHours);
          if (settingsGcRetention) settingsGcRetention.value = String(settingsDraft.gc.retentionDays);
          if (settingsGcMax) settingsGcMax.value = String(settingsDraft.gc.maxTerminal);
          settingsQuickList.textContent = "";
          settingsDraft.quickTimes.forEach((item, index) => {
            settingsQuickList.appendChild(quickRow(item, index));
          });
          renderSettingsStatus();
        }

        function buildSettingsPanel() {
          const panel = el("details", "sw-settings");
          panel.setAttribute("data-testid", "sw-settings");
          const summary = el("summary", "sw-settings-summary", "快捷时间与默认消息");
          const body = el("div", "sw-settings-body");

          const defaultField = el("label", "sw-settings-field");
          defaultField.appendChild(el("span", "sw-settings-label", "默认消息"));
          settingsDefaultInput = el("input", "sw-settings-input");
          settingsDefaultInput.type = "text";
          settingsDefaultInput.setAttribute("data-testid", "sw-default-message");
          settingsDefaultInput.setAttribute("aria-label", "默认消息");
          settingsDefaultInput.value = settingsDraft.defaultMessage;
          settingsDefaultInput.addEventListener("input", () => {
            settingsDraft.defaultMessage = settingsDefaultInput.value;
            markSettingsDirty();
          });
          defaultField.appendChild(settingsDefaultInput);
          body.appendChild(defaultField);

          const quickHead = el("div", "sw-settings-head");
          quickHead.appendChild(el("span", "sw-settings-label", "快捷时间"));
          const add = el("button", "sw-secondary sw-settings-add", "添加快捷项");
          add.type = "button";
          add.setAttribute("data-testid", "sw-add-quick");
          add.addEventListener("click", addQuickTime);
          quickHead.appendChild(add);
          body.appendChild(quickHead);

          settingsQuickList = el("div", "sw-quick-list");
          settingsQuickList.setAttribute("data-testid", "sw-quick-list");
          body.appendChild(settingsQuickList);

          const gcHead = el("div", "sw-settings-head");
          gcHead.appendChild(el("span", "sw-settings-label", "GC 设置"));
          body.appendChild(gcHead);

          const gcGrid = el("div", "sw-gc-settings");
          const gcEnabledLabel = el("label", "sw-gc-check");
          settingsGcEnabled = el("input");
          settingsGcEnabled.type = "checkbox";
          settingsGcEnabled.setAttribute("data-testid", "sw-gc-enabled");
          settingsGcEnabled.checked = settingsDraft.gc.enabled;
          settingsGcEnabled.addEventListener("change", () => {
            settingsDraft.gc.enabled = settingsGcEnabled.checked;
            markSettingsDirty();
          });
          gcEnabledLabel.append(settingsGcEnabled, el("span", null, "启用自动清理"));
          gcGrid.appendChild(gcEnabledLabel);

          const gcNumber = (labelText, key, testId, min) => {
            const label = el("label", "sw-gc-number");
            label.appendChild(el("span", "sw-settings-label", labelText));
            const input = el("input", "sw-settings-input");
            input.type = "number";
            input.min = String(min);
            input.step = "1";
            input.setAttribute("data-testid", testId);
            input.value = String(settingsDraft.gc[key]);
            input.addEventListener("input", () => {
              settingsDraft.gc[key] = Number(input.value) || 0;
              markSettingsDirty();
            });
            label.appendChild(input);
            gcGrid.appendChild(label);
            return input;
          };
          settingsGcInterval = gcNumber("间隔（小时）", "intervalHours", "sw-gc-interval", 1);
          settingsGcRetention = gcNumber("保留天数", "retentionDays", "sw-gc-retention", 0);
          settingsGcMax = gcNumber("最多保留条数", "maxTerminal", "sw-gc-max", 0);
          body.appendChild(gcGrid);

          const actions = el("div", "sw-settings-actions");
          settingsSave = el("button", "sw-primary sw-settings-save", "保存设置");
          settingsSave.type = "button";
          settingsSave.setAttribute("data-testid", "sw-save-settings");
          settingsSave.addEventListener("click", () => void saveSettings());
          settingsStatus = el("span", "sw-settings-status");
          settingsStatus.setAttribute("data-testid", "sw-settings-status");
          settingsStatus.setAttribute("role", "status");
          actions.append(settingsSave, settingsStatus);
          body.appendChild(actions);

          panel.append(summary, body);
          return panel;
        }

        async function saveSettings() {
          if (disposed || savingSettings) return;
          if (!settingsDraft.defaultMessage.trim()) {
            settingsError = "默认消息不能为空";
            renderSettingsStatus();
            return;
          }
          savingSettings = true;
          settingsError = "";
          renderSettingsStatus();
          try {
            const result = await host.request("sessionwakes.settings.set", {
              settings: cloneSettings(settingsDraft),
            });
            if (disposed) return;
            settings = cloneSettings(result && result.settings);
            settingsDraft = cloneSettings(settings);
            settingsLoaded = true;
            settingsDirty = false;
            applySettings();
            void refreshGcStatus();
            renderSettingsEditor();
          } catch (error) {
            if (disposed) return;
            settingsError = errorText(error);
            renderSettingsStatus();
          } finally {
            savingSettings = false;
            if (!disposed) renderSettingsStatus();
          }
        }

        async function loadSettings() {
          try {
            const result = await host.request("sessionwakes.settings.get", {});
            if (disposed) return;
            settings = cloneSettings(result && result.settings);
            settingsDraft = cloneSettings(settings);
            settingsLoaded = true;
            settingsError = "";
            applySettings();
            renderSettingsEditor();
          } catch (error) {
            if (disposed) return;
            settingsError = errorText(error);
            renderSettingsEditor();
          }
        }

        function applySettings() {
          msg.placeholder = settings.defaultMessage;
          updateMessageHelp();
          renderPresets();
          updateCounter();
        }

        function updateSelectedKeyInfo() {
          if (disposed) return;
          const key = selectedKey || select.value || "";
          keyCode.textContent = key || "尚未选择会话";
          keyCode.title = key;
          select.title = key;
          keyLine.classList.toggle("is-empty", !key);
          scopeBanner.hidden = !scopedKey;
          scopeText.textContent = scopedKey ? "当前会话：「" + sessionTitle(scopedKey) + "」 · " + shortKey(scopedKey) : "";
          scopeText.title = scopedKey;
        }

        function sessionTitle(key) {
          const row = key ? sessionLookup.get(String(key)) : null;
          const name = row && row.displayName != null ? String(row.displayName).trim() : "";
          return name || "未命名会话";
        }

        function sessionAgentId(key) {
          const row = key ? sessionLookup.get(String(key)) : null;
          if (row && row.agentId != null && String(row.agentId).trim()) {
            return String(row.agentId).trim();
          }
          const match = /^agent:([^:]+):/.exec(String(key || ""));
          return match ? match[1] : "";
        }

        function sessionHref(key) {
          const match = /^agent:([^:]+):(.+)$/.exec(String(key || ""));
          if (!match) return "";
          const agentId = sessionAgentId(key) || match[1];
          const baseRaw = host && typeof host.basePath === "string" ? host.basePath : "";
          const base = baseRaw && baseRaw !== "/" ? baseRaw.replace(/\/+$/, "") : "";
          const prefix = base + "/chat/" + encodeURIComponent(agentId);
          const rest = match[2];
          if (!rest || rest === "main") return prefix;
          const encodeSegment = (segment) => {
            if (segment === ".") return "~dot";
            if (segment === "..") return "~dotdot";
            const escaped = segment.startsWith("~") ? "~" + segment : segment;
            return encodeURIComponent(escaped);
          };
          const parts = rest.split(":");
          if (parts.length === 1) {
            return prefix + "/~key/" + encodeSegment(parts[0]);
          }
          return prefix + "/" + parts.map(encodeSegment).join("/");
        }

        function fillSessions(force) {
          if (disposed) return;
          let rows = [];
          try {
            rows = (host.sessions && host.sessions.rows) || [];
          } catch {
            rows = [];
          }
          if (disposed) return;

          const all = [];
          if (Array.isArray(rows)) {
            for (const row of rows) {
              if (row && row.key) all.push(row);
            }
          }
          sessionLookup = new Map();
          for (const row of all) sessionLookup.set(String(row.key), row);

          const sorted = all
            .slice()
            .sort((a, b) => updatedAtMs(b.updatedAt) - updatedAtMs(a.updatedAt))
            .slice(0, 200);
          const signature = sorted
            .map(
              (row) =>
                String(row.key) +
                "\u0000" +
                (row.displayName == null ? "" : String(row.displayName)),
            )
            .join("\u0001");

          if (!force && signature === sessionSignature) {
            updateSelectedKeyInfo();
            return;
          }
          sessionSignature = signature;

          const hadFocus = document.activeElement === select;
          const current = selectedKey || select.value || "";
          select.textContent = "";

          const emptyOption = el("option", null, "选择目标会话…");
          emptyOption.value = "";
          emptyOption.selected = !current;
          select.appendChild(emptyOption);

          let found = false;
          for (const row of sorted) {
            const key = String(row.key);
            const name = row.displayName == null ? "" : String(row.displayName).trim();
            const option = el("option");
            option.value = key;
            option.textContent = name ? name + " · " + shortKey(key) : shortKey(key);
            option.title = key;
            if (key === current) {
              option.selected = true;
              found = true;
            }
            select.appendChild(option);
          }

          if (current && !found) {
            const option = el(
              "option",
              null,
              "已选会话（不在当前列表）· " + shortKey(current),
            );
            option.value = current;
            option.title = current;
            option.selected = true;
            select.appendChild(option);
          }

          selectedKey = current;
          updateSelectedKeyInfo();
          if (hadFocus) select.focus({ preventScroll: true });
        }

        function scopedWakes() {
          return scopedKey ? wakes.filter((wake) => wake.key === scopedKey) : wakes;
        }

        function applyScope(value) {
          if (disposed) return;
          const next = sessionKeyValue(value);
          if (next === scopedKey) return;
          scopedKey = next;
          if (next) selectedKey = next;
          fillSessions(true);
          renderQueue();
        }

        function navigateScope(key) {
          applyScope(key);
          if (host.navigation && typeof host.navigation.openPage === "function") {
            host.navigation.openPage({ id: "session-wakes", params: key ? { sessionKey: key } : {} }, { replace: true });
          }
        }

        function countStatuses() {
          const visible = scopedWakes();
          const counts = { all: visible.length, pending: 0, fired: 0, failed: 0 };
          for (const wake of visible) {
            const status = statusOf(wake);
            if (status === "pending" || status === "fired" || status === "failed") {
              counts[status] += 1;
            }
          }
          return counts;
        }

        function syncFilters() {
          if (disposed) return;
          const counts = countStatuses();
          for (const [value] of FILTERS) {
            const ref = filterRefs[value];
            if (!ref) continue;
            ref.button.setAttribute("aria-pressed", value === filter ? "true" : "false");
            ref.count.textContent = loadedOnce ? String(counts[value] || 0) : "—";
          }
        }

        function updateMetrics() {
          if (disposed) return;
          const counts = countStatuses();
          for (const key of ["pending", "fired", "failed"]) {
            metricValues[key].textContent = loadedOnce ? String(counts[key] || 0) : "—";
          }
        }

        function updateRefreshUi() {
          if (disposed) return;
          refreshBtn.disabled = listInFlight;
          refreshBtn.classList.toggle("is-spinning", listInFlight);
          refreshBtn.setAttribute("aria-busy", listInFlight ? "true" : "false");
          refreshBtn.setAttribute(
            "aria-label",
            listInFlight ? "正在刷新队列" : "刷新队列",
          );
          refreshBtn.title = listInFlight ? "正在刷新队列" : "刷新队列";

          if (listInFlight) {
            updated.textContent = loadedOnce ? "正在刷新…" : "正在同步…";
          } else if (lastLoadedAt) {
            updated.textContent =
              "更新于 " + fmtClock(lastLoadedAt) + (listError ? " · 刷新失败" : "");
          } else if (listError) {
            updated.textContent = "同步失败";
          } else {
            updated.textContent = "尚未同步";
          }

          queueBody.setAttribute(
            "aria-busy",
            !loadedOnce && listInFlight ? "true" : "false",
          );
        }

        function renderGcStatus() {
          if (disposed || !gcPanelEl || !gcTextEl) return;
          gcRunButton.disabled = gcRunning || !gcStatus;
          gcRunButton.setAttribute("aria-busy", gcRunning ? "true" : "false");
          gcRunButton.textContent = gcRunning ? "正在清理…" : "立即清理";
          if (gcError) {
            gcPanelEl.dataset.tone = "error";
            gcTextEl.textContent = "GC 状态不可用：" + gcError;
            gcTextEl.title = gcError;
            return;
          }
          if (!gcStatus) {
            gcPanelEl.dataset.tone = "";
            gcTextEl.textContent = "GC 状态读取中…";
            gcTextEl.title = "";
            return;
          }
          const counts = gcStatus.counts || {};
          const policy =
            (gcStatus.retentionDays > 0 ? "保留 " + gcStatus.retentionDays + " 天" : "不按天数清理") +
            " / " +
            (gcStatus.maxTerminal > 0 ? "最多 " + gcStatus.maxTerminal + " 条" : "不限条数");
          const last = gcStatus.lastRunAt ? fmtLocal(new Date(gcStatus.lastRunAt)) : "尚未运行";
          const next = gcStatus.enabled
            ? gcStatus.nextRunAt
              ? fmtLocal(new Date(gcStatus.nextRunAt))
              : "待定"
            : "已禁用";
          gcPanelEl.dataset.tone = gcStatus.lastError ? "error" : gcStatus.enabled ? "ok" : "muted";
          gcTextEl.textContent =
            "GC " +
            (gcStatus.enabled ? "已启用" : "已禁用") +
            " · " +
            policy +
            " · 上次 " +
            last +
            " 清理 " +
            (Number(gcStatus.lastRemoved) || 0) +
            " 条 · 下次 " +
            next +
            " · 待唤醒 " +
            (counts.pending || 0) +
            " / 已投递 " +
            (counts.fired || 0) +
            " / 失败 " +
            (counts.failed || 0);
          if (gcStatus.lastError) gcTextEl.textContent += " · 错误：" + gcStatus.lastError;
          gcTextEl.title = gcTextEl.textContent;
        }

        async function refreshGcStatus() {
          try {
            const result = await host.request("sessionwakes.gc.status", {});
            if (disposed) return;
            gcStatus = result && result.gc ? result.gc : null;
            gcError = "";
          } catch (error) {
            if (disposed) return;
            gcError = errorText(error);
          }
          renderGcStatus();
        }

        async function handleGcRun() {
          if (disposed || gcRunning) return;
          if (typeof window.confirm === "function" && !window.confirm("确定立即清理已投递的历史记录吗？")) return;
          gcRunning = true;
          gcError = "";
          renderGcStatus();
          try {
            const result = await host.request("sessionwakes.gc.run", {});
            if (disposed) return;
            gcStatus = result && result.gc ? result.gc : null;
            gcError = result && result.error ? String(result.error) : "";
          } catch (error) {
            if (disposed) return;
            gcError = errorText(error);
          } finally {
            gcRunning = false;
            if (!disposed) {
              renderGcStatus();
              requestQueueRefresh();
            }
          }
        }

        function renderMarkerStatus() {
          if (disposed || !markerTextEl) return;
          if (markerError) {
            markerTextEl.textContent = "标记状态不可用：" + markerError;
            markerTextEl.title = markerError;
            return;
          }
          if (!markerStatus) {
            markerTextEl.textContent = "标记状态读取中…";
            markerTextEl.title = "";
            return;
          }
          const last = markerStatus.lastReconcileAt
            ? fmtLocal(new Date(markerStatus.lastReconcileAt))
            : "尚未同步";
          let text =
            "标记 " +
            (markerStatus.marked || 0) +
            " 个会话 · 已应用 " +
            (markerStatus.applied || 0) +
            " · detached " +
            (markerStatus.detached || 0) +
            " · 上次同步 " +
            last;
          if (markerStatus.lastError) text += " · 错误：" + markerStatus.lastError;
          markerTextEl.textContent = text;
          markerTextEl.title = text;
        }

        async function refreshMarkerStatus() {
          try {
            const result = await host.request("sessionwakes.markers.status", {});
            if (disposed) return;
            markerStatus = result && result.status ? result.status : null;
            markerError = "";
          } catch (error) {
            if (disposed) return;
            markerError = errorText(error);
          }
          renderMarkerStatus();
        }

        function sortedWakes() {
          return scopedWakes()
            .filter((wake) => filter === "all" || statusOf(wake) === filter)
            .slice()
            .sort((a, b) => {
              const aPending = statusOf(a) === "pending" ? 0 : 1;
              const bPending = statusOf(b) === "pending" ? 0 : 1;
              if (aPending !== bPending) return aPending - bPending;
              if (aPending === 0) {
                const aTime = a.deliverAt ? Date.parse(a.deliverAt) : -Infinity;
                const bTime = b.deliverAt ? Date.parse(b.deliverAt) : -Infinity;
                const safeA = Number.isNaN(aTime) ? Infinity : aTime;
                const safeB = Number.isNaN(bTime) ? Infinity : bTime;
                if (safeA !== safeB) return safeA - safeB;
                return (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
              }
              return (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
            });
        }

        function renderBanner(tone, text, actionLabel, action) {
          const banner = el("div", "sw-banner");
          banner.dataset.tone = tone;
          const iconWrap = el("span", "sw-banner-icon");
          iconWrap.setAttribute("aria-hidden", "true");
          iconWrap.appendChild(alertIcon("sw-icon"));
          const copy = el("div", "sw-banner-copy");
          copy.appendChild(el("span", "sw-banner-text", text));
          if (action) {
            const button = el("button", "sw-banner-action", actionLabel);
            button.type = "button";
            button.addEventListener("click", action);
            copy.appendChild(button);
          }
          banner.append(iconWrap, copy);
          return banner;
        }

        function renderState(tone, icon, headingText, detailText, actionLabel, action) {
          const state = el("div", "sw-state");
          if (tone) state.dataset.tone = tone;
          const iconWrap = el("span", "sw-state-icon");
          iconWrap.setAttribute("aria-hidden", "true");
          iconWrap.appendChild(icon);
          const heading = el("strong", "sw-state-title", headingText);
          const detail = el("p", "sw-state-detail", detailText);
          state.append(iconWrap, heading, detail);
          if (action) {
            const button = el("button", "sw-secondary", actionLabel);
            button.type = "button";
            button.addEventListener("click", action);
            state.appendChild(button);
          }
          return state;
        }

        function whenNode(wake) {
          const status = statusOf(wake);
          const planned = parseDate(wake.deliverAt);
          const fired = parseDate(wake.firedAt);
          const created = parseDate(wake.createdAt);
          const item = el("span", "sw-meta-item");
          const iconWrap = el("span", "sw-meta-icon");
          iconWrap.setAttribute("aria-hidden", "true");
          iconWrap.appendChild(clockIcon("sw-icon sw-icon--xs"));
          item.appendChild(iconWrap);

          let label = "立即投递";
          let moment = null;
          if (status === "fired" && fired) {
            label = "投递于 " + fmtLocal(fired);
            moment = fired;
          } else if (planned) {
            label = "计划 " + fmtLocal(planned);
            moment = planned;
          } else if (status === "fired") {
            label = "已投递";
          }

          const time = el("time", "sw-meta-strong", label);
          if (moment) time.dateTime = moment.toISOString();
          item.appendChild(time);

          if (status === "pending" && planned) {
            const diff = planned.getTime() - Date.now();
            const hint = el("span", "sw-meta-hint");
            if (wake.runNowAt || triggered.has(String(wake.id))) hint.textContent = "已请求立即触发，等待投递";
            else if (diff >= 60000) hint.textContent = "约 " + fmtDuration(diff) + "后";
            else if (diff > 0) hint.textContent = "不到 1 分钟后";
            else hint.textContent = "已到期，等待投递";
            item.appendChild(hint);
          }

          const titleParts = [];
          if (created) titleParts.push("创建于 " + created.toLocaleString("zh-CN"));
          if (planned) titleParts.push("计划 " + planned.toLocaleString("zh-CN"));
          if (fired) titleParts.push("投递 " + fired.toLocaleString("zh-CN"));
          if (titleParts.length) item.title = titleParts.join(" · ");
          return item;
        }

        function rowElement(wake) {
          const status = statusOf(wake);
          const id = wake.id == null ? "" : String(wake.id);
          const key = wake.key == null ? "" : String(wake.key);
          const row = el("li", "sw-row");
          row.dataset.status = status;
          if (id) row.dataset.wakeId = id;

          const top = el("div", "sw-row-top");
          const session = el("div", "sw-row-session");
          const name = sessionTitle(key);
          const linkable = Boolean(key);
          const nameEl = el(
            linkable ? "a" : "span",
            linkable ? "sw-row-title sw-session-link" : "sw-row-title",
            name,
          );
          nameEl.title = name;
          if (linkable) {
            const href = sessionHref(key);
            if (href) nameEl.href = href;
            nameEl.setAttribute("aria-label", "打开会话「" + name + "」");
            nameEl.addEventListener("click", (event) => {
              if (host.sessions && typeof host.sessions.open === "function") {
                event.preventDefault();
                const agentId = sessionAgentId(key);
                host.sessions.open(agentId ? { sessionKey: key, agentId } : { sessionKey: key });
              }
            });
          }
          const keyEl = el("code", "sw-row-key", key ? shortKey(key) : "（缺少会话键）");
          if (key) keyEl.title = key;
          session.append(nameEl, keyEl);

          const pill = el("span", "sw-pill");
          pill.dataset.status = status;
          const pillDot = el("span", "sw-pill-dot");
          pillDot.setAttribute("aria-hidden", "true");
          pill.append(pillDot, el("span", null, statusLabel(wake)));

          const del = el("button", "sw-del");
          del.type = "button";
          del.setAttribute("data-action", "delete");
          del.setAttribute(
            "aria-label",
            "删除「" + name + "」的这条唤醒",
          );
          del.title = "删除这条唤醒";
          del.appendChild(trashIcon("sw-icon"));
          if (deleting.has(id)) {
            del.disabled = true;
            del.classList.add("is-busy");
            del.setAttribute("aria-busy", "true");
          }
          del.addEventListener("click", () => {
            void handleDelete(wake, id, del);
          });
          top.append(session, pill, del);

          const message = el(
            "p",
            "sw-row-message",
            wake.message == null || wake.message === ""
              ? "（空消息）"
              : String(wake.message),
          );

          const meta = el("div", "sw-row-meta");
          meta.appendChild(whenNode(wake));
          const attempts = el("span", "sw-meta-item");
          const attemptsIcon = el("span", "sw-meta-icon");
          attemptsIcon.setAttribute("aria-hidden", "true");
          attemptsIcon.appendChild(refreshIcon("sw-icon sw-icon--xs"));
          attempts.appendChild(attemptsIcon);
          attempts.appendChild(
            el("span", null, "尝试 " + String(Number(wake.attempts) || 0) + " 次"),
          );
          meta.appendChild(attempts);
          const reuse = el("button", "sw-secondary sw-reuse", "复用消息");
          reuse.type = "button";
          reuse.setAttribute("data-action", "reuse");
          reuse.setAttribute("aria-label", "复用「" + name + "」的消息");
          reuse.addEventListener("click", () => handleReuse(wake));
          meta.appendChild(reuse);
          if (id && status === "pending" && !wake.runNowAt && !triggered.has(id) &&
              wake.retryable !== false && !wake.runId && (Number(wake.attempts) || 0) < 3 &&
              Date.parse(wake.deliverAt) > Date.now()) {
            const run = el("button", "sw-secondary", "立即触发");
            run.type = "button";
            run.disabled = triggering.has(id) || deleting.has(id);
            if (triggering.has(id)) run.setAttribute("aria-busy", "true");
            run.addEventListener("click", () => { void handleRunNow(id); });
            meta.appendChild(run);
          }

          row.append(top, message, meta);
          if (triggerErrors.has(id)) {
            row.appendChild(el("p", "sw-row-error", "立即触发失败：" + triggerErrors.get(id)));
          }

          if (wake.lastError) {
            const details = el("details", "sw-row-details");
            const summary = el(
              "summary",
              null,
              status === "failed" ? "查看失败原因" : "查看上次错误",
            );
            const detail = el("pre", "sw-row-detail", String(wake.lastError));
            details.append(summary, detail);
            row.appendChild(details);
          }

          const deleteError = id ? deleteErrors.get(id) : "";
          if (deleteError) {
            const error = el("p", "sw-row-error", "删除失败：" + deleteError);
            row.appendChild(error);
          }

          return row;
        }

        function captureRowFocus() {
          const active = document.activeElement;
          if (!active || !queueBody.contains(active) || !active.closest) return null;
          const row = active.closest("[data-wake-id]");
          if (!row) return null;
          return {
            id: row.getAttribute("data-wake-id"),
            action: active.getAttribute("data-action") || "",
          };
        }

        function restoreRowFocus(state) {
          if (!state || disposed) return;
          const rows = queueBody.querySelectorAll("[data-wake-id]");
          for (const row of rows) {
            if (row.getAttribute("data-wake-id") !== state.id) continue;
            const target = state.action
              ? row.querySelector('[data-action="' + state.action + '"]')
              : row;
            if (target && typeof target.focus === "function") {
              target.focus({ preventScroll: true });
            }
            return;
          }
        }

        function renderQueue() {
          if (disposed) return;
          const focusState = captureRowFocus();
          syncFilters();
          updateMetrics();
          updateRefreshUi();
          queueBody.textContent = "";

          if (!loadedOnce) {
            if (listError && !connected) {
              queueBody.appendChild(
                renderState(
                  "error",
                  alertIcon("sw-icon sw-icon--state"),
                  "尚未连接到网关",
                  "与网关的连接已断开。恢复连接后，队列会自动重新同步。",
                  "重试",
                  () => requestQueueRefresh(),
                ),
              );
            } else if (listError) {
              queueBody.appendChild(
                renderState(
                  "error",
                  alertIcon("sw-icon sw-icon--state"),
                  "队列加载失败",
                  listError,
                  "重试",
                  () => requestQueueRefresh(),
                ),
              );
            } else {
              const state = el("div", "sw-state");
              const spinner = el("span", "sw-spinner sw-spinner--lg");
              spinner.setAttribute("aria-hidden", "true");
              state.append(
                spinner,
                el("strong", "sw-state-title", "正在读取唤醒队列…"),
                el("p", "sw-state-detail", "正在向网关请求最新数据。"),
              );
              state.setAttribute("role", "status");
              queueBody.appendChild(state);
            }
            restoreRowFocus(focusState);
            return;
          }

          if (!connected) {
            queueBody.appendChild(
              renderBanner(
                "warn",
                "连接已断开，队列可能不是最新。",
                "重试",
                () => requestQueueRefresh(),
              ),
            );
          }
          if (listError) {
            queueBody.appendChild(
              renderBanner(
                "error",
                "刷新失败，正在显示上次同步的数据：" + listError,
                "重试",
                () => requestQueueRefresh(),
              ),
            );
          }

          const list = sortedWakes();
          if (!list.length) {
            if (!scopedWakes().length) {
              queueBody.appendChild(
                renderState(
                  "empty",
                  inboxIcon("sw-icon sw-icon--state"),
                  scopedKey ? "这个会话还没有唤醒任务" : "队列还是空的",
                  "在「安排唤醒」表单里安排第一条任务，到点后会自动投递。",
                ),
              );
            } else {
              const activeLabel =
                (FILTERS.find(([value]) => value === filter) || [null, "该状态"])[1];
              queueBody.appendChild(
                renderState(
                  "empty",
                  inboxIcon("sw-icon sw-icon--state"),
                  "没有匹配的唤醒",
                  "当前筛选为「" + activeLabel + "」，换一个筛选条件试试。",
                  "查看全部",
                  () => {
                    filter = "all";
                    syncFilters();
                    renderQueue();
                    filterRefs.all.button.focus({ preventScroll: true });
                  },
                ),
              );
            }
            restoreRowFocus(focusState);
            return;
          }

          const listEl = el("ul", "sw-rows");
          for (const wake of list) listEl.appendChild(rowElement(wake));
          queueBody.appendChild(listEl);
          restoreRowFocus(focusState);
        }

        async function refreshQueue() {
          if (disposed) return;
          if (listInFlight) {
            listQueued = true;
            return;
          }
          listInFlight = true;
          const seq = ++listSeq;
          updateRefreshUi();
          if (!loadedOnce) renderQueue();

          try {
            const result = await host.request("sessionwakes.wakes.list", {});
            if (disposed || seq !== listSeq) return;
            wakes =
              result && Array.isArray(result.wakes)
                ? result.wakes.filter(
                    (wake) =>
                      wake &&
                      typeof wake === "object" &&
                      !removedIds.has(String(wake.id)),
                  )
                : [];
            loadedOnce = true;
            listError = null;
            lastLoadedAt = new Date();
          } catch (error) {
            if (disposed || seq !== listSeq) return;
            listError = errorText(error);
          } finally {
            if (seq === listSeq) {
              listInFlight = false;
              if (!disposed) {
                renderQueue();
                if (listQueued) {
                  listQueued = false;
                  requestQueueRefresh();
                }
              } else {
                listQueued = false;
              }
            }
          }
        }

        function requestQueueRefresh() {
          if (disposed) return;
          if (listInFlight) {
            listQueued = true;
            return;
          }
          void refreshQueue();
        }

        function findDeleteButton(id) {
          const rows = queueBody.querySelectorAll("[data-wake-id]");
          for (const row of rows) {
            if (row.getAttribute("data-wake-id") === String(id)) {
              return row.querySelector(".sw-del");
            }
          }
          return null;
        }

        async function handleRunNow(id) {
          if (disposed || triggering.has(id) || triggered.has(id) || deleting.has(id)) return;
          triggering.add(id);
          triggerErrors.delete(id);
          renderQueue();
          try {
            const result = await host.request("sessionwakes.wakes.runNow", { id });
            if (disposed) return;
            if (result?.queued !== true) throw new Error("这条唤醒已不符合立即触发条件");
            triggered.add(id);
            queueLive.textContent = "已请求立即触发这条唤醒。";
          } catch (error) {
            if (disposed) return;
            triggerErrors.set(id, errorText(error));
            queueLive.textContent = "立即触发失败：" + errorText(error);
          } finally {
            triggering.delete(id);
            if (!disposed) {
              renderQueue();
              requestQueueRefresh();
            }
          }
        }

        function handleReuse(wake) {
          if (disposed) return;
          if (msg.value.trim()) {
            setFeedback("请先手动清空当前消息", "error");
            msg.focus();
            return;
          }
          msg.value = wake && wake.message != null ? String(wake.message) : "";
          updateCounter();
          setFeedback("已填入历史消息。", "success");
          msg.focus({ preventScroll: true });
          try {
            msg.scrollIntoView({ block: "nearest" });
          } catch {
            // ignore scrolling failures
          }
        }

        async function handleDelete(wake, id, button) {
          if (disposed || !id || deleting.has(id)) return;
          deleting.add(id);
          deleteErrors.delete(id);
          button.disabled = true;
          button.classList.add("is-busy");
          button.setAttribute("aria-busy", "true");

          try {
            const result = await host.request("sessionwakes.wakes.delete", {
              id: id,
            });
            if (disposed) return;
            if (result && result.removed === false) {
              throw new Error("该唤醒已不存在，可能已被删除");
            }
            removedIds.add(id);
            wakes = wakes.filter((item) => String(item.id) !== id);
            deleteErrors.delete(id);
            const active = document.activeElement;
            const keepFocus =
              !!active &&
              active !== document.body &&
              !queueBody.contains(active);
            renderQueue();
            if (!keepFocus) refreshBtn.focus({ preventScroll: true });
            queueLive.textContent = "已删除这条唤醒。";
            requestQueueRefresh();
          } catch (error) {
            if (disposed) return;
            deleting.delete(id);
            deleteErrors.set(id, errorText(error));
            renderQueue();
            queueLive.textContent = "删除失败：" + errorText(error);
          } finally {
            deleting.delete(id);
            if (!disposed) {
              const currentButton = findDeleteButton(id);
              if (currentButton) {
                currentButton.disabled = false;
                currentButton.classList.remove("is-busy");
                currentButton.removeAttribute("aria-busy");
              }
            }
          }
        }

        async function submitWake() {
          if (disposed || submitting) return;
          setFeedback("", "");

          if (!connected) {
            setFeedback("当前与网关断开，无法安排唤醒。", "error");
            return;
          }

          const key = select.value || selectedKey || "";
          selectedKey = key;
          if (!key) {
            setFeedback("请先选择目标会话。", "error");
            select.focus();
            return;
          }

          const rawMessage = msg.value;
          const message = rawMessage.trim() ? rawMessage : settings.defaultMessage;
          if (!message || !message.trim()) {
            setFeedback("请填写消息，或先在设置里配置默认消息。", "error");
            msg.focus();
            return;
          }
          const params = { key: key, message: message };
          let past = false;

          if (atInput.value) {
            const date = new Date(atInput.value);
            if (Number.isNaN(date.getTime())) {
              setFeedback("时间格式无效，请重新选择。", "error");
              atInput.focus();
              return;
            }
            past = date.getTime() < Date.now();
            params.deliverAt = date.toISOString();
          }

          setSubmitting(true);
          try {
            await host.request("sessionwakes.wakes.create", params);
            if (disposed) return;
            setFeedback(
              past
                ? "已加入队列。所选时间已过，将在下一轮检查时立即投递。"
                : "已加入队列。注入器约每 10 秒检查一次，到点后自动投递。",
              "success",
            );
            atInput.value = "";
            updateTimeHint();
            msg.value = "";
            updateCounter();
            requestQueueRefresh();
          } catch (error) {
            if (disposed) return;
            setFeedback("安排失败：" + errorText(error), "error");
          } finally {
            submitting = false;
            if (!disposed) setSubmitting(false);
          }
        }

        /* ---------------- events ---------------- */

        select.addEventListener("change", () => {
          selectedKey = select.value;
          if (scopedKey) navigateScope(selectedKey);
          updateSelectedKeyInfo();
        });
        atInput.addEventListener("input", updateTimeHint);
        atInput.addEventListener("change", updateTimeHint);
        msg.addEventListener("input", updateCounter);
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          void submitWake();
        });
        refreshBtn.addEventListener("click", () => {
          requestQueueRefresh();
        });

        /* ---------------- polling / lifecycle ---------------- */

        function scheduleNextPoll() {
          if (disposed) return;
          if (pollTimer) clearTimeout(pollTimer);
          pollTimer = setTimeout(tick, 20000);
        }

        async function tick() {
          if (disposed) return;
          pollTimer = null;
          scheduleNextPoll();
          updateConnection();
          fillSessions(false);
          updatePresetTimes();
          try {
            await refreshQueue();
            await refreshGcStatus();
            await refreshMarkerStatus();
          } catch {
            // refreshQueue owns its error state; never break the polling chain
          }
        }

        function stop() {
          if (disposed) return;
          disposed = true;
          if (pollTimer) {
            clearTimeout(pollTimer);
            pollTimer = null;
          }
          try {
            if (ctx && ctx.signal) {
              ctx.signal.removeEventListener("abort", stop);
            }
          } catch {
            // ignore
          }
          try {
            if (container.dataset.swMount === uid) container.textContent = "";
          } catch {
            // ignore
          }
        }

        updateConnection(true);
        fillSessions(true);
        updateTimeHint();
        updateCounter();
        renderPresets();
        renderSettingsEditor();
        renderGcStatus();
        renderMarkerStatus();
        renderQueue();

        if (ctx && ctx.signal) {
          if (ctx.signal.aborted) stop();
          else ctx.signal.addEventListener("abort", stop, { once: true });
        }

        if (!disposed) {
          void loadSettings();
          void tick();
        }

        return {
          update(nextContext) {
            applyScope(nextContext && nextContext.props && nextContext.props.sessionKey);
          },
          dispose() {
            stop();
            try {
              if (container.dataset.swMount === uid) {
                container.classList.remove("sw-root");
                delete container.dataset.swMount;
                container.remove();
              }
            } catch {
              // ignore
            }
          },
        };
      },
    };

    try {
      const disposePage = host.ui.registerPage(page);
      if (typeof disposePage === "function") disposers.push(disposePage);
    } catch (error) {
      try {
        console.warn("[session-wakes] registerPage failed: " + String(error));
      } catch {
        // ignore logging failures
      }
    }
    if (typeof host.ui.registerAction === "function" && host.navigation && typeof host.navigation.openPage === "function") {
      const actionKey = (context) => sessionKeyValue(context && (context.sessionKey || (context.session && context.session.key)));
      const disposeAction = host.ui.registerAction({
        id: "wake-settings",
        label: "唤醒设置",
        placement: "session",
        resolve(context) { return { hidden: !actionKey(context) }; },
        run(context) {
          const key = actionKey(context);
          if (!key || (context.signal && context.signal.aborted)) return;
          host.navigation.openPage({ id: "session-wakes", params: { sessionKey: key } });
        },
      });
      if (typeof disposeAction === "function") disposers.push(disposeAction);
    }
    try {
      if (typeof host.ui.invalidate === "function") host.ui.invalidate();
    } catch {
      // invalidate is best-effort; the page is already registered
    }

    return () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // ignore
        }
      }
    };
  },
});
