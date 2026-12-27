/**
 * CLIProxyAPI 额度明细仪表盘前端逻辑（兼容 Magpie sandbox="allow-scripts"）。
 * - 剩余额度优先视角 + 进度条水位告警 + 精确重置时间与倒计时
 * - 额度趋势 Sparkline + 消耗速率/耗尽预测
 * - 单账号独立刷新、账号详情与本地备注、低额度置顶、最近请求流水、一键复制脱敏摘要
 */
(() => {
  const PAGE_TOKEN =
    document.querySelector('meta[name="cliproxy-token"]')?.getAttribute("content") || "";

  const FAMILY_META = {
    codex: { badge: "CDX", label: "Codex" },
    claude: { badge: "CLD", label: "Claude" },
    antigravity: { badge: "AGY", label: "Antigravity" },
    "gemini-cli": { badge: "GEM", label: "Gemini" },
    other: { badge: "API", label: "其他" },
  };

  const ALL_INSTANCES_ID = "__all__";

  const state = {
    instances: [],
    currentInstanceId: "",
    snapshot: null,
    overview: null,
    poolSummary: null,
    prefs: { lowQuotaThreshold: 20, pinLowQuota: true, aliases: {} },
    viewPrefs: { sortBy: "priority", onlyAlerts: false, autoRefreshSec: 0 },
    familyFilter: "all",
    searchQuery: "",
    showDisabled: true,
    loading: false,
    deleteArmed: false,
    deleteTimer: null,
    authDeleteArmed: false,
    authDeleteTimer: null,
    batchDisableArmed: false,
    batchDisableTimer: null,
    batchEnableArmed: false,
    batchEnableTimer: null,
    autoRefreshTimer: null,
    editingInstanceId: "",
    detailAccountName: "",
    detailInstanceId: "",
    lastAccountRanking: [],
    lastAccountRankingInstanceId: "",
    lastRequestsLoadedInstanceId: "",
    logLatestTimestamp: 0,
    logEntries: [],
    logSeenFingerprints: new Set(),
    logLevel: "all",
    logSearch: "",
    logAutoFollow: false,
    logFollowTimer: null,
    logsLoading: false,
    logHasLoaded: false,
    logSearchTimer: null,
  };

  const els = {
    apiVersionBadge: document.getElementById("apiVersionBadge"),
    instanceSelect: document.getElementById("instanceSelect"),
    autoRefreshSelect: document.getElementById("autoRefreshSelect"),
    sortSelect: document.getElementById("sortSelect"),
    thresholdSelect: document.getElementById("thresholdSelect"),
    onlyAlertsToggle: document.getElementById("onlyAlertsToggle"),
    uploadAuthBtn: document.getElementById("uploadAuthBtn"),
    exportBtn: document.getElementById("exportBtn"),
    copySummaryBtn: document.getElementById("copySummaryBtn"),
    addInstanceBtn: document.getElementById("addInstanceBtn"),
    editInstanceBtn: document.getElementById("editInstanceBtn"),
    deleteInstanceBtn: document.getElementById("deleteInstanceBtn"),
    emptyAddBtn: document.getElementById("emptyAddBtn"),
    refreshBtn: document.getElementById("refreshBtn"),
    statusBanner: document.getElementById("statusBanner"),
    emptyState: document.getElementById("emptyState"),
    dashboard: document.getElementById("dashboard"),
    summaryGrid: document.getElementById("summaryGrid"),
    allInstancesSection: document.getElementById("allInstancesSection"),
    allInstancesGrid: document.getElementById("allInstancesGrid"),
    riskAlertBanner: document.getElementById("riskAlertBanner"),
    familyChips: document.getElementById("familyChips"),
    searchInput: document.getElementById("searchInput"),
    pinLowQuotaLabel: document.getElementById("pinLowQuotaLabel"),
    pinLowQuotaToggle: document.getElementById("pinLowQuotaToggle"),
    pinLowQuotaHint: document.getElementById("pinLowQuotaHint"),
    showDisabledToggle: document.getElementById("showDisabledToggle"),
    batchBar: document.getElementById("batchBar"),
    batchDisableBtn: document.getElementById("batchDisableBtn"),
    batchEnableBtn: document.getElementById("batchEnableBtn"),
    accountsGrid: document.getElementById("accountsGrid"),
    usageSection: document.getElementById("usageSection"),
    modelUsageBody: document.getElementById("modelUsageBody"),
    requestsSection: document.getElementById("requestsSection"),
    loadRequestsBtn: document.getElementById("loadRequestsBtn"),
    requestsEmpty: document.getElementById("requestsEmpty"),
    accountTrafficWrap: document.getElementById("accountTrafficWrap"),
    accountTrafficBody: document.getElementById("accountTrafficBody"),
    requestsTableWrap: document.getElementById("requestsTableWrap"),
    requestsBody: document.getElementById("requestsBody"),
    runtimeConfigSection: document.getElementById("runtimeConfigSection"),
    loadConfigBtn: document.getElementById("loadConfigBtn"),
    runtimeConfigEmpty: document.getElementById("runtimeConfigEmpty"),
    runtimeConfigBody: document.getElementById("runtimeConfigBody"),
    runtimeConfigGrid: document.getElementById("runtimeConfigGrid"),
    modelAliasesWrap: document.getElementById("modelAliasesWrap"),
    modelAliasesBody: document.getElementById("modelAliasesBody"),
    runtimeConfigRaw: document.getElementById("runtimeConfigRaw"),
    serverLogsSection: document.getElementById("serverLogsSection"),
    logLevelSelect: document.getElementById("logLevelSelect"),
    logSearchInput: document.getElementById("logSearchInput"),
    logAutoFollowToggle: document.getElementById("logAutoFollowToggle"),
    loadLogsBtn: document.getElementById("loadLogsBtn"),
    clearLogsBtn: document.getElementById("clearLogsBtn"),
    serverLogsMeta: document.getElementById("serverLogsMeta"),
    serverLogsEmpty: document.getElementById("serverLogsEmpty"),
    serverLogsList: document.getElementById("serverLogsList"),
    instanceDialog: document.getElementById("instanceDialog"),
    instanceDialogTitle: document.getElementById("instanceDialogTitle"),
    fBaseUrl: document.getElementById("fBaseUrl"),
    fKey: document.getElementById("fKey"),
    fLabel: document.getElementById("fLabel"),
    testConnBtn: document.getElementById("testConnBtn"),
    cancelDialogBtn: document.getElementById("cancelDialogBtn"),
    saveInstanceBtn: document.getElementById("saveInstanceBtn"),
    testResult: document.getElementById("testResult"),
    detailDialog: document.getElementById("detailDialog"),
    detailTitle: document.getElementById("detailTitle"),
    detailKv: document.getElementById("detailKv"),
    detailWindowsSection: document.getElementById("detailWindowsSection"),
    detailWindowsList: document.getElementById("detailWindowsList"),
    detailTrafficSection: document.getElementById("detailTrafficSection"),
    detailTrafficBody: document.getElementById("detailTrafficBody"),
    loadAccountModelsBtn: document.getElementById("loadAccountModelsBtn"),
    detailModelsResult: document.getElementById("detailModelsResult"),
    fAlias: document.getElementById("fAlias"),
    deleteAuthFileBtn: document.getElementById("deleteAuthFileBtn"),
    closeDetailBtn: document.getElementById("closeDetailBtn"),
    saveAliasBtn: document.getElementById("saveAliasBtn"),
    uploadAuthDialog: document.getElementById("uploadAuthDialog"),
    fAuthFile: document.getElementById("fAuthFile"),
    fAuthName: document.getElementById("fAuthName"),
    fAuthJson: document.getElementById("fAuthJson"),
    uploadResult: document.getElementById("uploadResult"),
    cancelUploadBtn: document.getElementById("cancelUploadBtn"),
    confirmUploadBtn: document.getElementById("confirmUploadBtn"),
    exportDialog: document.getElementById("exportDialog"),
    fExportType: document.getElementById("fExportType"),
    fExportFormat: document.getElementById("fExportFormat"),
    exportResult: document.getElementById("exportResult"),
    cancelExportBtn: document.getElementById("cancelExportBtn"),
    copyExportBtn: document.getElementById("copyExportBtn"),
    downloadExportBtn: document.getElementById("downloadExportBtn"),
    toast: document.getElementById("toast"),
  };

  let toastTimer = null;
  function showToast(msg) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.classList.remove("show");
    }, 2200);
  }

  function renderLoadingSkeleton() {
    els.emptyState.hidden = true;
    els.dashboard.hidden = false;
    els.summaryGrid.innerHTML = Array.from({ length: 4 })
      .map(
        () => `
        <div class="stat-card">
          <div class="skeleton" style="height:12px;width:45%;"></div>
          <div class="skeleton" style="height:26px;width:65%;margin:6px 0;"></div>
          <div class="skeleton" style="height:11px;width:80%;"></div>
        </div>`
      )
      .join("");
    els.accountsGrid.innerHTML = Array.from({ length: 2 })
      .map(
        () => `
        <div class="account-card">
          <div class="skeleton" style="height:36px;width:70%;"></div>
          <div class="skeleton" style="height:64px;width:100%;"></div>
        </div>`
      )
      .join("");
  }

  function renderDonutSvg(remaining, lvl) {
    const r = 17;
    const c = 2 * Math.PI * r;
    const pct = Math.max(0, Math.min(100, Number(remaining) || 0));
    const offset = c * (1 - pct / 100);
    const shortPct = Math.round(pct);
    return `
      <div class="donut-wrap" title="最低窗口剩余 ${formatPercent(pct)}">
        <svg class="donut-svg" viewBox="0 0 42 42" aria-hidden="true">
          <circle class="donut-track" cx="21" cy="21" r="${r}"></circle>
          <circle class="donut-fill ${lvl === "ok" ? "" : lvl}" cx="21" cy="21" r="${r}" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"></circle>
        </svg>
        <span class="donut-label">${shortPct}%</span>
      </div>
    `;
  }

  function applyThemeFromQuery() {
    const qs = new URLSearchParams(window.location.search);
    const darkParam = qs.get("dark");
    const isDark =
      darkParam === "1" ||
      (darkParam === null && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = isDark ? "dark" : "light";

    const rawTokens = qs.get("tokens");
    if (rawTokens) {
      try {
        const tokens = JSON.parse(decodeURIComponent(escape(atob(rawTokens))));
        const root = document.documentElement.style;
        if (tokens.bg) root.setProperty("--bg", tokens.bg);
        if (tokens.card || tokens.pane) root.setProperty("--surface", tokens.card || tokens.pane);
        if (tokens.fg) root.setProperty("--text", tokens.fg);
        if (tokens.muted) root.setProperty("--text-muted", tokens.muted);
        if (tokens.border) root.setProperty("--border", tokens.border);
        if (tokens.accent) root.setProperty("--accent", tokens.accent);
      } catch {
        // 忽略非法令牌
      }
    }
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatCompact(n) {
    const v = Number(n) || 0;
    if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
    return String(Math.round(v));
  }

  function formatPercent(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "-";
    const rounded = Math.round(n * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
  }

  function formatDurationShort(secs) {
    const s = Math.max(0, Math.round(Number(secs) || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}天${h}小时`;
    if (h > 0) return `${h}小时${m}分`;
    return `${Math.max(1, m)}分钟`;
  }

  function levelByUsed(used) {
    const threshold = state.prefs.lowQuotaThreshold || 20;
    if (100 - used <= threshold || used >= 90) return "danger";
    if (used >= 70) return "warn";
    return "ok";
  }

  function formatResetCountdown(iso) {
    if (!iso) return "";
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "";
    const diffSec = Math.round((ts - Date.now()) / 1000);
    if (diffSec <= 0) return "即将重置";
    return `${formatDurationShort(diffSec)}后重置`;
  }

  function formatExactResetTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const now = new Date();
    const pad = (x) => String(x).padStart(2, "0");
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) return `今天 ${hm}`;
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${hm}`;
  }

  function aliasKeyFor(acc) {
    const instId = acc.instanceId || state.currentInstanceId;
    return `${instId}::${acc.name}`;
  }

  function isAllMode() {
    return state.currentInstanceId === ALL_INSTANCES_ID;
  }

  function activeAccountsList() {
    return isAllMode() ? state.overview?.accounts || [] : state.snapshot?.accounts || [];
  }

  function isExhaustedOrUnavailable(acc) {
    if (acc.disabled) return false;
    if (acc.unavailable) return true;
    const min = minRemainingOfAccount(acc);
    return min !== null && min <= 0;
  }

  const FAMILY_PRIORITY_ORDER = ["codex", "claude", "antigravity", "gemini-cli", "other"];

  function clampThreshold(lowQuotaThreshold = 20) {
    if (
      lowQuotaThreshold === null ||
      lowQuotaThreshold === undefined ||
      lowQuotaThreshold === ""
    ) {
      return 20;
    }
    const n = Number(lowQuotaThreshold);
    if (!Number.isFinite(n)) return 20;
    return Math.min(99, Math.max(1, n));
  }

  function extractWindowRemaining(w) {
    if (!w || typeof w !== "object") return null;
    if (w.remainingPct !== undefined && w.remainingPct !== null && w.remainingPct !== "") {
      const n = Number(w.remainingPct);
      return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
    }
    if (w.remaining !== undefined && w.remaining !== null && w.remaining !== "") {
      const n = Number(w.remaining);
      return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
    }
    if (w.used !== undefined && w.used !== null && w.used !== "") {
      const n = Number(w.used);
      if (!Number.isFinite(n)) return null;
      const rem = Math.max(0, Math.min(100, 100 - n));
      return Math.round(rem * 10000) / 10000;
    }
    return null;
  }

  function getAccountMinRemaining(acc) {
    if (!acc || !Array.isArray(acc.windows) || acc.windows.length === 0) return null;
    let min = null;
    for (const w of acc.windows) {
      const rem = extractWindowRemaining(w);
      if (rem === null) continue;
      min = min === null ? rem : Math.min(min, rem);
    }
    return min;
  }

  function hasFastBurn(acc) {
    return Boolean(
      acc &&
        !acc.disabled &&
        Array.isArray(acc.windows) &&
        acc.windows.some((w) => w?.trend?.willSurviveReset === false)
    );
  }

  function getAccountMaxBurnRate(acc) {
    if (!acc || acc.disabled || !Array.isArray(acc.windows) || acc.windows.length === 0) {
      return null;
    }
    let maxRate = null;
    for (const w of acc.windows) {
      const rate = Number(w?.trend?.ratePerHour);
      if (Number.isFinite(rate) && rate > 0) {
        maxRate = maxRate === null ? rate : Math.max(maxRate, rate);
      }
    }
    return maxRate;
  }

  function isAttentionAccount(acc, lowQuotaThreshold = 20) {
    if (!acc || typeof acc !== "object" || acc.disabled) return false;
    const threshold = clampThreshold(lowQuotaThreshold);
    const minRemaining = getAccountMinRemaining(acc);
    return (
      Boolean(acc.unavailable) ||
      minRemaining === 0 ||
      (minRemaining !== null && minRemaining <= threshold) ||
      hasFastBurn(acc) ||
      Boolean(acc.probeError)
    );
  }

  function sortAccounts(accounts = [], sortBy = "priority", opts = {}) {
    const list = Array.isArray(accounts) ? [...accounts] : [];
    const mode = String(sortBy || "priority");
    const threshold = clampThreshold(opts?.lowQuotaThreshold);
    const pinLowQuota = opts?.pinLowQuota !== false;
    const displayNameFn = typeof opts?.displayNameFn === "function" ? opts.displayNameFn : null;

    if (mode === "remaining-asc" || mode === "remaining-desc") {
      const desc = mode === "remaining-desc";
      return list.sort((a, b) => {
        const ma = getAccountMinRemaining(a);
        const mb = getAccountMinRemaining(b);
        const tierA = a?.disabled ? 2 : ma === null ? 1 : 0;
        const tierB = b?.disabled ? 2 : mb === null ? 1 : 0;
        if (tierA !== tierB) return tierA - tierB;
        if (tierA === 0) {
          return desc ? mb - ma : ma - mb;
        }
        return 0;
      });
    }

    if (mode === "burn-desc") {
      return list.sort((a, b) => {
        const ra = getAccountMaxBurnRate(a);
        const rb = getAccountMaxBurnRate(b);
        const tierA = a?.disabled ? 2 : ra === null ? 1 : 0;
        const tierB = b?.disabled ? 2 : rb === null ? 1 : 0;
        if (tierA !== tierB) return tierA - tierB;
        if (tierA === 0) {
          return rb - ra;
        }
        return 0;
      });
    }

    if (mode === "name-asc") {
      const getName = (acc) =>
        String(
          displayNameFn ? displayNameFn(acc) : acc?.label || acc?.email || acc?.name || ""
        ).trim();

      return list.sort((a, b) => {
        const na = getName(a);
        const nb = getName(b);
        const la = na.toLowerCase();
        const lb = nb.toLowerCase();
        if (la < lb) return -1;
        if (la > lb) return 1;
        return na.localeCompare(nb);
      });
    }

    if (!pinLowQuota) {
      return list;
    }

    return list.sort((a, b) => {
      const minA = getAccountMinRemaining(a);
      const minB = getAccountMinRemaining(b);
      const rankOf = (acc, min) => {
        if (acc?.disabled) return 2;
        if (acc?.unavailable || (min !== null && min <= threshold)) return 0;
        return 1;
      };
      const ra = rankOf(a, minA);
      const rb = rankOf(b, minB);
      if (ra !== rb) return ra - rb;
      const valA = minA ?? 101;
      const valB = minB ?? 101;
      return valA - valB;
    });
  }

  function displayNameFor(acc) {
    return state.prefs.aliases?.[aliasKeyFor(acc)] || acc.label;
  }

  function minRemainingOfAccount(acc) {
    return getAccountMinRemaining(acc);
  }

  function isLowQuotaAccount(acc) {
    if (acc.disabled) return false;
    if (acc.unavailable) return true;
    const min = minRemainingOfAccount(acc);
    return min !== null && min <= clampThreshold(state.prefs.lowQuotaThreshold);
  }

  function renderSparklineSvg(points, lvl) {
    if (!Array.isArray(points) || points.length < 2) return "";
    const w = 68;
    const h = 18;
    const coords = points.map((pt, i) => {
      const x = (i / (points.length - 1)) * w;
      const y = h - (Math.max(0, Math.min(100, Number(pt.used) || 0)) / 100) * (h - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const stroke =
      lvl === "danger" ? "var(--danger)" : lvl === "warn" ? "var(--warn)" : "var(--ok)";
    return `<svg class="sparkline" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="${coords.join(" ")}" /></svg>`;
  }

  function renderTrendRow(trend, lvl) {
    if (!trend || !Array.isArray(trend.points) || trend.points.length < 2) return "";
    let text = "样本积累中";
    let badgeCls = "";
    if (trend.confidence === "low" && (trend.ratePerHour === null || trend.depletesInSecs === null)) {
      text = trend.ratePerHour === 0 ? "趋势平稳" : "样本积累中";
    } else if (trend.ratePerHour === 0) {
      text = "趋势平稳";
      badgeCls = "ok";
    } else if (trend.ratePerHour > 0) {
      const prefix = trend.confidence === "high" ? "" : "约 ";
      if (trend.willSurviveReset === false && trend.depletesInSecs !== null) {
        text = `${prefix}${trend.ratePerHour}%/h · 预计 ${formatDurationShort(trend.depletesInSecs)}后耗尽`;
        badgeCls = "warn";
      } else if (trend.willSurviveReset === true) {
        text = `${prefix}${trend.ratePerHour}%/h · 可撑到重置`;
        badgeCls = "ok";
      } else {
        text = `${prefix}${trend.ratePerHour}%/h`;
      }
    }
    return `
      <div class="trend-row">
        <span class="trend-badge ${badgeCls}">${escapeHtml(text)}</span>
        ${renderSparklineSvg(trend.points, lvl)}
      </div>
    `;
  }

  function showBanner(msg, isError = false, opts = {}) {
    if (!msg) {
      els.statusBanner.hidden = true;
      els.statusBanner.innerHTML = "";
      return;
    }
    const isTimeout = isError && /超时|timeout|aborted/i.test(String(msg));
    const hint = isTimeout ? "（可在「选项 ▾」调大请求超时或失败重试次数）" : "";
    els.statusBanner.className = isError ? "banner error" : "banner";
    els.statusBanner.innerHTML = `<span class="banner-text">${escapeHtml(msg + hint)}</span>`;
    if (typeof opts.onRetry === "function") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-compact";
      btn.textContent = "立即重试";
      btn.addEventListener("click", () => opts.onRetry());
      els.statusBanner.appendChild(btn);
    }
    els.statusBanner.hidden = false;
  }

  function resetDeleteArm() {
    state.deleteArmed = false;
    if (state.deleteTimer) {
      clearTimeout(state.deleteTimer);
      state.deleteTimer = null;
    }
    els.deleteInstanceBtn.textContent = "删除";
  }

  function resetAuthDeleteArm() {
    state.authDeleteArmed = false;
    if (state.authDeleteTimer) {
      clearTimeout(state.authDeleteTimer);
      state.authDeleteTimer = null;
    }
    if (els.deleteAuthFileBtn) els.deleteAuthFileBtn.textContent = "删除凭证";
  }

  function resetBatchArms() {
    state.batchDisableArmed = false;
    if (state.batchDisableTimer) {
      clearTimeout(state.batchDisableTimer);
      state.batchDisableTimer = null;
    }
    state.batchEnableArmed = false;
    if (state.batchEnableTimer) {
      clearTimeout(state.batchEnableTimer);
      state.batchEnableTimer = null;
    }
    updateBatchButtonsLabel();
  }

  function updateBatchButtonsLabel() {
    const accounts = state.snapshot?.accounts || [];
    const exhaustedCount = accounts.filter(isExhaustedOrUnavailable).length;
    const disabledCount = accounts.filter((a) => a.disabled).length;
    if (!state.batchDisableArmed) {
      els.batchDisableBtn.textContent = `禁用全部耗尽/冷却账号 (${exhaustedCount})`;
    }
    els.batchDisableBtn.disabled = exhaustedCount === 0;
    if (!state.batchEnableArmed) {
      els.batchEnableBtn.textContent = `恢复全部已禁用账号 (${disabledCount})`;
    }
    els.batchEnableBtn.disabled = disabledCount === 0;
  }

  function stopLogPolling() {
    if (state.logFollowTimer) {
      clearInterval(state.logFollowTimer);
      state.logFollowTimer = null;
    }
    state.logAutoFollow = false;
    if (els.logAutoFollowToggle) {
      els.logAutoFollowToggle.checked = false;
    }
  }

  function resetLogViewer() {
    stopLogPolling();
    if (state.logSearchTimer) {
      clearTimeout(state.logSearchTimer);
      state.logSearchTimer = null;
    }
    state.logLatestTimestamp = 0;
    state.logEntries = [];
    state.logSeenFingerprints.clear();
    state.logHasLoaded = false;
    state.logsLoading = false;
    if (els.loadLogsBtn) {
      els.loadLogsBtn.disabled = false;
      els.loadLogsBtn.textContent = "加载日志";
    }
    if (els.serverLogsList) {
      els.serverLogsList.innerHTML = "";
      els.serverLogsList.hidden = true;
    }
    if (els.serverLogsMeta) {
      els.serverLogsMeta.textContent = "";
      els.serverLogsMeta.hidden = true;
    }
    if (els.serverLogsEmpty) {
      els.serverLogsEmpty.hidden = false;
      els.serverLogsEmpty.textContent =
        "点击「加载日志」拉取 CLIProxyAPI 运行日志，敏感令牌与密钥已自动脱敏。";
    }
  }

  function resetSubPanels() {
    state.recentRequestItems = [];
    state.runtimeModelAliases = [];
    state.lastAccountRanking = [];
    state.lastAccountRankingInstanceId = "";
    state.lastRequestsLoadedInstanceId = "";
    els.accountTrafficWrap.hidden = true;
    els.requestsTableWrap.hidden = true;
    els.requestsEmpty.hidden = false;
    els.requestsEmpty.textContent =
      "点击「加载流水」查看近期代理请求及按账号维度的流量排行。";
    els.runtimeConfigBody.hidden = true;
    els.runtimeConfigEmpty.hidden = false;
    els.runtimeConfigEmpty.textContent =
      "点击「加载配置」查看该实例的重试策略、代理设置、统计开关与模型映射。";
    const copyJsonBtn = document.getElementById("copyConfigJsonBtn");
    if (copyJsonBtn) copyJsonBtn.hidden = true;
    resetLogViewer();
  }

  function updateModeControls() {
    const allMode = isAllMode();
    const hasInstances = state.instances.length > 0;
    els.uploadAuthBtn.hidden = !hasInstances || allMode;
    els.editInstanceBtn.hidden = !hasInstances || allMode;
    els.deleteInstanceBtn.hidden = !hasInstances || allMode;
    els.exportBtn.hidden = !hasInstances;
    els.batchBar.hidden = !hasInstances || allMode;
    els.requestsSection.hidden = !hasInstances || allMode;
    els.runtimeConfigSection.hidden = !hasInstances || allMode;
    els.serverLogsSection.hidden = !hasInstances || allMode;
    els.allInstancesSection.hidden = !hasInstances || !allMode;

    // 全部实例聚合模式下禁用仅适用于单实例的页签，若当前停留在这些页签则自动切回额度总览
    const tabsEl = document.getElementById("viewTabs");
    if (tabsEl) {
      tabsEl.querySelectorAll('button[data-view="traffic"], button[data-view="config"]').forEach((btn) => {
        btn.disabled = allMode;
        btn.title = allMode ? "请先在顶部选择单个实例" : "";
      });
      if (allMode) {
        tabsEl.querySelectorAll("button[data-view]").forEach((b) => {
          b.classList.toggle("active", b.dataset.view === "quotas");
        });
        document.querySelectorAll(".view-pane[data-pane]").forEach((pane) => {
          pane.hidden = pane.dataset.pane !== "quotas";
        });
      }
    }
  }

  function configureAutoRefresh(seconds) {
    if (state.autoRefreshTimer) {
      clearInterval(state.autoRefreshTimer);
      state.autoRefreshTimer = null;
    }
    const sec = Number(seconds) || 0;
    if (sec > 0) {
      state.autoRefreshTimer = setInterval(() => {
        if (!state.loading && state.currentInstanceId) {
          loadSnapshot(true);
        }
      }, sec * 1000);
    }
  }

  async function apiJson(path, opts = {}) {
    const headers = {
      "Content-Type": "application/json",
      ...(PAGE_TOKEN ? { "X-Cliproxy-Token": PAGE_TOKEN } : {}),
      ...(opts.headers || {}),
    };
    const res = await fetch(path, {
      ...opts,
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      const key = "__cliproxy_reloaded";
      if (!window.name.includes(key)) {
        window.name = `${window.name} ${key}`.trim();
        window.location.reload();
        return new Promise(() => {});
      }
    }
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    if (window.name.includes("__cliproxy_reloaded")) {
      window.name = window.name.replace("__cliproxy_reloaded", "").trim();
    }
    return data;
  }

  async function loadPrefs() {
    try {
      const data = await apiJson("api/prefs");
      if (data.prefs) {
        state.prefs = data.prefs;
        els.thresholdSelect.value = String(state.prefs.lowQuotaThreshold || 20);
        els.pinLowQuotaToggle.checked = Boolean(state.prefs.pinLowQuota);
        const timeoutEl = document.getElementById("timeoutSelect");
        if (timeoutEl && state.prefs.requestTimeoutSec) {
          timeoutEl.value = String(state.prefs.requestTimeoutSec);
        }
        const retriesEl = document.getElementById("retriesSelect");
        if (retriesEl && state.prefs.requestRetries !== undefined) {
          retriesEl.value = String(state.prefs.requestRetries);
        }
      }
    } catch {
      // 保留默认偏好
    }
  }

  async function savePrefsPatch(patch) {
    const data = await apiJson("api/prefs", {
      method: "POST",
      body: JSON.stringify(patch),
    });
    if (data.prefs) {
      state.prefs = data.prefs;
    }
  }

  function syncPinLowQuotaControl() {
    const isPriority = (state.viewPrefs.sortBy || "priority") === "priority";
    els.pinLowQuotaToggle.disabled = !isPriority;
    els.pinLowQuotaLabel.classList.toggle("is-disabled", !isPriority);
    const hintText = isPriority ? "" : "仅在智能排序模式下生效";
    els.pinLowQuotaLabel.title = hintText;
    els.pinLowQuotaToggle.title = hintText;
    els.pinLowQuotaHint.hidden = isPriority;
  }

  async function loadViewPrefs() {
    try {
      const data = await apiJson("api/view-prefs");
      if (data.viewPrefs) {
        state.viewPrefs = {
          sortBy: data.viewPrefs.sortBy || "priority",
          onlyAlerts: Boolean(data.viewPrefs.onlyAlerts),
          autoRefreshSec: Number(data.viewPrefs.autoRefreshSec) || 0,
        };
      }
    } catch {
      // 保留默认视图偏好
    }
    els.sortSelect.value = state.viewPrefs.sortBy;
    els.onlyAlertsToggle.checked = Boolean(state.viewPrefs.onlyAlerts);
    els.autoRefreshSelect.value = String(state.viewPrefs.autoRefreshSec || 0);
    configureAutoRefresh(state.viewPrefs.autoRefreshSec);
    syncPinLowQuotaControl();
  }

  async function saveViewPrefsPatch(patch) {
    const data = await apiJson("api/view-prefs", {
      method: "POST",
      body: JSON.stringify(patch),
    });
    if (data.viewPrefs) {
      state.viewPrefs = data.viewPrefs;
    }
  }

  async function loadInstances() {
    resetDeleteArm();
    resetBatchArms();
    const data = await apiJson("api/instances");
    state.instances = data.instances || [];
    els.instanceSelect.innerHTML = "";

    if (state.instances.length === 0) {
      state.currentInstanceId = "";
      state.snapshot = null;
      state.overview = null;
      state.poolSummary = null;
      resetLogViewer();
      els.instanceSelect.hidden = true;
      els.emptyState.hidden = false;
      els.dashboard.hidden = true;
      els.apiVersionBadge.hidden = true;
      updateModeControls();
      return false;
    }

    els.instanceSelect.hidden = false;
    els.emptyState.hidden = true;

    const validSelection =
      (state.currentInstanceId === ALL_INSTANCES_ID && state.instances.length > 1) ||
      state.instances.some((i) => i.id === state.currentInstanceId);
    if (!validSelection) {
      state.currentInstanceId =
        state.instances.length > 1 ? ALL_INSTANCES_ID : state.instances[0].id;
    }
    if (isAllMode()) {
      resetLogViewer();
    }

    if (state.instances.length > 1) {
      const allOpt = document.createElement("option");
      allOpt.value = ALL_INSTANCES_ID;
      allOpt.textContent = `全部实例聚合 (${state.instances.length} 个)`;
      allOpt.selected = state.currentInstanceId === ALL_INSTANCES_ID;
      els.instanceSelect.appendChild(allOpt);
    }

    for (const inst of state.instances) {
      const opt = document.createElement("option");
      opt.value = inst.id;
      opt.textContent = `${inst.label} (${inst.baseUrl})`;
      opt.selected = inst.id === state.currentInstanceId;
      els.instanceSelect.appendChild(opt);
    }
    updateModeControls();
    return true;
  }

  async function loadSnapshot(forceRefresh = false) {
    if (!state.currentInstanceId) return;
    state.loading = true;
    els.refreshBtn.disabled = true;
    els.refreshBtn.innerHTML = '<span class="spin">↻</span> 刷新中…';
    showBanner("");
    if (!state.snapshot && !state.overview) {
      renderLoadingSkeleton();
    }
    updateModeControls();

    try {
      if (isAllMode()) {
        const qs = new URLSearchParams({ refresh: forceRefresh ? "1" : "0" });
        const data = await apiJson(`api/snapshots/all?${qs.toString()}`);
        if (data.empty || !data.overview) {
          els.emptyState.hidden = false;
          els.dashboard.hidden = true;
          return;
        }
        state.overview = data.overview;
        state.snapshot = null;
        state.poolSummary = data.poolSummary || null;
        els.emptyState.hidden = true;
        els.dashboard.hidden = false;
        renderAllInstancesDashboard();
        if (forceRefresh) showToast("全部实例额度已更新");
        return;
      }

      const qs = new URLSearchParams({
        instance: state.currentInstanceId,
        refresh: forceRefresh ? "1" : "0",
      });
      const data = await apiJson(`api/snapshot?${qs.toString()}`);
      if (data.empty || !data.snapshot) {
        els.emptyState.hidden = false;
        els.dashboard.hidden = true;
        return;
      }
      state.snapshot = data.snapshot;
      state.overview = null;
      state.poolSummary = data.poolSummary || null;
      els.emptyState.hidden = true;
      els.dashboard.hidden = false;
      renderDashboard();
      if (forceRefresh) showToast("额度数据已更新");
    } catch (err) {
      showBanner(`拉取额度失败：${err.message}`, true, {
        onRetry: () => loadSnapshot(true),
      });
    } finally {
      state.loading = false;
      els.refreshBtn.disabled = false;
      els.refreshBtn.textContent = "↻ 刷新额度";
    }
  }

  async function loadRecentRequests() {
    if (!state.currentInstanceId || isAllMode()) return;
    const reqInstanceId = state.currentInstanceId;
    els.loadRequestsBtn.disabled = true;
    els.loadRequestsBtn.textContent = "加载中…";
    try {
      const qs = new URLSearchParams({ instance: reqInstanceId, count: "100" });
      const data = await apiJson(`api/requests?${qs.toString()}`);
      if (reqInstanceId !== state.currentInstanceId || isAllMode()) return;
      const items = Array.isArray(data.items) ? data.items : [];
      const ranking = Array.isArray(data.accountRanking) ? data.accountRanking : [];
      state.recentRequestItems = items;
      state.lastRequestsLoadedInstanceId = reqInstanceId;
      state.lastAccountRankingInstanceId = reqInstanceId;
      state.lastAccountRanking = ranking;
      if (!data.available || items.length === 0) {
        els.accountTrafficWrap.hidden = true;
        els.requestsTableWrap.hidden = true;
        els.requestsEmpty.hidden = false;
        els.requestsEmpty.textContent = data.available
          ? "暂无代理请求记录（CLIProxyAPI 的 usage-queue 默认仅在内存中保留 60 秒且读取即弹出；发起代理请求后点击「刷新流水」将自动留存到本地）。"
          : "当前 CLIProxyAPI 实例未开放 /usage-queue 接口。";
        return;
      }
      els.requestsEmpty.hidden = true;

      if (ranking.length > 0) {
        els.accountTrafficWrap.hidden = false;
        els.accountTrafficBody.innerHTML = ranking
          .map((row) => {
            const aliasKey = row.accountName ? `${state.currentInstanceId}::${row.accountName}` : "";
            const displayLabel = (aliasKey && state.prefs.aliases?.[aliasKey]) || row.label;
            const famLabel = FAMILY_META[row.family]?.label || row.family || "-";
            const rateCls =
              row.failureRate >= 20 ? "err" : row.failureRate > 0 ? "warn" : "ok";
            const idxBadge = row.authIndex ? ` <span class="muted">#${escapeHtml(row.authIndex)}</span>` : "";
            return `
              <tr>
                <td>${escapeHtml(displayLabel)}${idxBadge}</td>
                <td>${escapeHtml(famLabel)}</td>
                <td>${row.requests}</td>
                <td>${row.failures}</td>
                <td><span class="status-tag ${rateCls}">${row.failureRate.toFixed(1)}%</span></td>
                <td>${formatCompact(row.totalTokens)}</td>
                <td>${row.avgLatencyMs ? `${row.avgLatencyMs}ms` : "-"}</td>
              </tr>
            `;
          })
          .join("");
      } else {
        els.accountTrafficWrap.hidden = true;
      }

      renderFilteredRequests();
    } catch (err) {
      els.requestsEmpty.hidden = false;
      els.accountTrafficWrap.hidden = true;
      els.requestsTableWrap.hidden = true;
      els.requestsEmpty.textContent = `拉取请求流水失败：${err.message}`;
    } finally {
      els.loadRequestsBtn.disabled = false;
      els.loadRequestsBtn.textContent = "刷新流水";
    }
  }

  async function loadRuntimeConfig() {
    if (!state.currentInstanceId || isAllMode()) return;
    els.loadConfigBtn.disabled = true;
    els.loadConfigBtn.textContent = "加载中…";
    try {
      const qs = new URLSearchParams({ instance: state.currentInstanceId });
      const data = await apiJson(`api/config?${qs.toString()}`);
      if (!data.available || !data.highlights) {
        els.runtimeConfigBody.hidden = true;
        els.runtimeConfigEmpty.hidden = false;
        els.runtimeConfigEmpty.textContent = "当前 CLIProxyAPI 实例未开放 /management/config 接口。";
        return;
      }

      const h = data.highlights;
      const boolPill = (val, onText = "已开启", offText = "未开启", warnWhenOn = false) =>
        `<span class="config-pill ${val ? (warnWhenOn ? "warn" : "on") : ""}">${escapeHtml(val ? onText : offText)}</span>`;
      const items = [
        ["服务端口", escapeHtml(h.port !== null ? String(h.port) : "-")],
        ["用量统计开关", boolPill(h.usageStatisticsEnabled)],
        ["请求重试次数", escapeHtml(h.requestRetry !== null ? String(h.requestRetry) : "-")],
        ["最大重试间隔", escapeHtml(h.maxRetryInterval !== null ? `${h.maxRetryInterval}s` : "-")],
        ["出站代理 (脱敏)", escapeHtml(h.proxyUrl || "未配置")],
        ["调试模式", boolPill(h.debug, "已开启", "关闭", true)],
        ["文件日志", boolPill(h.loggingToFile, "已开启", "关闭")],
        ["超额切换项目", boolPill(h.quotaSwitchProject, "开启", "关闭")],
        ["超额切换预览模型", boolPill(h.quotaSwitchPreviewModel, "开启", "关闭")],
        ["远程管理", boolPill(h.allowRemoteManagement, "允许远程", "仅本机", true)],
        ["代理 API Key 数量", escapeHtml(`${h.apiKeyCount} 个`)],
        ["凭证目录", escapeHtml(h.authDir || "-")],
      ];

      els.runtimeConfigGrid.innerHTML = items
        .map(
          ([k, htmlVal]) => `
            <div class="config-item">
              <div class="config-item-k">${escapeHtml(k)}</div>
              <div class="config-item-v">${htmlVal}</div>
            </div>
          `
        )
        .join("");

      state.runtimeModelAliases = Array.isArray(h.modelAliases) ? h.modelAliases : [];
      renderFilteredModelAliases();

      els.runtimeConfigRaw.textContent = JSON.stringify(data.rawRedacted || {}, null, 2);
      const copyJsonBtn = document.getElementById("copyConfigJsonBtn");
      if (copyJsonBtn) copyJsonBtn.hidden = false;
      els.runtimeConfigEmpty.hidden = true;
      els.runtimeConfigBody.hidden = false;
    } catch (err) {
      els.runtimeConfigBody.hidden = true;
      els.runtimeConfigEmpty.hidden = false;
      els.runtimeConfigEmpty.textContent = `读取运行配置失败：${err.message}`;
    } finally {
      els.loadConfigBtn.disabled = false;
      els.loadConfigBtn.textContent = "刷新配置";
    }
  }

  function computeQuotaOverview(accounts) {
    const allRemaining = [];
    let lowCount = 0;
    for (const acc of accounts) {
      if (isLowQuotaAccount(acc)) lowCount += 1;
      if (acc.disabled) continue;
      for (const w of acc.windows || []) {
        const rem = extractWindowRemaining(w);
        if (rem !== null) {
          allRemaining.push(rem);
        }
      }
    }
    if (!allRemaining.length) {
      return { avgRem: null, minRem: null, windowCount: 0, lowCount };
    }
    const sum = allRemaining.reduce((a, b) => a + b, 0);
    return {
      avgRem: Math.round((sum / allRemaining.length) * 10) / 10,
      minRem: Math.round(Math.min(...allRemaining) * 10) / 10,
      windowCount: allRemaining.length,
      lowCount,
    };
  }

  function renderRiskAlertBanner() {
    const alerts = state.poolSummary?.alerts;
    if (!alerts || !(alerts.totalAttentionCount > 0)) {
      els.riskAlertBanner.hidden = true;
      els.riskAlertBanner.className = "risk-banner";
      els.riskAlertBanner.innerHTML = "";
      return;
    }

    const hasDanger = alerts.exhaustedCount > 0 || alerts.probeErrorCount > 0;
    els.riskAlertBanner.className = hasDanger ? "risk-banner has-danger" : "risk-banner";
    els.riskAlertBanner.hidden = false;

    const pills = [];
    if (alerts.exhaustedCount > 0) {
      pills.push(`<span class="pill danger">耗尽/不可用 ${alerts.exhaustedCount}</span>`);
    }
    if (alerts.lowQuotaCount > 0) {
      pills.push(`<span class="pill warn">低额度预警 ${alerts.lowQuotaCount}</span>`);
    }
    if (alerts.fastBurnCount > 0) {
      pills.push(`<span class="pill warn">重置前耗尽风险 ${alerts.fastBurnCount}</span>`);
    }
    if (alerts.probeErrorCount > 0) {
      pills.push(`<span class="pill danger">探测失败 ${alerts.probeErrorCount}</span>`);
    }

    const btnText = state.viewPrefs.onlyAlerts ? "显示全部账号" : "仅看预警/异常";
    els.riskAlertBanner.innerHTML = `
      <div class="risk-banner-main">
        <span class="risk-banner-title">风险提示：共 ${alerts.totalAttentionCount} 个账号需关注</span>
        <div class="risk-banner-counts">${pills.join("")}</div>
      </div>
      <button id="riskAlertToggleBtn" type="button" class="btn-compact">${escapeHtml(btnText)}</button>
    `;
  }

  function renderDashboard() {
    const snap = state.snapshot;
    if (!snap) return;

    els.apiVersionBadge.textContent = `${snap.apiVersion || "auto"}${snap.fromCache ? " · 缓存" : ""}`;
    els.apiVersionBadge.hidden = false;

    const s = snap.summary;
    const q = computeQuotaOverview(snap.accounts || []);
    const remLevel = q.minRem === null ? "" : levelByUsed(100 - q.minRem);

    const avgDisplay = q.avgRem === null ? "-" : formatPercent(q.avgRem);
    const minSub =
      q.minRem === null
        ? "暂无上游额度窗口"
        : `最低剩余 ${formatPercent(q.minRem)} · 预警账号 ${q.lowCount} 个`;

    const updatedTime = new Date(snap.fetchedAt).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });

    const avgBarPct = q.avgRem === null ? 0 : Math.max(0, Math.min(100, q.avgRem));
    els.summaryGrid.innerHTML = `
      <div class="stat-card ${remLevel ? `tone-${remLevel}` : ""}">
        <div class="stat-label"><span>平均剩余额度</span></div>
        <div class="stat-value ${remLevel}">${avgDisplay}</div>
        ${q.avgRem !== null ? `<div class="stat-mini-bar"><span class="${remLevel === "ok" ? "" : remLevel}" style="width:${avgBarPct}%"></span></div>` : ""}
        <div class="stat-sub">${escapeHtml(minSub)}</div>
      </div>
      <div class="stat-card tone-ok">
        <div class="stat-label"><span>活跃账号</span></div>
        <div class="stat-value">${s.activeAccounts} <span class="muted" style="font-size:15px;font-weight:500;">/ ${s.totalAccounts}</span></div>
        <div class="stat-sub">已禁用 ${s.disabledAccounts} · 冷却/异常 ${s.unavailableAccounts}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label"><span>最近同步</span></div>
        <div class="stat-value" style="font-size:20px;">${escapeHtml(updatedTime)}</div>
        <div class="stat-sub">已探测 ${s.probedAccounts} 个账号 · API ${escapeHtml(snap.apiVersion || "auto")}</div>
      </div>
    `;

    renderRiskAlertBanner();
    renderFamilyChips();
    renderAccounts();
    renderModelUsage();
    updateBatchButtonsLabel();
  }

  function renderAllInstancesDashboard() {
    const ov = state.overview;
    if (!ov) return;
    const s = ov.summary;

    els.apiVersionBadge.textContent = `${s.healthyInstances}/${s.totalInstances} 实例在线`;
    els.apiVersionBadge.hidden = false;

    const remLevel = s.minRemaining === null ? "" : levelByUsed(100 - s.minRemaining);
    const avgDisplay = s.avgRemaining === null ? "-" : formatPercent(s.avgRemaining);
    const avgBarPct = s.avgRemaining === null ? 0 : Math.max(0, Math.min(100, s.avgRemaining));
    const lowCount = (ov.accounts || []).filter(isLowQuotaAccount).length;
    const minSub =
      s.minRemaining === null
        ? "暂无上游额度窗口"
        : `全盘最低剩余 ${formatPercent(s.minRemaining)} · 预警账号 ${lowCount} 个`;

    const healthTone = s.failedInstances > 0 ? "tone-danger" : "tone-ok";

    els.summaryGrid.innerHTML = `
      <div class="stat-card ${healthTone}">
        <div class="stat-label"><span>实例健康度</span></div>
        <div class="stat-value ${s.failedInstances > 0 ? "danger" : "ok"}">${s.healthyInstances} <span class="muted" style="font-size:15px;font-weight:500;">/ ${s.totalInstances}</span></div>
        <div class="stat-sub">${s.failedInstances > 0 ? `${s.failedInstances} 个实例连接异常` : "全部实例在线正常"}</div>
      </div>
      <div class="stat-card ${remLevel ? `tone-${remLevel}` : ""}">
        <div class="stat-label"><span>全盘平均剩余额度</span></div>
        <div class="stat-value ${remLevel}">${avgDisplay}</div>
        ${s.avgRemaining !== null ? `<div class="stat-mini-bar"><span class="${remLevel === "ok" ? "" : remLevel}" style="width:${avgBarPct}%"></span></div>` : ""}
        <div class="stat-sub">${escapeHtml(minSub)}</div>
      </div>
      <div class="stat-card tone-ok">
        <div class="stat-label"><span>全盘活跃账号</span></div>
        <div class="stat-value">${s.activeAccounts} <span class="muted" style="font-size:15px;font-weight:500;">/ ${s.totalAccounts}</span></div>
        <div class="stat-sub">已禁用 ${s.disabledAccounts} · 冷却/异常 ${s.unavailableAccounts}</div>
      </div>
    `;

    els.allInstancesGrid.innerHTML = (ov.instances || [])
      .map((item) => {
        if (!item.ok || !item.snapshot) {
          return `
            <article class="instance-ov-card is-error" data-jump-instance="${escapeHtml(item.id)}">
              <div class="instance-ov-head">
                <div>
                  <div class="instance-ov-title">${escapeHtml(item.label)}</div>
                  <div class="instance-ov-url">${escapeHtml(item.baseUrl)}</div>
                </div>
                <span class="pill danger"><span class="status-dot"></span>离线</span>
              </div>
              <div class="muted" style="font-size:12px;color:var(--danger);">${escapeHtml(item.error || "连接失败")}</div>
              <div class="instance-ov-foot">
                <span class="muted" style="font-size:11.5px;">无法采集额度</span>
                <button type="button" class="btn-compact" data-jump-instance="${escapeHtml(item.id)}">查看详情 →</button>
              </div>
            </article>
          `;
        }
        const snap = item.snapshot;
        const q = computeQuotaOverview(snap.accounts || []);
        const lvl = q.minRem === null ? "ok" : levelByUsed(100 - q.minRem);
        const minText = q.minRem === null ? "-" : formatPercent(q.minRem);
        const avgText = q.avgRem === null ? "-" : formatPercent(q.avgRem);
        return `
          <article class="instance-ov-card" data-jump-instance="${escapeHtml(item.id)}">
            <div class="instance-ov-head">
              <div>
                <div class="instance-ov-title">${escapeHtml(item.label)}</div>
                <div class="instance-ov-url">${escapeHtml(item.baseUrl)}</div>
              </div>
              <span class="pill ok"><span class="status-dot"></span>${escapeHtml(snap.apiVersion || "auto")}</span>
            </div>
            <div class="instance-ov-metrics">
              <span>活跃 ${snap.summary.activeAccounts}/${snap.summary.totalAccounts}</span>
              <span>最低剩余 <strong class="${lvl === "ok" ? "" : lvl}" style="color:var(--${lvl})">${minText}</strong></span>
              <span>平均 ${avgText}</span>
              ${q.lowCount > 0 ? `<span style="color:var(--danger);">预警 ${q.lowCount}</span>` : ""}
            </div>
            <div class="instance-ov-foot">
              <span class="muted" style="font-size:11.5px;">已禁用 ${snap.summary.disabledAccounts} · 异常 ${snap.summary.unavailableAccounts}</span>
              <button type="button" class="btn-compact" data-jump-instance="${escapeHtml(item.id)}">进入实例 →</button>
            </div>
          </article>
        `;
      })
      .join("");

    els.usageSection.hidden = true;
    renderRiskAlertBanner();
    renderFamilyChips();
    renderAccounts();
  }

  function renderFamilyChips() {
    const byFamily = isAllMode()
      ? state.overview?.summary?.byFamily || {}
      : state.snapshot?.summary?.byFamily || {};
    const totalCount = isAllMode()
      ? state.overview?.summary?.totalAccounts || 0
      : state.snapshot?.summary?.totalAccounts || 0;
    const families = ["all", ...Object.keys(byFamily)];
    if (!families.includes(state.familyFilter)) {
      state.familyFilter = "all";
    }

    els.familyChips.innerHTML = "";
    for (const fam of families) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = fam === state.familyFilter ? "chip active" : "chip";
      const count = fam === "all" ? totalCount : byFamily[fam];
      const label = fam === "all" ? "全部" : FAMILY_META[fam]?.label || fam.toUpperCase();
      btn.textContent = `${label} (${count})`;
      btn.addEventListener("click", () => {
        state.familyFilter = fam;
        renderFamilyChips();
        renderAccounts();
      });
      els.familyChips.appendChild(btn);
    }
  }

  function renderAccounts() {
    const kw = state.searchQuery.trim().toLowerCase();
    const threshold = clampThreshold(state.prefs.lowQuotaThreshold);
    const onlyAlerts = Boolean(state.viewPrefs.onlyAlerts);

    let accounts = activeAccountsList().filter((a) => {
      if (onlyAlerts && !isAttentionAccount(a, threshold)) return false;
      if (!state.showDisabled && a.disabled) return false;
      if (state.familyFilter !== "all" && a.family !== state.familyFilter) return false;
      if (kw) {
        const alias = displayNameFor(a);
        const hay = `${alias} ${a.label} ${a.name} ${a.email || ""} ${a.family} ${a.plan || ""} ${a.instanceLabel || ""}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    accounts = sortAccounts(accounts, state.viewPrefs.sortBy, {
      lowQuotaThreshold: threshold,
      pinLowQuota: state.prefs.pinLowQuota,
      displayNameFn: displayNameFor,
    });

    if (accounts.length === 0) {
      els.accountsGrid.innerHTML = `<div class="muted" style="padding:12px 4px;">当前筛选条件下无匹配账号。</div>`;
      return;
    }

    els.accountsGrid.innerHTML = accounts
      .map((acc) => {
        const famInfo = FAMILY_META[acc.family] || FAMILY_META.other;
        const statusClass = acc.disabled ? "warn" : acc.unavailable ? "danger" : "ok";
        const statusText = acc.disabled ? "已禁用" : acc.unavailable ? "冷却/不可用" : "运行中";
        const lowQuota = isLowQuotaAccount(acc);
        const showBalance = acc.balance && acc.balance !== "$0" && acc.balance !== "0";
        const title = displayNameFor(acc);
        const hasCustomAlias = title !== acc.label;

        const windowsHtml =
          acc.windows && acc.windows.length > 0
            ? acc.windows
                .map((w) => {
                  const rem = extractWindowRemaining(w);
                  const used =
                    w.used !== undefined && w.used !== null
                      ? Math.max(0, Math.min(100, Number(w.used) || 0))
                      : rem !== null
                        ? Math.max(0, Math.min(100, Math.round((100 - rem) * 10) / 10))
                        : 0;
                  const remaining = rem !== null ? rem : Math.round((100 - used) * 10) / 10;
                  const lvl = levelByUsed(100 - remaining);
                  const countdown = formatResetCountdown(w.resetsAt);
                  const exact = formatExactResetTime(w.resetsAt);
                  return `
                    <div class="window-box">
                      <div class="window-head">
                        <span class="window-name">${escapeHtml(w.name)}</span>
                        <span class="window-metrics">
                          <span class="window-remaining ${lvl}">剩 ${formatPercent(remaining)}</span>
                          <span class="window-used-sub">已用 ${formatPercent(used)}</span>
                        </span>
                      </div>
                      <div class="progress-track">
                        <div class="progress-bar ${lvl === "ok" ? "" : lvl}" style="width:${used}%"></div>
                      </div>
                      ${
                        countdown || exact
                          ? `<div class="window-foot">
                              <span data-reset-at="${escapeHtml(w.resetsAt || "")}">${escapeHtml(countdown || "重置时间")}</span>
                              <span>${escapeHtml(exact)}</span>
                            </div>`
                          : ""
                      }
                      ${renderTrendRow(w.trend, lvl)}
                    </div>
                  `;
                })
                .join("")
            : `<div class="window-empty">${escapeHtml(
                acc.probeError ||
                  acc.statusMessage ||
                  (acc.disabled
                    ? "账号已禁用，未探测实时额度"
                    : acc.supported
                      ? "暂无额度窗口数据"
                      : "该渠道暂不支持上游额度探针")
              )}</div>`;

        const toggleLabel = acc.disabled ? "启用" : "禁用";
        const nextDisabled = acc.disabled ? "0" : "1";
        const minRem = minRemainingOfAccount(acc);
        const donutHtml =
          minRem !== null && !acc.disabled
            ? renderDonutSvg(minRem, levelByUsed(100 - minRem))
            : "";

        const accInstId = acc.instanceId || state.currentInstanceId;
        const instPill =
          isAllMode() && acc.instanceLabel
            ? `<span class="pill">${escapeHtml(acc.instanceLabel)}</span>`
            : "";

        return `
          <article class="account-card ${acc.disabled ? "is-disabled" : ""} ${lowQuota ? "is-low-quota" : ""}">
            <div class="account-head">
              <div class="account-identity">
                <div class="family-avatar fam-${escapeHtml(acc.family)}">${escapeHtml(famInfo.badge)}</div>
                <div style="min-width:0;">
                  <div class="account-title">${escapeHtml(title)}</div>
                  ${hasCustomAlias ? `<div class="account-sub">${escapeHtml(acc.label)}</div>` : ""}
                  <div class="account-meta">
                    ${instPill}
                    <span class="pill ${statusClass}"><span class="status-dot"></span>${statusText}</span>
                    ${lowQuota && !acc.unavailable ? `<span class="pill danger">低额度预警</span>` : ""}
                    ${acc.plan ? `<span class="pill">${escapeHtml(acc.plan)}</span>` : ""}
                    ${showBalance ? `<span class="pill ok">${escapeHtml(acc.balance)}</span>` : ""}
                  </div>
                </div>
              </div>
              <div class="head-right">
                ${donutHtml}
              </div>
            </div>
            <div class="windows-list">${windowsHtml}</div>
            <div class="account-foot">
              <span class="account-foot-file" title="${escapeHtml(acc.name)}">${escapeHtml(acc.name)} · #${escapeHtml(acc.authIndex || "-")}</span>
              <div class="card-actions">
                <button type="button" class="btn-compact ghost" title="刷新该账号额度" data-action="refresh-one" data-instance="${escapeHtml(accInstId)}" data-name="${escapeHtml(acc.name)}">↻</button>
                <button type="button" class="btn-compact ghost" data-action="detail" data-instance="${escapeHtml(accInstId)}" data-name="${escapeHtml(acc.name)}">详情</button>
                <button type="button" class="btn-compact" data-action="toggle" data-instance="${escapeHtml(accInstId)}" data-name="${escapeHtml(acc.name)}" data-disabled="${nextDisabled}">${toggleLabel}</button>
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function renderModelUsage() {
    const byModel = state.snapshot?.localUsage?.byModel;
    if (!byModel || Object.keys(byModel).length === 0) {
      els.usageSection.hidden = true;
      return;
    }
    const rows = Object.entries(byModel).sort((a, b) => b[1].totalTokens - a[1].totalTokens);
    els.modelUsageBody.innerHTML = rows
      .map(
        ([model, st]) => `
          <tr>
            <td>${escapeHtml(model)}</td>
            <td>${st.requests}</td>
            <td>${st.failures}</td>
            <td>${formatCompact(st.totalTokens)}</td>
          </tr>
        `
      )
      .join("");
    els.usageSection.hidden = false;
  }

  function buildMarkdownSummary() {
    if (isAllMode() && state.overview) {
      const ov = state.overview;
      const lines = [
        `## CLIProxyAPI 多实例额度总览 (${ov.summary.healthyInstances}/${ov.summary.totalInstances} 在线)`,
        `- 同步时间：${new Date(ov.fetchedAt).toLocaleString()}`,
        `- 活跃账号：${ov.summary.activeAccounts}/${ov.summary.totalAccounts}`,
        "",
      ];
      for (const acc of ov.accounts || []) {
        const name = displayNameFor(acc);
        const status = acc.disabled ? "已禁用" : acc.unavailable ? "不可用" : "运行中";
        const wins = (acc.windows || [])
          .map((w) => {
            const rem = w.remaining ?? Math.round((100 - (Number(w.used) || 0)) * 10) / 10;
            const reset = formatExactResetTime(w.resetsAt);
            return `${w.name} 剩 ${formatPercent(rem)}${reset ? ` (${reset}重置)` : ""}`;
          })
          .join(" | ");
        lines.push(`- **[${acc.instanceLabel}][${acc.family.toUpperCase()}] ${name}** (${status}): ${wins || acc.probeError || "无窗口数据"}`);
      }
      return lines.join("\n");
    }

    const snap = state.snapshot;
    if (!snap) return "";
    const lines = [
      `## CLIProxyAPI 额度摘要 (${snap.instance.label})`,
      `- 同步时间：${new Date(snap.fetchedAt).toLocaleString()}`,
      `- 活跃账号：${snap.summary.activeAccounts}/${snap.summary.totalAccounts}（API ${snap.apiVersion}）`,
      "",
    ];
    for (const acc of snap.accounts || []) {
      const name = displayNameFor(acc);
      const status = acc.disabled ? "已禁用" : acc.unavailable ? "不可用" : "运行中";
      const wins = (acc.windows || [])
        .map((w) => {
          const rem = w.remaining ?? Math.round((100 - (Number(w.used) || 0)) * 10) / 10;
          const reset = formatExactResetTime(w.resetsAt);
          return `${w.name} 剩 ${formatPercent(rem)}${reset ? ` (${reset}重置)` : ""}`;
        })
        .join(" | ");
      lines.push(`- **[${acc.family.toUpperCase()}] ${name}** (${status}${acc.plan ? ` · ${acc.plan}` : ""}): ${wins || acc.probeError || "无窗口数据"}`);
    }
    return lines.join("\n");
  }

  async function copyTextSafe(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {}
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    document.body.removeChild(ta);
    return ok;
  }

  function openAccountDetail(accountName, instanceId = "") {
    const targetInstId = instanceId || state.currentInstanceId;
    const acc = activeAccountsList().find(
      (a) => a.name === accountName && (!a.instanceId || a.instanceId === targetInstId)
    );
    if (!acc) return;
    resetAuthDeleteArm();
    state.detailAccountName = acc.name;
    state.detailInstanceId = acc.instanceId || state.currentInstanceId;
    els.detailTitle.textContent = `${displayNameFor(acc)} · 账号详情`;
    const rows = [
      ...(acc.instanceLabel ? [["所属实例", acc.instanceLabel]] : []),
      ["渠道类型", acc.family],
      ["凭证文件", acc.name],
      ["Auth Index", acc.authIndex || "-"],
      ["账号标识", acc.email || acc.label || "-"],
      ["套餐计划", acc.plan || "-"],
      ["当前状态", acc.disabled ? "已禁用" : acc.unavailable ? "冷却/不可用" : "运行中"],
      ["优先级", String(acc.priority ?? 0)],
      ["更新时间", acc.updatedAt || "-"],
      ["状态消息", acc.statusMessage || acc.probeError || "正常"],
    ];
    els.detailKv.innerHTML = rows
      .map(
        ([k, v]) =>
          `<div class="kv-key">${escapeHtml(k)}</div><div class="kv-val">${escapeHtml(v)}</div>`
      )
      .join("");

    // F4.1: 窗口速率明细
    if (Array.isArray(acc.windows) && acc.windows.length > 0) {
      els.detailWindowsSection.hidden = false;
      els.detailWindowsList.innerHTML = acc.windows
        .map((w) => {
          const rem = extractWindowRemaining(w);
          const remText = rem !== null ? formatPercent(rem) : "-";
          const lvl = rem !== null ? levelByUsed(100 - rem) : "ok";
          const cd = formatResetCountdown(w.resetsAt);
          const exact = formatExactResetTime(w.resetsAt);
          const resetText = [cd, exact].filter(Boolean).join(" · ");
          const trend = w.trend;
          let trendBadge = "";
          if (trend && Number(trend.ratePerHour) > 0) {
            const rateStr = `${trend.ratePerHour}%/h`;
            if (trend.willSurviveReset === false) {
              const depStr =
                trend.depletesInSecs !== null && trend.depletesInSecs !== undefined
                  ? `预计 ${formatDurationShort(trend.depletesInSecs)}后耗尽`
                  : "重置前将耗尽";
              trendBadge = `<span class="pill danger">${escapeHtml(rateStr)} · ${escapeHtml(depStr)}</span>`;
            } else {
              trendBadge = `<span class="pill ok">${escapeHtml(rateStr)} · 可撑到重置</span>`;
            }
          } else if (trend) {
            trendBadge = `<span class="pill">趋势平稳</span>`;
          }
          return `
            <div class="detail-window-item">
              <div>
                <strong>${escapeHtml(w.name)}</strong>
                <span class="window-remaining ${lvl}" style="font-size:12.5px;margin-left:6px;">剩 ${escapeHtml(remText)}</span>
              </div>
              <div class="detail-window-meta">
                ${resetText ? `<span>${escapeHtml(resetText)}</span>` : ""}
                ${trendBadge}
              </div>
            </div>
          `;
        })
        .join("");
    } else {
      els.detailWindowsSection.hidden = true;
      els.detailWindowsList.innerHTML = "";
    }

    // F4.2: 最近流量快照
    const rankingLoaded =
      state.lastRequestsLoadedInstanceId === state.detailInstanceId &&
      state.lastAccountRankingInstanceId === state.detailInstanceId;
    const matchedTraffic = rankingLoaded
      ? state.lastAccountRanking.find(
          (row) =>
            (row.accountName && row.accountName === acc.name) ||
            (acc.authIndex && row.authIndex && String(row.authIndex) === String(acc.authIndex))
        )
      : null;

    if (matchedTraffic) {
      els.detailTrafficSection.hidden = false;
      const failRate = Number(matchedTraffic.failureRate) || 0;
      const rateCls = failRate >= 20 ? "err" : failRate > 0 ? "warn" : "ok";
      const avgLat = matchedTraffic.avgLatencyMs ? `${matchedTraffic.avgLatencyMs}ms` : "-";
      els.detailTrafficBody.innerHTML = `
        <div class="detail-traffic-stat">
          <div class="detail-traffic-k">请求数</div>
          <div class="detail-traffic-v">${matchedTraffic.requests}</div>
        </div>
        <div class="detail-traffic-stat">
          <div class="detail-traffic-k">失败率</div>
          <div class="detail-traffic-v"><span class="status-tag ${rateCls}">${failRate.toFixed(1)}%</span></div>
        </div>
        <div class="detail-traffic-stat">
          <div class="detail-traffic-k">平均耗时</div>
          <div class="detail-traffic-v">${escapeHtml(avgLat)}</div>
        </div>
        <div class="detail-traffic-stat">
          <div class="detail-traffic-k">总 Token</div>
          <div class="detail-traffic-v">${escapeHtml(formatCompact(matchedTraffic.totalTokens))}</div>
        </div>
      `;
    } else if (rankingLoaded) {
      els.detailTrafficSection.hidden = false;
      els.detailTrafficBody.innerHTML =
        '<div class="muted" style="font-size:12px;">最近请求流水中暂无该账号记录。</div>';
    } else {
      els.detailTrafficSection.hidden = true;
      els.detailTrafficBody.innerHTML = "";
    }

    // F4.3: 重置可用模型探测区
    els.loadAccountModelsBtn.disabled = false;
    els.loadAccountModelsBtn.textContent = "探测可用模型";
    els.detailModelsResult.className = "detail-models-result muted";
    els.detailModelsResult.textContent = "点击「探测可用模型」查询该凭证支持的模型列表。";

    els.fAlias.value = state.prefs.aliases?.[aliasKeyFor(acc)] || "";
    els.detailDialog.showModal();
  }

  function renderServerLogs(autoScroll = false) {
    if (!state.logEntries || state.logEntries.length === 0) {
      els.serverLogsList.hidden = true;
      els.serverLogsList.innerHTML = "";
      els.serverLogsEmpty.hidden = false;
      return;
    }

    const viewport = els.serverLogsList;
    const wasNearBottom =
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 36;

    els.serverLogsEmpty.hidden = true;
    viewport.hidden = false;
    viewport.innerHTML = state.logEntries
      .map((entry) => {
        const lvl = String(entry.level || "unknown").toLowerCase();
        const lvlCls = ["error", "warn", "info", "debug"].includes(lvl) ? `lvl-${lvl}` : "";
        const lvlText = lvl === "unknown" ? "LOG" : lvl.toUpperCase();
        const tsHtml = entry.timestamp
          ? `<span class="log-ts">${escapeHtml(entry.timestamp)}</span>`
          : "";
        const text = entry.message || entry.raw || "";
        const rowTone =
          lvlCls === "level-error" ? "lvl-error" : lvlCls === "level-warn" ? "lvl-warn" : "";
        return `
          <div class="log-row ${rowTone}">
            ${tsHtml}
            <span class="log-level ${lvlCls}">${escapeHtml(lvlText)}</span>
            <span class="log-msg">${escapeHtml(text)}</span>
          </div>
        `;
      })
      .join("");

    if (autoScroll || wasNearBottom) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  }

  async function fetchServerLogs({ incremental = true } = {}) {
    if (!state.currentInstanceId || isAllMode() || state.logsLoading) return;
    const reqInstanceId = state.currentInstanceId;
    state.logsLoading = true;
    els.loadLogsBtn.disabled = true;
    els.loadLogsBtn.textContent = "拉取中…";

    try {
      const qs = new URLSearchParams({
        instance: reqInstanceId,
        level: state.logLevel || "all",
        q: state.logSearch.trim(),
        limit: "200",
      });
      if (incremental && state.logLatestTimestamp > 0) {
        qs.set("after", String(state.logLatestTimestamp));
      }

      const data = await apiJson(`api/logs?${qs.toString()}`);
      if (reqInstanceId !== state.currentInstanceId || isAllMode()) {
        return;
      }

      if (data.available === false) {
        const reason = data.reason || "CLIProxyAPI 未开启 logging-to-file 或不支持日志接口";
        stopLogPolling();
        els.serverLogsMeta.hidden = false;
        els.serverLogsMeta.textContent = reason;
        els.serverLogsList.hidden = true;
        els.serverLogsEmpty.hidden = false;
        els.serverLogsEmpty.textContent = reason;
        return;
      }

      state.logHasLoaded = true;
      const nextTs = Number(data.latestTimestamp);
      if (Number.isFinite(nextTs) && nextTs > state.logLatestTimestamp) {
        state.logLatestTimestamp = nextTs;
      }

      const incoming = Array.isArray(data.entries) ? data.entries : [];
      if (!incremental) {
        state.logEntries = [];
        state.logSeenFingerprints.clear();
      }

      for (const entry of incoming) {
        const fp = `${entry.timestamp || ""}|${entry.raw || ""}`;
        if (state.logSeenFingerprints.has(fp)) continue;
        state.logSeenFingerprints.add(fp);
        state.logEntries.push(entry);
      }

      if (state.logEntries.length > 500) {
        state.logEntries = state.logEntries.slice(-500);
        state.logSeenFingerprints = new Set(
          state.logEntries.map((e) => `${e.timestamp || ""}|${e.raw || ""}`)
        );
      }

      els.serverLogsMeta.hidden = false;
      const cursorStr = state.logLatestTimestamp > 0 ? ` · 游标 ${state.logLatestTimestamp}` : "";
      els.serverLogsMeta.textContent = `已缓冲 ${state.logEntries.length} 条（本次匹配 ${data.totalMatched ?? incoming.length} 条${cursorStr}）`;

      if (state.logEntries.length === 0) {
        els.serverLogsEmpty.textContent = "当前筛选条件下暂无匹配日志。";
      }
      renderServerLogs(!incremental || state.logAutoFollow);
    } catch (err) {
      if (reqInstanceId !== state.currentInstanceId || isAllMode()) return;
      els.serverLogsMeta.hidden = false;
      els.serverLogsMeta.textContent = `拉取运行日志失败：${err.message}`;
      if (state.logEntries.length === 0) {
        els.serverLogsEmpty.hidden = false;
        els.serverLogsEmpty.textContent = `拉取运行日志失败：${err.message}`;
      }
    } finally {
      state.logsLoading = false;
      els.loadLogsBtn.disabled = false;
      els.loadLogsBtn.textContent = state.logHasLoaded ? "增量拉取" : "加载日志";
    }
  }

  // 事件绑定
  els.riskAlertBanner.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("#riskAlertToggleBtn");
    if (!btn) return;
    const next = !state.viewPrefs.onlyAlerts;
    state.viewPrefs.onlyAlerts = next;
    els.onlyAlertsToggle.checked = next;
    renderRiskAlertBanner();
    renderAccounts();
    try {
      await saveViewPrefsPatch({ onlyAlerts: next });
    } catch {}
  });

  els.instanceSelect.addEventListener("change", () => {
    resetDeleteArm();
    resetBatchArms();
    state.currentInstanceId = els.instanceSelect.value;
    state.snapshot = null;
    state.overview = null;
    state.poolSummary = null;
    resetSubPanels();
    updateModeControls();
    loadSnapshot(false);
  });

  els.allInstancesGrid.addEventListener("click", (ev) => {
    const target = ev.target.closest("[data-jump-instance]");
    if (!target) return;
    const id = target.dataset.jumpInstance;
    if (!id) return;
    state.currentInstanceId = id;
    els.instanceSelect.value = id;
    state.snapshot = null;
    state.overview = null;
    state.poolSummary = null;
    resetSubPanels();
    updateModeControls();
    loadSnapshot(false);
  });

  els.sortSelect.addEventListener("change", async () => {
    const sortBy = els.sortSelect.value || "priority";
    state.viewPrefs.sortBy = sortBy;
    syncPinLowQuotaControl();
    renderAccounts();
    try {
      await saveViewPrefsPatch({ sortBy });
    } catch {}
  });

  els.onlyAlertsToggle.addEventListener("change", async () => {
    const onlyAlerts = Boolean(els.onlyAlertsToggle.checked);
    state.viewPrefs.onlyAlerts = onlyAlerts;
    renderRiskAlertBanner();
    renderAccounts();
    try {
      await saveViewPrefsPatch({ onlyAlerts });
    } catch {}
  });

  els.autoRefreshSelect.addEventListener("change", async () => {
    const sec = Number(els.autoRefreshSelect.value) || 0;
    state.viewPrefs.autoRefreshSec = sec;
    configureAutoRefresh(sec);
    try {
      await saveViewPrefsPatch({ autoRefreshSec: sec });
    } catch {}
  });

  els.thresholdSelect.addEventListener("change", async () => {
    const val = Number(els.thresholdSelect.value) || 20;
    state.prefs.lowQuotaThreshold = val;
    try {
      await savePrefsPatch({ lowQuotaThreshold: val });
      await loadSnapshot(false);
    } catch (err) {
      showBanner(`保存告警阈值失败：${err.message}`, true);
    }
  });

  els.pinLowQuotaToggle.addEventListener("change", async () => {
    const checked = els.pinLowQuotaToggle.checked;
    state.prefs.pinLowQuota = checked;
    renderAccounts();
    try {
      await savePrefsPatch({ pinLowQuota: checked });
    } catch {}
  });

  els.copySummaryBtn.addEventListener("click", async () => {
    const md = buildMarkdownSummary();
    if (!md) return;
    const ok = await copyTextSafe(md);
    showToast(ok ? "已复制脱敏额度摘要" : "复制失败，请手动重试");
  });

  els.refreshBtn.addEventListener("click", () => loadSnapshot(true));
  els.loadRequestsBtn.addEventListener("click", loadRecentRequests);
  els.loadConfigBtn.addEventListener("click", loadRuntimeConfig);

  els.batchDisableBtn.addEventListener("click", async () => {
    if (!state.snapshot || isAllMode()) return;
    const targets = (state.snapshot.accounts || []).filter(isExhaustedOrUnavailable);
    if (targets.length === 0) return;
    if (!state.batchDisableArmed) {
      state.batchDisableArmed = true;
      els.batchDisableBtn.textContent = `确认禁用这 ${targets.length} 个账号？`;
      state.batchDisableTimer = setTimeout(resetBatchArms, 4000);
      return;
    }
    resetBatchArms();
    els.batchDisableBtn.disabled = true;
    try {
      const res = await apiJson("api/accounts/batch-toggle", {
        method: "POST",
        body: JSON.stringify({
          instanceId: state.currentInstanceId,
          names: targets.map((a) => a.name),
          disabled: true,
        }),
      });
      showToast(`已禁用 ${res.succeeded}/${res.total} 个耗尽/冷却账号`);
      if (res.failed > 0) {
        const reasons = (res.results || [])
          .filter((r) => !r.ok)
          .map((r) => `${r.name}: ${r.error}`)
          .join("；");
        showBanner(`部分账号禁用失败 (${res.failed}/${res.total})：${reasons}`, true);
      }
      await loadSnapshot(true);
    } catch (err) {
      showBanner(`批量禁用失败：${err.message}`, true);
    } finally {
      updateBatchButtonsLabel();
    }
  });

  els.batchEnableBtn.addEventListener("click", async () => {
    if (!state.snapshot || isAllMode()) return;
    const targets = (state.snapshot.accounts || []).filter((a) => a.disabled);
    if (targets.length === 0) return;
    if (!state.batchEnableArmed) {
      state.batchEnableArmed = true;
      els.batchEnableBtn.textContent = `确认恢复这 ${targets.length} 个账号？`;
      state.batchEnableTimer = setTimeout(resetBatchArms, 4000);
      return;
    }
    resetBatchArms();
    els.batchEnableBtn.disabled = true;
    try {
      const res = await apiJson("api/accounts/batch-toggle", {
        method: "POST",
        body: JSON.stringify({
          instanceId: state.currentInstanceId,
          names: targets.map((a) => a.name),
          disabled: false,
        }),
      });
      showToast(`已恢复 ${res.succeeded}/${res.total} 个已禁用账号`);
      if (res.failed > 0) {
        const reasons = (res.results || [])
          .filter((r) => !r.ok)
          .map((r) => `${r.name}: ${r.error}`)
          .join("；");
        showBanner(`部分账号恢复失败 (${res.failed}/${res.total})：${reasons}`, true);
      }
      await loadSnapshot(true);
    } catch (err) {
      showBanner(`批量恢复失败：${err.message}`, true);
    } finally {
      updateBatchButtonsLabel();
    }
  });

  els.searchInput.addEventListener("input", () => {
    state.searchQuery = els.searchInput.value;
    renderAccounts();
  });

  els.showDisabledToggle.addEventListener("change", () => {
    state.showDisabled = els.showDisabledToggle.checked;
    renderAccounts();
  });

  els.accountsGrid.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("button[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const name = btn.dataset.name;
    const targetInstanceId = btn.dataset.instance || state.currentInstanceId;

    if (action === "detail") {
      openAccountDetail(name, targetInstanceId);
      return;
    }

    if (action === "refresh-one") {
      btn.disabled = true;
      try {
        const res = await apiJson("api/accounts/refresh", {
          method: "POST",
          body: JSON.stringify({ instanceId: targetInstanceId, name }),
        });
        if (res.account) {
          if (isAllMode()) {
            await loadSnapshot(false);
          } else if (state.snapshot) {
            state.snapshot.accounts = state.snapshot.accounts.map((a) =>
              a.name === res.account.name ? res.account : a
            );
            state.snapshot.summary = {
              totalAccounts: state.snapshot.accounts.length,
              activeAccounts: state.snapshot.accounts.filter((a) => !a.disabled && !a.unavailable).length,
              disabledAccounts: state.snapshot.accounts.filter((a) => a.disabled).length,
              unavailableAccounts: state.snapshot.accounts.filter((a) => !a.disabled && a.unavailable).length,
              probedAccounts: state.snapshot.accounts.filter((a) => a.probed).length,
              byFamily: state.snapshot.accounts.reduce((acc, item) => {
                acc[item.family] = (acc[item.family] || 0) + 1;
                return acc;
              }, {}),
            };
            state.snapshot.fetchedAt = new Date().toISOString();
            if (res.poolSummary) {
              state.poolSummary = res.poolSummary;
            }
            renderDashboard();
          }
          showToast("已刷新单账号额度");
        }
      } catch (err) {
        showBanner(`单账号刷新失败：${err.message}`, true);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === "toggle") {
      const disabled = btn.dataset.disabled === "1";
      btn.disabled = true;
      try {
        await apiJson("api/accounts/toggle", {
          method: "POST",
          body: JSON.stringify({
            instanceId: targetInstanceId,
            name,
            disabled,
          }),
        });
        await loadSnapshot(true);
      } catch (err) {
        showBanner(`更新账号状态失败：${err.message}`, true);
        btn.disabled = false;
      }
    }
  });

  els.closeDetailBtn.addEventListener("click", () => {
    resetAuthDeleteArm();
    els.detailDialog.close();
  });
  els.detailDialog.addEventListener("close", resetAuthDeleteArm);

  els.loadAccountModelsBtn.addEventListener("click", async () => {
    const reqInstId = state.detailInstanceId;
    const reqName = state.detailAccountName;
    if (!reqInstId || !reqName) return;

    els.loadAccountModelsBtn.disabled = true;
    els.loadAccountModelsBtn.textContent = "探测中…";
    els.detailModelsResult.className = "detail-models-result muted";
    els.detailModelsResult.textContent = "正在探测该凭证支持的可用模型…";

    try {
      const qs = new URLSearchParams({ instance: reqInstId, name: reqName });
      const data = await apiJson(`api/auth-files/models?${qs.toString()}`);
      if (reqInstId !== state.detailInstanceId || reqName !== state.detailAccountName || !els.detailDialog.open) {
        return;
      }
      if (data.available === false) {
        els.detailModelsResult.className = "detail-models-result muted";
        els.detailModelsResult.textContent = "当前 CLIProxyAPI 实例暂未开放 /auth-files/models 接口。";
        return;
      }
      const models = Array.isArray(data.models) ? data.models : [];
      if (models.length === 0) {
        els.detailModelsResult.className = "detail-models-result muted";
        els.detailModelsResult.textContent = "该凭证暂未返回可用模型。";
        return;
      }

      els.detailModelsResult.className = "detail-models-result";
      els.detailModelsResult.innerHTML = `<div class="models-chips">${models
        .map((m) => {
          const id = m.id || m.displayName || "";
          const label = m.displayName && m.displayName !== id ? `${m.displayName} (${id})` : id;
          const owner = m.ownedBy ? `<span class="model-chip-owner">${escapeHtml(m.ownedBy)}</span>` : "";
          return `<span class="model-chip" title="${escapeHtml(id)}"><span>${escapeHtml(label)}</span>${owner}</span>`;
        })
        .join("")}</div>`;
    } catch (err) {
      if (reqInstId !== state.detailInstanceId || reqName !== state.detailAccountName || !els.detailDialog.open) {
        return;
      }
      els.detailModelsResult.className = "detail-models-result test-msg err";
      els.detailModelsResult.textContent = `探测可用模型失败：${err.message}`;
    } finally {
      if (reqInstId === state.detailInstanceId && reqName === state.detailAccountName) {
        els.loadAccountModelsBtn.disabled = false;
        els.loadAccountModelsBtn.textContent = "重新探测";
      }
    }
  });

  els.deleteAuthFileBtn.addEventListener("click", async () => {
    if (!state.detailAccountName || !state.detailInstanceId) return;
    if (!state.authDeleteArmed) {
      state.authDeleteArmed = true;
      els.deleteAuthFileBtn.textContent = "确认永久删除？";
      state.authDeleteTimer = setTimeout(resetAuthDeleteArm, 4000);
      return;
    }
    resetAuthDeleteArm();
    els.deleteAuthFileBtn.disabled = true;
    try {
      await apiJson("api/auth-files/delete", {
        method: "POST",
        body: JSON.stringify({
          instanceId: state.detailInstanceId,
          name: state.detailAccountName,
        }),
      });
      els.detailDialog.close();
      showToast(`已删除凭证 ${state.detailAccountName}`);
      await loadSnapshot(true);
    } catch (err) {
      showBanner(`删除凭证失败：${err.message}`, true);
    } finally {
      els.deleteAuthFileBtn.disabled = false;
    }
  });

  els.saveAliasBtn.addEventListener("click", async () => {
    if (!state.detailAccountName) return;
    const key = `${state.detailInstanceId || state.currentInstanceId}::${state.detailAccountName}`;
    try {
      await savePrefsPatch({ aliasKey: key, aliasValue: els.fAlias.value.trim() });
      els.detailDialog.close();
      renderAccounts();
      showToast("备注已保存");
    } catch (err) {
      showBanner(`保存备注失败：${err.message}`, true);
    }
  });

  // 凭证导入弹窗
  els.uploadAuthBtn.addEventListener("click", () => {
    if (!state.currentInstanceId || isAllMode()) return;
    els.fAuthFile.value = "";
    els.fAuthName.value = "";
    els.fAuthJson.value = "";
    els.uploadResult.textContent = "";
    els.uploadResult.className = "test-msg";
    els.uploadAuthDialog.showModal();
  });

  els.cancelUploadBtn.addEventListener("click", () => els.uploadAuthDialog.close());

  els.fAuthFile.addEventListener("change", () => {
    const file = els.fAuthFile.files?.[0];
    if (!file) return;
    if (!els.fAuthName.value.trim()) {
      els.fAuthName.value = file.name;
    }
    const reader = new FileReader();
    reader.onload = () => {
      els.fAuthJson.value = String(reader.result || "");
    };
    reader.readAsText(file);
  });

  els.confirmUploadBtn.addEventListener("click", async () => {
    const name = els.fAuthName.value.trim();
    const rawJson = els.fAuthJson.value.trim();
    if (!name || !rawJson) {
      els.uploadResult.className = "test-msg err";
      els.uploadResult.textContent = "请填写凭证文件名与 JSON 内容。";
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("必须是 JSON 对象");
      }
    } catch (err) {
      els.uploadResult.className = "test-msg err";
      els.uploadResult.textContent = `JSON 格式有误：${err.message}`;
      return;
    }
    els.confirmUploadBtn.disabled = true;
    els.uploadResult.className = "test-msg";
    els.uploadResult.textContent = "正在上传导入…";
    try {
      const res = await apiJson("api/auth-files/upload", {
        method: "POST",
        body: JSON.stringify({
          instanceId: state.currentInstanceId,
          name,
          content: parsed,
        }),
      });
      els.uploadAuthDialog.close();
      showToast(`凭证 ${res.name} 导入成功`);
      await loadSnapshot(true);
    } catch (err) {
      els.uploadResult.className = "test-msg err";
      els.uploadResult.textContent = `导入失败：${err.message}`;
    } finally {
      els.confirmUploadBtn.disabled = false;
    }
  });

  // 导出弹窗（CSV / JSON）
  els.exportBtn.addEventListener("click", () => {
    els.exportResult.textContent = "";
    els.exportResult.className = "test-msg";
    els.exportDialog.showModal();
  });

  els.cancelExportBtn.addEventListener("click", () => els.exportDialog.close());

  async function fetchExportPayload() {
    const type = els.fExportType.value;
    const format = els.fExportFormat.value;
    const qs = new URLSearchParams({
      type,
      format,
      instance: state.currentInstanceId,
    });
    const res = await fetch(`api/export?${qs.toString()}`, {
      headers: PAGE_TOKEN ? { "X-Cliproxy-Token": PAGE_TOKEN } : {},
    });
    if (res.status === 401) {
      const key = "__cliproxy_reloaded";
      if (!window.name.includes(key)) {
        window.name = `${window.name} ${key}`.trim();
        window.location.reload();
        return new Promise(() => {});
      }
    }
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }
    const text = await res.text();
    const cd = res.headers.get("content-disposition") || "";
    const match = cd.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : `cliproxy-${type}.${format}`;
    const mime = format === "csv" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8";
    return { text, filename, mime };
  }

  els.copyExportBtn.addEventListener("click", async () => {
    els.copyExportBtn.disabled = true;
    els.exportResult.className = "test-msg";
    els.exportResult.textContent = "正在生成导出内容…";
    try {
      const { text } = await fetchExportPayload();
      const ok = await copyTextSafe(text);
      els.exportResult.className = ok ? "test-msg ok" : "test-msg err";
      els.exportResult.textContent = ok ? "已复制到剪贴板。" : "复制失败，请尝试下载文件。";
      if (ok) showToast("导出内容已复制到剪贴板");
    } catch (err) {
      els.exportResult.className = "test-msg err";
      els.exportResult.textContent = `导出失败：${err.message}`;
    } finally {
      els.copyExportBtn.disabled = false;
    }
  });

  els.downloadExportBtn.addEventListener("click", async () => {
    els.downloadExportBtn.disabled = true;
    els.exportResult.className = "test-msg";
    els.exportResult.textContent = "正在准备下载…";
    try {
      const { text, filename, mime } = await fetchExportPayload();
      const blob = new Blob([text], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      els.exportResult.className = "test-msg ok";
      els.exportResult.textContent = `已触发下载：${filename}（若宿主限制下载，请点「复制内容」）。`;
      showToast(`已导出 ${filename}`);
    } catch (err) {
      els.exportResult.className = "test-msg err";
      els.exportResult.textContent = `导出失败：${err.message}`;
    } finally {
      els.downloadExportBtn.disabled = false;
    }
  });

  const openAddDialog = () => {
    state.editingInstanceId = "";
    els.instanceDialogTitle.textContent = "添加 CLIProxyAPI 实例";
    els.testResult.textContent = "";
    els.testResult.className = "test-msg";
    els.fBaseUrl.value = "http://127.0.0.1:8317";
    els.fKey.value = "";
    els.fKey.placeholder = "remote-management.secret-key";
    els.fLabel.value = "";
    els.instanceDialog.showModal();
  };

  const openEditDialog = () => {
    if (!state.currentInstanceId || isAllMode()) return;
    const inst = state.instances.find((i) => i.id === state.currentInstanceId);
    if (!inst) return;
    state.editingInstanceId = inst.id;
    els.instanceDialogTitle.textContent = "编辑 CLIProxyAPI 实例";
    els.testResult.textContent = "";
    els.testResult.className = "test-msg";
    els.fBaseUrl.value = inst.baseUrl || "";
    els.fLabel.value = inst.label || "";
    els.fKey.value = "";
    els.fKey.placeholder = `留空保持当前密钥（${inst.maskedKey || "已配置"}）`;
    els.instanceDialog.showModal();
  };

  els.addInstanceBtn.addEventListener("click", openAddDialog);
  els.emptyAddBtn.addEventListener("click", openAddDialog);
  els.editInstanceBtn.addEventListener("click", openEditDialog);
  els.cancelDialogBtn.addEventListener("click", () => {
    state.editingInstanceId = "";
    els.instanceDialog.close();
  });
  els.instanceDialog.addEventListener("close", () => {
    state.editingInstanceId = "";
  });

  els.deleteInstanceBtn.addEventListener("click", async () => {
    if (!state.currentInstanceId || isAllMode()) return;
    if (!state.deleteArmed) {
      state.deleteArmed = true;
      els.deleteInstanceBtn.textContent = "确认删除？";
      state.deleteTimer = setTimeout(resetDeleteArm, 4000);
      return;
    }
    resetDeleteArm();
    resetLogViewer();
    try {
      await apiJson(`api/instances/${encodeURIComponent(state.currentInstanceId)}`, {
        method: "DELETE",
      });
      state.snapshot = null;
      state.poolSummary = null;
      const hasAny = await loadInstances();
      if (hasAny) {
        await loadSnapshot(true);
      }
    } catch (err) {
      showBanner(`删除实例失败：${err.message}`, true);
    }
  });

  els.testConnBtn.addEventListener("click", async () => {
    const baseUrl = els.fBaseUrl.value.trim();
    const managementKey = els.fKey.value.trim();
    const isEdit = Boolean(state.editingInstanceId);
    if (!isEdit && (!baseUrl || !managementKey)) {
      els.testResult.className = "test-msg err";
      els.testResult.textContent = "请先填写服务地址与 Management Secret Key。";
      return;
    }
    els.testResult.className = "test-msg";
    els.testResult.textContent = "正在测试连接…";
    try {
      const payload = isEdit
        ? {
            instanceId: state.editingInstanceId,
            baseUrl,
            apiVersion: "v0",
            ...(managementKey ? { managementKey } : {}),
          }
        : {
            baseUrl,
            managementKey,
            apiVersion: "v0",
          };
      const res = await apiJson("api/instances/test", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      els.testResult.className = "test-msg ok";
      els.testResult.textContent = `连接成功（API ${res.apiVersion}），检测到 ${res.accountCount} 个托管账号。`;
    } catch (err) {
      els.testResult.className = "test-msg err";
      els.testResult.textContent = `测试失败：${err.message}`;
    }
  });

  els.saveInstanceBtn.addEventListener("click", async () => {
    const baseUrl = els.fBaseUrl.value.trim();
    const managementKey = els.fKey.value.trim();
    const isEdit = Boolean(state.editingInstanceId);
    if (!baseUrl) {
      els.testResult.className = "test-msg err";
      els.testResult.textContent = "请填写服务地址。";
      return;
    }
    if (!isEdit && !managementKey) {
      els.testResult.className = "test-msg err";
      els.testResult.textContent = "请填写服务地址与 Management Secret Key。";
      return;
    }
    els.saveInstanceBtn.disabled = true;
    try {
      const payload = isEdit
        ? {
            id: state.editingInstanceId,
            label: els.fLabel.value.trim(),
            baseUrl,
            apiVersion: "v0",
            managementKey,
            keepExistingKey: !managementKey,
          }
        : {
            baseUrl,
            managementKey,
            label: els.fLabel.value.trim(),
            apiVersion: "v0",
          };
      const saved = await apiJson("api/instances", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      state.editingInstanceId = "";
      els.instanceDialog.close();
      state.currentInstanceId = saved.instance.id;
      await loadInstances();
      await loadSnapshot(true);
      showToast(isEdit ? "实例配置已更新" : "实例已添加");
    } catch (err) {
      els.testResult.className = "test-msg err";
      els.testResult.textContent = `保存失败：${err.message}`;
    } finally {
      els.saveInstanceBtn.disabled = false;
    }
  });

  // F5: 运行日志查看器事件绑定
  els.loadLogsBtn.addEventListener("click", () => {
    fetchServerLogs({ incremental: state.logHasLoaded });
  });

  els.clearLogsBtn.addEventListener("click", () => {
    state.logEntries = [];
    state.logSeenFingerprints.clear();
    state.logLatestTimestamp = 0;
    state.logHasLoaded = false;
    els.loadLogsBtn.textContent = "加载日志";
    els.serverLogsList.innerHTML = "";
    els.serverLogsList.hidden = true;
    els.serverLogsMeta.hidden = true;
    els.serverLogsEmpty.hidden = false;
    els.serverLogsEmpty.textContent =
      "已清空日志缓冲。点击「加载日志」重新拉取 CLIProxyAPI 运行日志。";
  });

  els.logLevelSelect.addEventListener("change", () => {
    state.logLevel = els.logLevelSelect.value || "all";
    state.logLatestTimestamp = 0;
    state.logEntries = [];
    state.logSeenFingerprints.clear();
    if (state.logHasLoaded || state.logAutoFollow) {
      fetchServerLogs({ incremental: false });
    }
  });

  els.logSearchInput.addEventListener("input", () => {
    state.logSearch = els.logSearchInput.value || "";
    if (state.logSearchTimer) {
      clearTimeout(state.logSearchTimer);
    }
    state.logSearchTimer = setTimeout(() => {
      state.logSearchTimer = null;
      state.logLatestTimestamp = 0;
      state.logEntries = [];
      state.logSeenFingerprints.clear();
      if (state.logHasLoaded || state.logAutoFollow) {
        fetchServerLogs({ incremental: false });
      }
    }, 250);
  });

  els.logAutoFollowToggle.addEventListener("change", () => {
    const enabled = Boolean(els.logAutoFollowToggle.checked);
    if (!enabled) {
      stopLogPolling();
      return;
    }
    state.logAutoFollow = true;
    if (state.logFollowTimer) clearInterval(state.logFollowTimer);
    state.logFollowTimer = setInterval(() => {
      if (!state.logsLoading && state.currentInstanceId && !isAllMode()) {
        fetchServerLogs({ incremental: true });
      }
    }, 5000);
    fetchServerLogs({ incremental: state.logHasLoaded });
  });

  function renderFilteredRequests() {
    const items = Array.isArray(state.recentRequestItems) ? state.recentRequestItems : [];
    const reqSearchEl = document.getElementById("reqSearchInput");
    const reqOnlyFailedEl = document.getElementById("reqOnlyFailedToggle");
    const reqTitleEl = document.getElementById("requestsListTitle");
    const kw = (reqSearchEl?.value || "").trim().toLowerCase();
    const onlyFailed = Boolean(reqOnlyFailedEl?.checked);

    const filtered = items.filter((r) => {
      if (onlyFailed && !r.failed) return false;
      if (kw) {
        const hay = `${r.model || ""} ${r.source || ""} ${r.authIndex || ""}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    if (reqTitleEl) {
      reqTitleEl.textContent =
        filtered.length !== items.length
          ? `最近请求流水（筛选后 ${filtered.length} / ${items.length} 条）`
          : `最近请求流水（${items.length} 条）`;
    }

    els.requestsTableWrap.hidden = false;
    if (filtered.length === 0) {
      els.requestsBody.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center;">当前筛选条件下无匹配请求记录。</td></tr>`;
      return;
    }
    els.requestsBody.innerHTML = filtered
      .slice(0, 80)
      .map((r) => {
        const ts = r.timestamp ? new Date(r.timestamp).toLocaleTimeString() : "-";
        const who = r.source || (r.authIndex ? `#${r.authIndex}` : "-");
        const tok = `${formatCompact(r.totalTokens)}${r.cachedTokens ? ` (${formatCompact(r.cachedTokens)})` : ""}`;
        return `
          <tr>
            <td>${escapeHtml(ts)}</td>
            <td>${escapeHtml(r.model)}</td>
            <td>${escapeHtml(who)}</td>
            <td>${r.latencyMs ? `${r.latencyMs}ms` : "-"}</td>
            <td>${escapeHtml(tok)}</td>
            <td><span class="status-tag ${r.failed ? "err" : "ok"}">${r.failed ? "失败" : "成功"}</span></td>
          </tr>
        `;
      })
      .join("");
  }

  function renderFilteredModelAliases() {
    const aliases = Array.isArray(state.runtimeModelAliases) ? state.runtimeModelAliases : [];
    if (aliases.length === 0) {
      els.modelAliasesWrap.hidden = true;
      return;
    }
    const kw = (document.getElementById("aliasSearchInput")?.value || "").trim().toLowerCase();
    const filtered = kw
      ? aliases.filter((m) => `${m.scope} ${m.from} ${m.to}`.toLowerCase().includes(kw))
      : aliases;
    els.modelAliasesWrap.hidden = false;
    if (filtered.length === 0) {
      els.modelAliasesBody.innerHTML = `<tr><td colspan="3" class="muted" style="text-align:center;">无匹配的模型映射规则。</td></tr>`;
      return;
    }
    els.modelAliasesBody.innerHTML = filtered
      .map(
        (m) => `
          <tr>
            <td>${escapeHtml(m.scope)}</td>
            <td>${escapeHtml(m.from)}</td>
            <td>${escapeHtml(m.to)}</td>
          </tr>
        `
      )
      .join("");
  }

  // 流量与日志子切换、纯前端筛选与一键复制（不触发任何自动加载）
  const trafficSubTabsEl = document.getElementById("trafficSubTabs");
  if (trafficSubTabsEl) {
    trafficSubTabsEl.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-subview]");
      if (!btn) return;
      const target = btn.dataset.subview;
      trafficSubTabsEl.querySelectorAll("button[data-subview]").forEach((b) => {
        b.classList.toggle("active", b.dataset.subview === target);
      });
      document.querySelectorAll(".sub-pane[data-subpane]").forEach((pane) => {
        pane.hidden = pane.dataset.subpane !== target;
      });
    });
  }

  document.getElementById("reqSearchInput")?.addEventListener("input", () => {
    if (state.recentRequestItems?.length) renderFilteredRequests();
  });
  document.getElementById("reqOnlyFailedToggle")?.addEventListener("change", () => {
    if (state.recentRequestItems?.length) renderFilteredRequests();
  });
  document.getElementById("clearRequestsBtn")?.addEventListener("click", async () => {
    if (!state.currentInstanceId || isAllMode()) return;
    try {
      await apiJson("api/requests/clear", {
        method: "POST",
        body: JSON.stringify({ instanceId: state.currentInstanceId }),
      });
      state.recentRequestItems = [];
      state.lastAccountRanking = [];
      els.accountTrafficWrap.hidden = true;
      els.requestsTableWrap.hidden = true;
      els.requestsEmpty.hidden = false;
      els.requestsEmpty.textContent = "已清空本地请求流水缓存，点击「加载流水」可重新拉取。";
      showToast("已清空本地请求流水");
    } catch (err) {
      showBanner(`清空流水失败：${err.message}`, true);
    }
  });
  document.getElementById("aliasSearchInput")?.addEventListener("input", renderFilteredModelAliases);

  document.getElementById("copyLogsBtn")?.addEventListener("click", async () => {
    if (!state.logEntries?.length) {
      showToast("请先手动点击「加载日志」");
      return;
    }
    const text = state.logEntries
      .map((e) => [e.timestamp, e.level ? `[${String(e.level).toUpperCase()}]` : "", e.message || e.raw || ""].filter(Boolean).join(" "))
      .join("\n");
    const ok = await copyTextSafe(text);
    showToast(ok ? `已复制 ${state.logEntries.length} 条脱敏日志` : "复制失败");
  });

  document.getElementById("copyConfigJsonBtn")?.addEventListener("click", async () => {
    const raw = els.runtimeConfigRaw?.textContent || "";
    if (!raw) return;
    const ok = await copyTextSafe(raw);
    showToast(ok ? "已复制脱敏配置 JSON" : "复制失败");
  });

  document.getElementById("timeoutSelect")?.addEventListener("change", async (ev) => {
    const sec = Number(ev.target.value) || 20;
    state.prefs.requestTimeoutSec = sec;
    try {
      await savePrefsPatch({ requestTimeoutSec: sec });
      showToast(`请求超时已设为 ${sec} 秒`);
    } catch (err) {
      showBanner(`保存超时设置失败：${err.message}`, true);
    }
  });

  document.getElementById("retriesSelect")?.addEventListener("change", async (ev) => {
    const n = Number(ev.target.value);
    const retries = Number.isFinite(n) && n >= 0 ? n : 1;
    state.prefs.requestRetries = retries;
    try {
      await savePrefsPatch({ requestRetries: retries });
      showToast(retries === 0 ? "已关闭失败自动重试" : `失败重试已设为 ${retries} 次`);
    } catch (err) {
      showBanner(`保存重试设置失败：${err.message}`, true);
    }
  });

  // 倒计时纯前端本地每 60 秒自动更新（零网络请求）
  setInterval(() => {
    document.querySelectorAll("[data-reset-at]").forEach((el) => {
      const iso = el.getAttribute("data-reset-at");
      if (!iso) return;
      const next = formatResetCountdown(iso);
      if (next) el.textContent = next;
    });
  }, 60_000);

  // 点击弹窗遮罩层关闭弹窗
  document.querySelectorAll("dialog").forEach((dlg) => {
    dlg.addEventListener("click", (ev) => {
      if (ev.target === dlg) dlg.close();
    });
  });

  // 轻量快捷键：Esc 收起菜单，/ 聚焦搜索，R 刷新额度
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      document.querySelectorAll("details.menu-popover[open]").forEach((m) => {
        m.open = false;
      });
      return;
    }
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const tag = (ev.target?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || ev.target?.isContentEditable) {
      return;
    }
    if (document.querySelector("dialog[open]")) return;

    if (ev.key === "/") {
      ev.preventDefault();
      if (els.searchInput && !els.searchInput.closest("[hidden]")) {
        els.searchInput.focus();
      }
      return;
    }
    if ((ev.key === "r" || ev.key === "R") && !state.loading && state.currentInstanceId) {
      ev.preventDefault();
      loadSnapshot(true);
    }
  });

  // 极简分页标签切换 & 下拉收纳菜单自动关闭
  const viewTabsEl = document.getElementById("viewTabs");
  if (viewTabsEl) {
    viewTabsEl.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-view]");
      if (!btn) return;
      const target = btn.dataset.view;
      viewTabsEl.querySelectorAll("button[data-view]").forEach((b) => {
        b.classList.toggle("active", b.dataset.view === target);
      });
      document.querySelectorAll(".view-pane[data-pane]").forEach((pane) => {
        pane.hidden = pane.dataset.pane !== target;
      });
    });
  }

  document.addEventListener("click", (ev) => {
    const clickedMenu = ev.target.closest("details.menu-popover");
    document.querySelectorAll("details.menu-popover[open]").forEach((menu) => {
      if (menu !== clickedMenu) {
        menu.open = false;
      } else if (ev.target.closest(".menu-item") && ev.target.id !== "deleteInstanceBtn") {
        menu.open = false;
      }
    });
  });

  (async () => {
    applyThemeFromQuery();
    try {
      await Promise.all([loadPrefs(), loadViewPrefs()]);
      const hasAny = await loadInstances();
      if (hasAny) {
        await loadSnapshot(false);
      }
    } catch (err) {
      showBanner(`初始化失败：${err.message}`, true);
    }
  })();
})();
