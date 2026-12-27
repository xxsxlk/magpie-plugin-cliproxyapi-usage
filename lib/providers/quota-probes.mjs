/**
 * 各上游渠道通过 CLIProxyAPI Management `POST /api-call` 查询实时额度的适配探针。
 * 遵循纯函数构造请求 + 纯函数解析响应，确保每个上游适配器均可独立单元测试。
 */

/**
 * 将时间戳（秒/毫秒/ISO 字符串）规范化为 ISO 字符串。
 * @param {unknown} v
 * @returns {string}
 */
export function toIsoTime(v) {
  if (v === undefined || v === null || v === "") return "";
  if (typeof v === "number" && Number.isFinite(v)) {
    const ms = v < 1e11 ? v * 1000 : v;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  }
  if (typeof v === "string") {
    const num = Number(v);
    if (Number.isFinite(num) && /^\d+(\.\d+)?$/.test(v.trim())) {
      const ms = num < 1e11 ? num * 1000 : num;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? "" : d.toISOString();
    }
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  }
  return "";
}

/**
 * 将百分比数值收敛到合理范围（保留 1 位小数）。
 * @param {unknown} v
 * @returns {number | null}
 */
export function clampPercent(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.max(0, Math.min(100, n)) * 10) / 10;
}

/**
 * 识别 auth-file 对应的标准渠道类型。
 * @param {{ provider?: string, type?: string, name?: string }} authFile
 * @returns {"codex" | "claude" | "antigravity" | "gemini-cli" | "other"}
 */
export function detectProviderFamily(authFile) {
  const p = String(authFile?.provider || authFile?.type || "").toLowerCase();
  const n = String(authFile?.name || "").toLowerCase();
  if (p.includes("codex") || p === "openai" || n.startsWith("codex-")) return "codex";
  if (p.includes("claude") || p === "anthropic" || n.startsWith("claude-")) return "claude";
  if (p.includes("antigravity") || p === "agy" || n.startsWith("antigravity-")) {
    return "antigravity";
  }
  if (p.includes("gemini") || n.startsWith("gemini-")) return "gemini-cli";
  return "other";
}

/**
 * 根据窗口时长（秒）生成人类可读的窗口名称（如 18000 -> "5h 窗口"，604800 -> "7d 窗口"）。
 * 若未提供合法秒数则回退到中性名称 fallbackLabel，绝不凭空虚构 5h/7d。
 * @param {unknown} windowSecs
 * @param {string} fallbackLabel
 */
export function formatWindowDurationLabel(windowSecs, fallbackLabel) {
  const secs = Number(windowSecs);
  if (!Number.isFinite(secs) || secs <= 0) return fallbackLabel;
  if (secs >= 86400) {
    const days = secs / 86400;
    const dText = Number.isInteger(days) ? String(days) : days.toFixed(1).replace(/\.0$/, "");
    return `${dText}d 窗口`;
  }
  if (secs >= 3600) {
    const hours = secs / 3600;
    const hText = Number.isInteger(hours) ? String(hours) : hours.toFixed(1).replace(/\.0$/, "");
    return `${hText}h 窗口`;
  }
  if (secs >= 60) {
    const mins = Math.round(secs / 60);
    return `${mins}m 窗口`;
  }
  return `${Math.round(secs)}s 窗口`;
}

/**
 * 解析 Codex `/backend-api/wham/usage` 响应。
 * 窗口名称严格依据接口实际返回的 `limit_window_seconds` 动态生成，不固定写死 5h/7d。
 * @param {Record<string, any>} data
 */
export function parseCodexQuota(data) {
  const windows = [];
  const plan = String(data?.plan_type || data?.planType || "").trim();

  const pushWindow = (fallbackLabel, win, useDurationLabel = true) => {
    if (!win || typeof win !== "object") return;
    const used = clampPercent(win.used_percent ?? win.usedPercent);
    if (used === null) return;
    const limitSecs = Number(win.limit_window_seconds ?? win.limitWindowSeconds ?? 0);
    const windowSecs = Number.isFinite(limitSecs) && limitSecs > 0 ? Math.round(limitSecs) : 0;
    const label = useDurationLabel
      ? formatWindowDurationLabel(windowSecs, fallbackLabel)
      : fallbackLabel;
    const resetAt = toIsoTime(win.reset_at ?? win.resetAt);
    const resetAfterSecs = Number(win.reset_after_seconds ?? win.resetAfterSeconds ?? 0);
    const resetsAt =
      resetAt ||
      (Number.isFinite(resetAfterSecs) && resetAfterSecs > 0
        ? new Date(Date.now() + resetAfterSecs * 1000).toISOString()
        : "");
    windows.push({
      name: label,
      used,
      remaining: Math.round((100 - used) * 10) / 10,
      resetsAt,
      resetSecs: Number.isFinite(resetAfterSecs) && resetAfterSecs > 0 ? Math.round(resetAfterSecs) : 0,
      windowSecs,
      display: `${used}%`,
    });
  };

  const rl = data?.rate_limit || data?.rateLimit;
  if (rl && typeof rl === "object") {
    pushWindow("主窗口", rl.primary_window || rl.primaryWindow, true);
    pushWindow("次窗口", rl.secondary_window || rl.secondaryWindow, true);
  }

  const cr = data?.code_review_rate_limit || data?.codeReviewRateLimit;
  if (cr && typeof cr === "object") {
    pushWindow("Code Review", cr.primary_window || cr.primaryWindow, false);
  }

  let balance = "";
  if (data?.credits && typeof data.credits === "object") {
    const b = data.credits.balance ?? data.credits.remaining;
    if (b !== undefined && b !== null && String(b).trim() !== "") {
      balance = String(b).startsWith("$") ? String(b) : `$${b}`;
    }
  }

  return { plan, balance, windows };
}

/**
 * 解析 Claude `/api/oauth/usage` 响应。
 * @param {Record<string, any>} data
 */
export function parseClaudeQuota(data) {
  const windows = [];
  const entries = [
    ["5h 窗口", data?.five_hour],
    ["7d 窗口", data?.seven_day],
    ["7d Opus", data?.seven_day_opus],
    ["7d Sonnet", data?.seven_day_sonnet],
  ];

  for (const [label, item] of entries) {
    if (!item || typeof item !== "object") continue;
    const used = clampPercent(item.utilization ?? item.used_percent ?? item.used);
    if (used === null) continue;
    windows.push({
      name: label,
      used,
      remaining: Math.round((100 - used) * 10) / 10,
      resetsAt: toIsoTime(item.resets_at ?? item.resetsAt),
      resetSecs: 0,
      display: `${used}%`,
    });
  }

  let balance = "";
  const extra = data?.extra_usage;
  if (extra && typeof extra === "object" && extra.is_enabled) {
    const usedCredits = Number(extra.used_credits ?? 0);
    const limit = Number(extra.monthly_limit ?? 0);
    if (limit > 0) {
      balance = `Extra ${usedCredits}/${limit}`;
    }
  }

  return {
    plan: String(data?.plan_type || data?.tier || "").trim(),
    balance,
    windows,
  };
}

/**
 * 解析 Antigravity `v1internal:fetchAvailableModels` 响应。
 * 将多个模型按剩余比例与重置时间合并，避免窗口过多导致卡片溢出。
 * @param {Record<string, any>} data
 */
export function parseAntigravityQuota(data) {
  const modelsObj = data?.models && typeof data.models === "object" ? data.models : {};
  /** @type {Array<{ name: string, used: number, remaining: number, resetsAt: string, resetSecs: number, display: string, model: string }>} */
  const windows = [];

  for (const [modelId, info] of Object.entries(modelsObj)) {
    const qi = info?.quotaInfo || info?.quota_info;
    if (!qi || typeof qi !== "object") continue;
    const remFrac = Number(qi.remainingFraction ?? qi.remaining_fraction);
    if (!Number.isFinite(remFrac)) continue;
    const remaining = clampPercent(remFrac <= 1 ? remFrac * 100 : remFrac);
    if (remaining === null) continue;
    const used = Math.round((100 - remaining) * 10) / 10;
    const displayName = String(info?.displayName || modelId).trim();
    windows.push({
      name: displayName,
      model: modelId,
      used,
      remaining,
      resetsAt: toIsoTime(qi.resetTime ?? qi.reset_time),
      resetSecs: 0,
      display: `${used}%`,
    });
  }

  // 按已用比例降序排列，最紧张的模型优先展示
  windows.sort((a, b) => b.used - a.used);

  return {
    plan: String(data?.tier || data?.plan || "").trim(),
    balance: "",
    windows,
  };
}

/**
 * 解析 Gemini CLI `v1internal:retrieveUserQuota` 响应。
 * @param {Record<string, any>} data
 */
export function parseGeminiCliQuota(data) {
  const buckets = Array.isArray(data?.buckets) ? data.buckets : [];
  const windows = [];

  for (const b of buckets) {
    if (!b || typeof b !== "object") continue;
    const remFrac = Number(b.remainingFraction ?? b.remaining_fraction);
    if (!Number.isFinite(remFrac)) continue;
    const remaining = clampPercent(remFrac <= 1 ? remFrac * 100 : remFrac);
    if (remaining === null) continue;
    const used = Math.round((100 - remaining) * 10) / 10;
    const modelId = String(b.modelId || b.model_id || b.tokenType || "Gemini").trim();
    windows.push({
      name: modelId,
      model: modelId,
      used,
      remaining,
      resetsAt: toIsoTime(b.resetTime ?? b.reset_time),
      resetSecs: 0,
      display: `${used}%`,
    });
  }

  windows.sort((a, b) => b.used - a.used);

  return {
    plan: String(data?.tier || "").trim(),
    balance: "",
    windows,
  };
}

/**
 * 为指定 auth-file 构造 CLIProxyAPI `api-call` 请求参数。
 * 若该渠道不支持上游实时额度探测，返回 null。
 * @param {ReturnType<import("../cliproxy-client.mjs").normalizeAuthFile>} authFile
 */
export function buildQuotaProbeRequest(authFile) {
  if (!authFile?.authIndex) return null;
  const family = detectProviderFamily(authFile);

  if (family === "codex") {
    const header = {
      Authorization: "Bearer $TOKEN$",
      Accept: "application/json",
    };
    if (authFile.chatgptAccountId) {
      header["Chatgpt-Account-Id"] = authFile.chatgptAccountId;
    }
    return {
      family,
      request: {
        authIndex: authFile.authIndex,
        method: "GET",
        url: "https://chatgpt.com/backend-api/wham/usage",
        header,
      },
      parse: parseCodexQuota,
    };
  }

  if (family === "claude") {
    return {
      family,
      request: {
        authIndex: authFile.authIndex,
        method: "GET",
        url: "https://api.anthropic.com/api/oauth/usage",
        header: {
          Authorization: "Bearer $TOKEN$",
          Accept: "application/json",
          "anthropic-beta": "oauth-2025-04-20",
        },
      },
      parse: parseClaudeQuota,
    };
  }

  if (family === "antigravity") {
    return {
      family,
      request: {
        authIndex: authFile.authIndex,
        method: "POST",
        url: "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
        header: {
          Authorization: "Bearer $TOKEN$",
          "Content-Type": "application/json",
        },
        data: "{}",
      },
      parse: parseAntigravityQuota,
    };
  }

  if (family === "gemini-cli") {
    return {
      family,
      request: {
        authIndex: authFile.authIndex,
        method: "POST",
        url: "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota",
        header: {
          Authorization: "Bearer $TOKEN$",
          "Content-Type": "application/json",
        },
        data: "{}",
      },
      parse: parseGeminiCliQuota,
    };
  }

  return null;
}

/**
 * 执行单账号上游实时额度探测，永不抛出未捕获异常（失败时在结果中记录 probeError）。
 * @param {import("../cliproxy-client.mjs").CLIProxyClient} client
 * @param {ReturnType<import("../cliproxy-client.mjs").normalizeAuthFile>} authFile
 * @param {AbortSignal} [signal]
 */
export async function probeAccountQuota(client, authFile, signal) {
  const family = detectProviderFamily(authFile);
  const spec = buildQuotaProbeRequest(authFile);

  if (!spec) {
    return {
      family,
      probed: false,
      supported: false,
      plan: authFile.planType || "",
      balance: "",
      windows: [],
      probeError: "",
    };
  }

  try {
    const res = await client.apiCall(spec.request, signal);
    if (res.statusCode < 200 || res.statusCode >= 300) {
      return {
        family,
        probed: true,
        supported: true,
        plan: authFile.planType || "",
        balance: "",
        windows: [],
        probeError: `上游返回 HTTP ${res.statusCode}`,
      };
    }
    if (!res.json || typeof res.json !== "object") {
      return {
        family,
        probed: true,
        supported: true,
        plan: authFile.planType || "",
        balance: "",
        windows: [],
        probeError: "上游响应非合法 JSON",
      };
    }

    const parsed = spec.parse(res.json);
    return {
      family,
      probed: true,
      supported: true,
      plan: parsed.plan || authFile.planType || "",
      balance: parsed.balance || "",
      windows: parsed.windows || [],
      probeError: "",
    };
  } catch (err) {
    return {
      family,
      probed: true,
      supported: true,
      plan: authFile.planType || "",
      balance: "",
      windows: [],
      probeError: err?.message || String(err),
    };
  }
}
