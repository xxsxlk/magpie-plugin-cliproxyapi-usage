/**
 * CLIProxyAPI Management API 客户端。
 * 支持 /v8/management 与 /v0/management 自动探测兼容、
 * auth-files 查询、api-call 凭证代理调用、usage/usage-queue 统计与账号启停管理。
 */

import { normalizeApiVersion, normalizeBaseUrl } from "./config.mjs";

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RETRIES = 1;
const DEFAULT_RETRY_DELAY_MS = 300;
const RETRYABLE_HTTP_STATUS = new Set([408, 502, 503, 504]);

function sleepWithSignal(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("请求已取消"));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("请求已取消"));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class CLIProxyError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, code?: string, endpoint?: string, cause?: unknown }} [meta]
   */
  constructor(message, meta = {}) {
    super(message);
    this.name = "CLIProxyError";
    this.status = meta.status ?? 0;
    this.code = meta.code ?? "CLIPROXY_ERROR";
    this.endpoint = meta.endpoint ?? "";
    if (meta.cause !== undefined) {
      this.cause = meta.cause;
    }
  }
}

/**
 * 将外部 AbortSignal 与超时控制器合并，避免单次请求挂死。
 * @param {AbortSignal | undefined} externalSignal
 * @param {number} timeoutMs
 */
function withTimeoutSignal(externalSignal, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`请求超时 (${timeoutMs}ms)`));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error("请求已取消"));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}

/**
 * 规范化 auth-files 返回的单条凭证记录。
 * 兼容不同版本 CLIProxyAPI 的蛇形/驼峰命名差异。
 * @param {Record<string, any>} item
 * @param {number} idx
 */
export function normalizeAuthFile(item, idx = 0) {
  const raw = item && typeof item === "object" ? item : {};
  const idToken = raw.id_token && typeof raw.id_token === "object" ? raw.id_token : {};
  const metadata = raw.metadata && typeof raw.metadata === "object" ? raw.metadata : {};

  const provider = String(raw.provider || raw.type || metadata.provider || "unknown")
    .trim()
    .toLowerCase();
  const name = String(raw.name || raw.id || raw.filename || `account-${idx}`).trim();
  const authIndex =
    raw.auth_index ??
    raw.authIndex ??
    raw.AuthIndex ??
    (raw.id !== undefined ? String(raw.id) : undefined);
  const email = String(
    raw.email || idToken.email || metadata.email || raw.account || ""
  ).trim();
  const label = String(raw.label || email || name).trim();
  const disabled = Boolean(raw.disabled);
  const unavailable = Boolean(raw.unavailable);
  const status = String(
    raw.status || (disabled ? "disabled" : unavailable ? "unavailable" : "active")
  )
    .trim()
    .toLowerCase();
  const statusMessage = String(raw.status_message || raw.statusMessage || raw.error || "").trim();
  const chatgptAccountId = String(
    raw.chatgpt_account_id ||
      raw.chatgptAccountId ||
      idToken.chatgpt_account_id ||
      metadata.chatgpt_account_id ||
      ""
  ).trim();
  const planType = String(
    raw.plan_type || idToken.plan_type || metadata.plan_type || ""
  ).trim();

  return {
    id: String(raw.id || name),
    name,
    authIndex: authIndex !== undefined && authIndex !== null ? String(authIndex) : "",
    provider,
    type: String(raw.type || provider).trim().toLowerCase(),
    email,
    label,
    status,
    disabled,
    unavailable,
    statusMessage,
    chatgptAccountId,
    planType,
    priority: Number.isFinite(Number(raw.priority)) ? Number(raw.priority) : 0,
    updatedAt: String(raw.modtime || raw.updated_at || raw.updatedAt || ""),
    raw,
  };
}

/**
 * 汇总 usage-queue 数组为标准本地用量结构。
 * @param {Array<Record<string, any>>} records
 */
export function aggregateUsageQueue(records) {
  const list = Array.isArray(records) ? records : [];
  let totalRequests = 0;
  let successCount = 0;
  let failureCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedTokens = 0;
  let reasoningTokens = 0;
  let totalTokens = 0;
  /** @type {Record<string, { requests: number, failures: number, totalTokens: number }>} */
  const byModel = {};

  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    totalRequests += 1;
    const failed = Boolean(r.failed);
    if (failed) failureCount += 1;
    else successCount += 1;

    const tk = r.tokens && typeof r.tokens === "object" ? r.tokens : {};
    const inT = Number(tk.input_tokens) || 0;
    const outT = Number(tk.output_tokens) || 0;
    const cacheT = Number(tk.cached_tokens) || 0;
    const reasonT = Number(tk.reasoning_tokens) || 0;
    const totT = Number(tk.total_tokens) || inT + outT + reasonT;

    inputTokens += inT;
    outputTokens += outT;
    cachedTokens += cacheT;
    reasoningTokens += reasonT;
    totalTokens += totT;

    const modelName = String(r.model || r.alias || "unknown");
    if (!byModel[modelName]) {
      byModel[modelName] = { requests: 0, failures: 0, totalTokens: 0 };
    }
    byModel[modelName].requests += 1;
    if (failed) byModel[modelName].failures += 1;
    byModel[modelName].totalTokens += totT;
  }

  return {
    source: "usage-queue",
    totalRequests,
    successCount,
    failureCount,
    inputTokens,
    outputTokens,
    cachedTokens,
    reasoningTokens,
    totalTokens,
    byModel,
  };
}

/**
 * 解析经典 /management/usage 汇总响应。
 * @param {Record<string, any>} data
 */
export function normalizeUsageSummary(data) {
  const root = data?.usage && typeof data.usage === "object" ? data.usage : data || {};
  const totalRequests = Number(root.total_requests ?? root.totalRequests ?? 0) || 0;
  const successCount = Number(root.success_count ?? root.successCount ?? 0) || 0;
  const failureCount = Number(root.failure_count ?? root.failureCount ?? 0) || 0;
  const totalTokens = Number(root.total_tokens ?? root.totalTokens ?? 0) || 0;

  let inputTokens = Number(root.input_tokens ?? root.inputTokens ?? 0) || 0;
  let outputTokens = Number(root.output_tokens ?? root.outputTokens ?? 0) || 0;
  let cachedTokens = Number(root.cached_tokens ?? root.cachedTokens ?? 0) || 0;
  let reasoningTokens = Number(root.reasoning_tokens ?? root.reasoningTokens ?? 0) || 0;

  /** @type {Record<string, { requests: number, failures: number, totalTokens: number }>} */
  const byModel = {};
  const apis = root.apis && typeof root.apis === "object" ? root.apis : {};
  for (const apiObj of Object.values(apis)) {
    const models = apiObj?.models && typeof apiObj.models === "object" ? apiObj.models : {};
    for (const [modelName, stats] of Object.entries(models)) {
      if (!stats || typeof stats !== "object") continue;
      if (!byModel[modelName]) {
        byModel[modelName] = { requests: 0, failures: 0, totalTokens: 0 };
      }
      byModel[modelName].requests += Number(stats.total_requests ?? stats.requests ?? 0) || 0;
      byModel[modelName].totalTokens += Number(stats.total_tokens ?? stats.tokens ?? 0) || 0;

      if (Array.isArray(stats.details)) {
        for (const d of stats.details) {
          if (d?.failed) byModel[modelName].failures += 1;
          const tk = d?.tokens || {};
          if (!root.input_tokens) inputTokens += Number(tk.input_tokens) || 0;
          if (!root.output_tokens) outputTokens += Number(tk.output_tokens) || 0;
          if (!root.cached_tokens) cachedTokens += Number(tk.cached_tokens) || 0;
          if (!root.reasoning_tokens) reasoningTokens += Number(tk.reasoning_tokens) || 0;
        }
      }
    }
  }

  return {
    source: "usage",
    totalRequests,
    successCount,
    failureCount,
    inputTokens,
    outputTokens,
    cachedTokens,
    reasoningTokens,
    totalTokens,
    byModel,
  };
}

/**
 * 规范化 /auth-files/models 接口返回的模型列表。
 * 支持 { models: [...] }、{ data: [...] } 或直接数组，按 id 去重并跳过空项。
 * @param {any} payload
 * @returns {Array<{ id: string, displayName: string, ownedBy: string, type: string }>}
 */
export function normalizeAuthFileModels(payload) {
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.models)
      ? payload.models
      : Array.isArray(payload?.data)
        ? payload.data
        : [];

  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {Array<{ id: string, displayName: string, ownedBy: string, type: string }>} */
  const out = [];

  for (const item of rawList) {
    if (typeof item === "string") {
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, displayName: id, ownedBy: "", type: "" });
      continue;
    }

    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }

    const id = String(item.id ?? item.name ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const displayName =
      String(item.display_name ?? item.displayName ?? item.name ?? id).trim() || id;
    const ownedBy = String(item.owned_by ?? item.ownedBy ?? "").trim();
    const type = String(item.type ?? "").trim();

    out.push({ id, displayName, ownedBy, type });
  }

  return out;
}

export class CLIProxyClient {
  /**
   * @param {{
   *   baseUrl: string,
   *   managementKey: string,
   *   apiVersion?: "auto" | "v8" | "v0",
   *   timeoutMs?: number,
   *   fetchImpl?: typeof fetch
   * }} options
   */
  constructor(options) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.managementKey = String(options.managementKey || "").trim();
    if (!this.managementKey) {
      throw new CLIProxyError("Management Key 不能为空", { code: "MISSING_KEY" });
    }
    this.configuredVersion = normalizeApiVersion(options.apiVersion);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const rawRetries = Number(options.maxRetries);
    this.maxRetries =
      Number.isFinite(rawRetries) && rawRetries >= 0 && rawRetries <= 5
        ? Math.round(rawRetries)
        : DEFAULT_MAX_RETRIES;
    this.retryDelayMs =
      Number.isFinite(Number(options.retryDelayMs)) && Number(options.retryDelayMs) >= 0
        ? Number(options.retryDelayMs)
        : DEFAULT_RETRY_DELAY_MS;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    /** @type {"v8" | "v0" | null} */
    this.resolvedVersion =
      this.configuredVersion === "auto" ? null : this.configuredVersion;
    this.apiCallPath = null;
  }

  /** @returns {string} */
  get versionLabel() {
    return this.resolvedVersion || this.configuredVersion;
  }

  /**
   * 构造 Management API 鉴权请求头。
   * @param {Record<string, string>} [extra]
   */
  buildHeaders(extra = {}) {
    return {
      Authorization: `Bearer ${this.managementKey}`,
      Accept: "application/json",
      ...extra,
    };
  }

  /**
   * 发起底层 HTTP 请求并解析 JSON。
   * 对幂等读请求（GET 或显式 retryable: true）在瞬态网络/超时错误或 502/503/504 时按配置退避重试。
   * @param {string} path
   * @param {{ method?: string, body?: unknown, signal?: AbortSignal, timeoutMs?: number, retryable?: boolean }} [opts]
   */
  async rawRequest(path, opts = {}) {
    const url = `${this.baseUrl}${path}`;
    const method = (opts.method || "GET").toUpperCase();
    const headers = this.buildHeaders(
      opts.body !== undefined ? { "Content-Type": "application/json" } : {}
    );
    const canRetry = opts.retryable !== undefined ? Boolean(opts.retryable) : method === "GET";
    const maxAttempts = canRetry ? 1 + this.maxRetries : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const { signal, cleanup } = withTimeoutSignal(
        opts.signal,
        opts.timeoutMs ?? this.timeoutMs
      );
      try {
        const res = await this.fetchImpl(url, {
          method,
          headers,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
          signal,
        });

        const text = await res.text();
        let json = null;
        if (text) {
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
        }
        const result = { status: res.status, ok: res.ok, text, json, url };
        if (
          canRetry &&
          attempt < maxAttempts &&
          RETRYABLE_HTTP_STATUS.has(res.status) &&
          !opts.signal?.aborted
        ) {
          const delay = Math.min(2000, this.retryDelayMs * 2 ** (attempt - 1));
          await sleepWithSignal(delay, opts.signal);
          continue;
        }
        return result;
      } catch (err) {
        if (canRetry && attempt < maxAttempts && !opts.signal?.aborted) {
          const delay = Math.min(2000, this.retryDelayMs * 2 ** (attempt - 1));
          try {
            await sleepWithSignal(delay, opts.signal);
            continue;
          } catch {
            // 外部取消时立即退出重试
          }
        }
        throw new CLIProxyError(`无法连接 CLIProxyAPI (${url}): ${err?.message || err}`, {
          code: "NETWORK_ERROR",
          endpoint: path,
          cause: err,
        });
      } finally {
        cleanup();
      }
    }
  }

  /**
   * 自动探测可用的 Management API 版本前缀（/v8/management 或 /v0/management）。
   * 遇到 401/403 立即判定鉴权失败，不再错误回退。
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ version: "v8" | "v0", prefix: string, authFilesPayload?: any }>}
   */
  async detectApiPrefix(signal) {
    if (this.resolvedVersion) {
      return {
        version: this.resolvedVersion,
        prefix: `/${this.resolvedVersion}/management`,
      };
    }

    /** @type {Array<"v8" | "v0">} */
    const candidates = ["v8", "v0"];
    let lastError = null;

    for (const ver of candidates) {
      const prefix = `/${ver}/management`;
      const res = await this.rawRequest(`${prefix}/auth-files`, { signal });

      if (res.ok) {
        this.resolvedVersion = ver;
        return { version: ver, prefix, authFilesPayload: res.json };
      }
      if (res.status === 401 || res.status === 403) {
        throw new CLIProxyError("Management Key 鉴权失败，请检查密钥配置", {
          status: res.status,
          code: "AUTH_FAILED",
          endpoint: `${prefix}/auth-files`,
        });
      }
      if (res.status === 404 || res.status === 405) {
        lastError = new CLIProxyError(`端点 ${prefix}/auth-files 不存在 (${res.status})`, {
          status: res.status,
          code: "NOT_FOUND",
          endpoint: `${prefix}/auth-files`,
        });
        continue;
      }
      throw new CLIProxyError(
        `CLIProxyAPI 返回异常状态 ${res.status}: ${res.json?.error || res.text.slice(0, 200)}`,
        {
          status: res.status,
          code: "HTTP_ERROR",
          endpoint: `${prefix}/auth-files`,
        }
      );
    }

    throw (
      lastError ||
      new CLIProxyError("未能探测到有效的 CLIProxyAPI Management API（已尝试 /v8 与 /v0）", {
        code: "VERSION_DETECT_FAILED",
      })
    );
  }

  /**
   * 获取所有托管的 auth-files 账号列表。
   * @param {AbortSignal} [signal]
   */
  async listAuthFiles(signal) {
    const detected = await this.detectApiPrefix(signal);
    let payload = detected.authFilesPayload;
    if (payload === undefined) {
      const res = await this.rawRequest(`${detected.prefix}/auth-files`, { signal });
      if (!res.ok) {
        throw new CLIProxyError(
          `获取 auth-files 失败 (${res.status}): ${res.json?.error || res.text.slice(0, 200)}`,
          {
            status: res.status,
            code: res.status === 401 || res.status === 403 ? "AUTH_FAILED" : "HTTP_ERROR",
            endpoint: `${detected.prefix}/auth-files`,
          }
        );
      }
      payload = res.json;
    }

    const rawList = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.files)
        ? payload.files
        : Array.isArray(payload?.auth_files)
          ? payload.auth_files
          : [];

    return rawList.map((item, idx) => normalizeAuthFile(item, idx));
  }

  /**
   * 通过 Management API 的 /api-call（或 /requests/api-call）代为发起上游 HTTP 请求。
   * Header 中的 $TOKEN$ 会由 CLIProxyAPI 自动替换为对应 auth_index 的真实凭据。
   * @param {{
   *   authIndex: string,
   *   method: string,
   *   url: string,
   *   header?: Record<string, string>,
   *   data?: string
   * }} req
   * @param {AbortSignal} [signal]
   */
  async apiCall(req, signal) {
    const { prefix } = await this.detectApiPrefix(signal);
    const payload = {
      auth_index: req.authIndex,
      method: req.method,
      url: req.url,
      header: req.header ?? {},
      ...(req.data !== undefined ? { data: req.data } : {}),
    };

    const candidatePaths = this.apiCallPath
      ? [this.apiCallPath]
      : [`${prefix}/api-call`, `${prefix}/requests/api-call`];

    let lastRes = null;
    for (const path of candidatePaths) {
      const maxUpstreamAttempts = 1 + this.maxRetries;
      let res = null;
      let parsed = null;
      for (let attempt = 1; attempt <= maxUpstreamAttempts; attempt++) {
        res = await this.rawRequest(path, {
          method: "POST",
          body: payload,
          signal,
          retryable: true,
        });
        if (!res.ok) break;
        this.apiCallPath = path;
        const bodyText =
          typeof res.json?.body === "string"
            ? res.json.body
            : res.json?.body !== undefined
              ? JSON.stringify(res.json.body)
              : "";
        let parsedBody = null;
        if (bodyText) {
          try {
            parsedBody = JSON.parse(bodyText);
          } catch {
            parsedBody = null;
          }
        }
        parsed = {
          statusCode: Number(res.json?.status_code ?? res.json?.statusCode ?? 0),
          header: res.json?.header ?? {},
          body: bodyText,
          json: parsedBody,
        };
        if (
          attempt < maxUpstreamAttempts &&
          RETRYABLE_HTTP_STATUS.has(parsed.statusCode) &&
          !signal?.aborted
        ) {
          const delay = Math.min(2000, this.retryDelayMs * 2 ** (attempt - 1));
          try {
            await sleepWithSignal(delay, signal);
            continue;
          } catch {
            break;
          }
        }
        return parsed;
      }
      if (parsed) {
        return parsed;
      }
      if (res && (res.status === 404 || res.status === 405)) {
        lastRes = res;
        continue;
      }
      throw new CLIProxyError(
        `api-call 失败 (${res?.status ?? 0}): ${res?.json?.error || (res?.text || "").slice(0, 200)}`,
        {
          status: res.status,
          code: "API_CALL_FAILED",
          endpoint: path,
        }
      );
    }

    throw new CLIProxyError(
      `未找到可用的 api-call 端点 (${lastRes?.status ?? 404})`,
      {
        status: lastRes?.status ?? 404,
        code: "NOT_FOUND",
        endpoint: `${prefix}/api-call`,
      }
    );
  }

  /**
   * 获取 CLIProxyAPI 本地请求与 Token 用量统计（只读 /usage 汇总端点）。
   * 注意：/usage-queue 为破坏性 FIFO 弹出队列（读取即清空），
   * 默认不回退到 /usage-queue，避免刷新额度时误抽空用户待查看的流水队列；
   * 如确需回退可显式传入 { allowDrainQueue: true }。
   * @param {AbortSignal} [signal]
   * @param {{ allowDrainQueue?: boolean }} [opts]
   */
  async getUsageStats(signal, opts = {}) {
    const { prefix } = await this.detectApiPrefix(signal);

    const summaryRes = await this.rawRequest(`${prefix}/usage`, { signal });
    if (summaryRes.ok && summaryRes.json) {
      return normalizeUsageSummary(summaryRes.json);
    }

    if (opts.allowDrainQueue) {
      const queueRes = await this.rawRequest(`${prefix}/usage-queue?count=500`, { signal });
      if (queueRes.ok && queueRes.json) {
        const records = Array.isArray(queueRes.json)
          ? queueRes.json
          : Array.isArray(queueRes.json?.records)
            ? queueRes.json.records
            : [];
        return aggregateUsageQueue(records);
      }
    }

    return null;
  }

  /**
   * 获取最近代理请求流水（基于 /management/usage-queue 或 /management/observability/usage/queue），
   * 并按账号维度统计请求数、失败数与 Token 消耗。
   * @param {number} [count]
   * @param {AbortSignal} [signal]
   */
  async getRecentRequests(count = 50, signal) {
    const { prefix } = await this.detectApiPrefix(signal);
    const limit = Math.max(1, Math.min(200, Math.round(Number(count) || 50)));
    let res = await this.rawRequest(`${prefix}/usage-queue?count=${limit}`, { signal });
    if (!res.ok && (res.status === 404 || res.status === 405)) {
      res = await this.rawRequest(`${prefix}/observability/usage/queue?count=${limit}`, {
        signal,
      });
    }
    if (!res.ok || !res.json) {
      return { available: false, items: [], byAccount: {} };
    }

    const rawList = Array.isArray(res.json)
      ? res.json
      : Array.isArray(res.json?.records)
        ? res.json.records
        : [];

    /** @type {Record<string, { requests: number, failures: number, totalTokens: number }>} */
    const byAccount = {};
    const items = rawList.slice(0, limit).map((r) => {
      const tk = r?.tokens && typeof r.tokens === "object" ? r.tokens : {};
      const inputTokens = Number(tk.input_tokens) || 0;
      const outputTokens = Number(tk.output_tokens) || 0;
      const cachedTokens = Number(tk.cached_tokens) || 0;
      const reasoningTokens = Number(tk.reasoning_tokens) || 0;
      const totalTokens = Number(tk.total_tokens) || inputTokens + outputTokens + reasoningTokens;
      const failed = Boolean(r?.failed);
      const authIndex = r?.auth_index !== undefined && r?.auth_index !== null ? String(r.auth_index) : "";
      const source = String(r?.source || "").trim();
      const accountKey = authIndex || source || "unknown";

      if (!byAccount[accountKey]) {
        byAccount[accountKey] = { requests: 0, failures: 0, totalTokens: 0 };
      }
      byAccount[accountKey].requests += 1;
      if (failed) byAccount[accountKey].failures += 1;
      byAccount[accountKey].totalTokens += totalTokens;

      return {
        requestId: String(r?.request_id || r?.requestId || ""),
        timestamp: String(r?.timestamp || ""),
        model: String(r?.model || r?.alias || "unknown"),
        provider: String(r?.provider || ""),
        source,
        authIndex,
        latencyMs: Number(r?.latency_ms) || 0,
        inputTokens,
        outputTokens,
        cachedTokens,
        totalTokens,
        failed,
        endpoint: String(r?.endpoint || ""),
      };
    });

    return { available: true, items, byAccount };
  }

  /**
   * 启用或禁用指定 auth-file 账号。
   * @param {{ name: string, disabled: boolean }} params
   * @param {AbortSignal} [signal]
   */
  async setAuthFileStatus({ name, disabled }, signal) {
    const { prefix } = await this.detectApiPrefix(signal);
    const res = await this.rawRequest(`${prefix}/auth-files/status`, {
      method: "PATCH",
      body: { name, disabled: Boolean(disabled) },
      signal,
    });
    if (!res.ok) {
      throw new CLIProxyError(
        `更新账号状态失败 (${res.status}): ${res.json?.error || res.text.slice(0, 200)}`,
        {
          status: res.status,
          code: "STATUS_UPDATE_FAILED",
          endpoint: `${prefix}/auth-files/status`,
        }
      );
    }
    return {
      ok: true,
      name,
      disabled: Boolean(disabled),
      response: res.json,
    };
  }

  /**
   * 上传或导入新的 OAuth JSON 凭证文件。
   * 对接 POST /management/auth-files?name=<filename.json>
   * @param {{ name: string, content: string | Record<string, any> }} params
   * @param {AbortSignal} [signal]
   */
  async uploadAuthFile({ name, content }, signal) {
    const safeName = sanitizeAuthFileName(name);
    let payload;
    if (typeof content === "string") {
      try {
        payload = JSON.parse(content);
      } catch {
        throw new CLIProxyError("凭证内容不是合法 JSON", {
          status: 400,
          code: "INVALID_AUTH_FILE_JSON",
        });
      }
    } else if (content && typeof content === "object" && !Array.isArray(content)) {
      payload = content;
    } else {
      throw new CLIProxyError("凭证内容必须是 JSON 对象", {
        status: 400,
        code: "INVALID_AUTH_FILE_JSON",
      });
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new CLIProxyError("凭证内容必须是 JSON 对象", {
        status: 400,
        code: "INVALID_AUTH_FILE_JSON",
      });
    }

    const { prefix } = await this.detectApiPrefix(signal);
    const endpoint = `${prefix}/auth-files?name=${encodeURIComponent(safeName)}`;
    const res = await this.rawRequest(endpoint, {
      method: "POST",
      body: payload,
      signal,
    });
    if (!res.ok) {
      throw new CLIProxyError(
        `导入凭证失败 (${res.status}): ${res.json?.error || res.text.slice(0, 200)}`,
        {
          status: res.status,
          code: "AUTH_FILE_UPLOAD_FAILED",
          endpoint,
        }
      );
    }
    return {
      ok: true,
      name: safeName,
      response: res.json,
    };
  }

  /**
   * 删除指定凭证文件。
   * 对接 DELETE /management/auth-files?name=<filename.json>
   * @param {string} name
   * @param {AbortSignal} [signal]
   */
  async deleteAuthFile(name, signal) {
    const safeName = sanitizeAuthFileName(name, { appendJsonExt: false });
    const { prefix } = await this.detectApiPrefix(signal);
    const endpoint = `${prefix}/auth-files?name=${encodeURIComponent(safeName)}`;
    const res = await this.rawRequest(endpoint, {
      method: "DELETE",
      signal,
    });
    if (!res.ok) {
      throw new CLIProxyError(
        `删除凭证失败 (${res.status}): ${res.json?.error || res.text.slice(0, 200)}`,
        {
          status: res.status,
          code: "AUTH_FILE_DELETE_FAILED",
          endpoint,
        }
      );
    }
    return {
      ok: true,
      name: safeName,
      response: res.json,
    };
  }

  /**
   * 获取 CLIProxyAPI 运行态配置（只读）。
   * 对接 GET /management/config
   * @param {AbortSignal} [signal]
   */
  async getConfig(signal) {
    const { prefix } = await this.detectApiPrefix(signal);
    const endpoint = `${prefix}/config`;
    const res = await this.rawRequest(endpoint, { signal });
    if (res.status === 404 || res.status === 405) {
      return { available: false, config: null };
    }
    if (!res.ok) {
      throw new CLIProxyError(
        `获取运行配置失败 (${res.status}): ${res.json?.error || res.text.slice(0, 200)}`,
        {
          status: res.status,
          code: res.status === 401 || res.status === 403 ? "AUTH_FAILED" : "CONFIG_FETCH_FAILED",
          endpoint,
        }
      );
    }
    return {
      available: true,
      config: res.json && typeof res.json === "object" ? res.json : null,
    };
  }

  /**
   * 查询指定凭证文件支持的可用模型列表。
   * 对接 GET /management/auth-files/models?name=<filename>
   * @param {string} name
   * @param {AbortSignal} [signal]
   */
  async getAuthFileModels(name, signal) {
    const safeName = sanitizeAuthFileName(name, { appendJsonExt: false });
    const { prefix } = await this.detectApiPrefix(signal);
    const endpoint = `${prefix}/auth-files/models?name=${encodeURIComponent(safeName)}`;
    const res = await this.rawRequest(endpoint, { signal });

    if (res.status === 404 || res.status === 405) {
      return { available: false, models: [] };
    }
    if (res.status === 401 || res.status === 403) {
      throw new CLIProxyError("Management Key 鉴权失败，请检查密钥配置", {
        status: res.status,
        code: "AUTH_FAILED",
        endpoint,
      });
    }
    if (!res.ok) {
      throw new CLIProxyError(
        `获取凭证可用模型失败 (${res.status}): ${res.json?.error || res.text.slice(0, 200)}`,
        {
          status: res.status,
          code: "MODELS_FETCH_FAILED",
          endpoint,
        }
      );
    }

    return {
      available: true,
      models: normalizeAuthFileModels(res.json),
    };
  }

  /**
   * 获取 CLIProxyAPI 运行日志（支持增量游标 after）。
   * 对接 GET /management/logs[?after=<unix_ts>]
   * @param {{ after?: number }} [opts]
   * @param {AbortSignal} [signal]
   */
  async getLogs(opts = {}, signal) {
    const safeOpts = opts && typeof opts === "object" ? opts : {};
    const { prefix } = await this.detectApiPrefix(signal);
    const afterNum = Number(safeOpts.after);
    const query =
      Number.isFinite(afterNum) && afterNum > 0 ? `?after=${Math.floor(afterNum)}` : "";
    const endpoint = `${prefix}/logs${query}`;
    const res = await this.rawRequest(endpoint, { signal });

    if (res.status === 401 || res.status === 403) {
      throw new CLIProxyError("Management Key 鉴权失败，请检查密钥配置", {
        status: res.status,
        code: "AUTH_FAILED",
        endpoint,
      });
    }
    if (res.status === 400 || res.status === 404 || res.status === 405) {
      return {
        available: false,
        reason: res.json?.error || "CLIProxyAPI 未开启 logging-to-file 或不支持日志接口",
        lines: [],
        lineCount: 0,
        latestTimestamp: 0,
      };
    }
    if (!res.ok) {
      throw new CLIProxyError(
        `获取运行日志失败 (${res.status}): ${res.json?.error || res.text.slice(0, 200)}`,
        {
          status: res.status,
          code: "LOGS_FETCH_FAILED",
          endpoint,
        }
      );
    }

    return {
      available: true,
      reason: "",
      lines: Array.isArray(res.json?.lines) ? res.json.lines : [],
      lineCount: Number(res.json?.["line-count"] ?? res.json?.lineCount ?? 0) || 0,
      latestTimestamp:
        Number(res.json?.["latest-timestamp"] ?? res.json?.latestTimestamp ?? 0) || 0,
    };
  }

  /**
   * 连通性与版本探测测试。
   * @param {AbortSignal} [signal]
   */
  async testConnection(signal) {
    const files = await this.listAuthFiles(signal);
    return {
      ok: true,
      baseUrl: this.baseUrl,
      apiVersion: this.resolvedVersion || this.configuredVersion,
      accountCount: files.length,
    };
  }
}

/**
 * 校验并规范化凭证文件名，拒绝路径穿越字符。
 * @param {string} rawName
 * @param {{ appendJsonExt?: boolean }} [opts]
 */
export function sanitizeAuthFileName(rawName, opts = {}) {
  const name = String(rawName ?? "").trim();
  if (!name) {
    throw new CLIProxyError("凭证文件名不能为空", {
      status: 400,
      code: "INVALID_AUTH_FILE_NAME",
    });
  }
  if (
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("..") ||
    /[\x00-\x1f\x7f]/.test(name)
  ) {
    throw new CLIProxyError("凭证文件名包含非法路径字符", {
      status: 400,
      code: "INVALID_AUTH_FILE_NAME",
    });
  }
  if (opts.appendJsonExt !== false && !name.toLowerCase().endsWith(".json")) {
    return `${name}.json`;
  }
  return name;
}
