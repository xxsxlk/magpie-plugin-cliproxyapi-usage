/**
 * 独立明细页的轻量本地 HTTP 服务（仅监听 127.0.0.1）。
 * 托管 ui/ 静态资源并提供实例管理、快照采集与账号启停 JSON API。
 *
 * 安全与沙箱兼容（针对 Magpie `<iframe sandbox="allow-scripts">`）：
 * - iframe 处于 opaque origin（浏览器发送 `Origin: null`），因此 /api/* 返回 CORS 头并处理 OPTIONS 预检；
 * - 为防止任意第三方网页利用 `Origin: null` 访问本地 API，进程启动时生成随机会话口令，
 *   通过不含 CORS 头的 index.html 注入给页面，/api/*（除 /api/health 外）均校验该口令。
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CLIProxyClient } from "./cliproxy-client.mjs";
import {
  DEFAULT_SERVICE_PORT,
  normalizeBaseUrl,
  redactInstance,
  resolveServicePort,
} from "./config.mjs";
import {
  buildAccountTrafficRanking,
  buildHistoryCsv,
  buildRequestsCsv,
  buildSnapshotCsv,
} from "./export-utils.mjs";
import { InstanceStore } from "./instance-store.mjs";
import { filterLogEntries, parseLogLine } from "./log-utils.mjs";
import { buildPoolSummary } from "./pool-analytics.mjs";
import { PrefsStore } from "./prefs-store.mjs";
import { RequestsStore } from "./requests-store.mjs";
import { mapWithConcurrency, QuotaAggregator } from "./quota-aggregator.mjs";
import { QuotaHistoryStore } from "./quota-history.mjs";
import { sanitizeRuntimeConfig } from "./runtime-config.mjs";
import { ViewPrefsStore } from "./view-prefs-store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.resolve(__dirname, "..", "ui");
export const TOKEN_HEADER = "x-cliproxy-token";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

/**
 * 读取 JSON 请求体（限制最大 1 MB）。
 * @param {http.IncomingMessage} req
 */
async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1024 * 1024) {
      throw new Error("请求体过大");
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("请求体不是合法 JSON");
  }
}

/**
 * 常量时间比较口令。
 */
function safeTokenEquals(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return timingSafeEqual(ba, bb);
}

/**
 * 创建并启动本地 HTTP 服务。
 * @param {{
 *   port?: number,
 *   host?: string,
 *   store?: InstanceStore,
 *   prefsStore?: PrefsStore,
 *   viewPrefsStore?: ViewPrefsStore,
 *   aggregator?: QuotaAggregator,
 *   fetchImpl?: typeof fetch,
 *   requireToken?: boolean
 * }} [opts]
 */
export async function startServer(opts = {}) {
  const host = opts.host || "127.0.0.1";
  const port = resolveServicePort(opts.port ?? DEFAULT_SERVICE_PORT);
  const store = opts.store ?? new InstanceStore();
  const prefsStore = opts.prefsStore ?? new PrefsStore({ configDir: store.configDir });
  const viewPrefsStore =
    opts.viewPrefsStore ?? new ViewPrefsStore({ configDir: store.configDir });
  const requestsStore =
    opts.requestsStore ?? new RequestsStore({ configDir: store.configDir });
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const getRequestTimeoutMs = () => {
    const sec = Number(prefsStore.get()?.requestTimeoutSec);
    return Number.isFinite(sec) && sec >= 5 && sec <= 120 ? sec * 1000 : 20_000;
  };
  const getRequestRetries = () => {
    const n = Number(prefsStore.get()?.requestRetries);
    return Number.isFinite(n) && n >= 0 && n <= 5 ? Math.round(n) : 1;
  };
  const createClient = (target) =>
    new CLIProxyClient({
      baseUrl: target.baseUrl,
      managementKey: target.managementKey,
      apiVersion: target.apiVersion,
      timeoutMs: getRequestTimeoutMs(),
      maxRetries: getRequestRetries(),
      fetchImpl,
    });
  const aggregator =
    opts.aggregator ??
    new QuotaAggregator({
      fetchImpl,
      getTimeoutMs: getRequestTimeoutMs,
      getMaxRetries: getRequestRetries,
      historyStore: new QuotaHistoryStore({ configDir: store.configDir }),
    });
  const token = randomBytes(24).toString("hex");
  const requireToken = opts.requireToken !== false;

  /** @type {Set<string>} */
  const allowedOrigins = new Set();

  function isOriginAllowed(req) {
    const origin = req.headers.origin;
    return origin === undefined || origin === "null" || allowedOrigins.has(origin);
  }

  function buildCorsHeaders(req) {
    const origin = req.headers.origin;
    const allow = origin === "null" ? "null" : origin && allowedOrigins.has(origin) ? origin : "null";
    return {
      "Access-Control-Allow-Origin": allow,
      "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": `Content-Type, ${TOKEN_HEADER}`,
      "Access-Control-Expose-Headers": "Content-Disposition",
      Vary: "Origin",
    };
  }

  function sendJson(req, res, status, data, withCors = true) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(body),
      ...(withCors ? buildCorsHeaders(req) : {}),
    });
    res.end(body);
  }

  function sendTextDownload(req, res, { contentType, filename, content }) {
    const buf = Buffer.from(String(content ?? ""), "utf8");
    const safeFile = String(filename || "export.txt").replace(/[^a-zA-Z0-9._-]/g, "_");
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="${safeFile}"`,
      "Cache-Control": "no-store",
      "Content-Length": buf.length,
      ...buildCorsHeaders(req),
    });
    res.end(buf);
  }

  function serveStatic(req, res, reqPathname, isHead = false) {
    const rel = reqPathname === "/" ? "index.html" : reqPathname.replace(/^\/+/, "");
    const fullPath = path.resolve(UI_DIR, rel);
    if (!fullPath.startsWith(UI_DIR + path.sep) && fullPath !== UI_DIR) {
      sendJson(req, res, 403, { error: "Forbidden" }, false);
      return;
    }
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      sendJson(req, res, 404, { error: "Not Found" }, false);
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    // index.html 注入会话口令且不附带 CORS 头，防止第三方网页窃取口令
    let buf;
    let extraHeaders = {};
    if (rel === "index.html") {
      const html = fs
        .readFileSync(fullPath, "utf8")
        .replace("__CLIPROXY_TOKEN__", token);
      buf = Buffer.from(html, "utf8");
    } else {
      buf = fs.readFileSync(fullPath);
      extraHeaders = buildCorsHeaders(req);
    }

    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control":
        rel === "index.html" ? "no-store, no-cache, must-revalidate" : "no-cache",
      "Content-Length": buf.length,
      ...extraHeaders,
    });
    res.end(isHead ? undefined : buf);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${host}:${port || 80}`);
      const pathname = url.pathname;
      const method = (req.method || "GET").toUpperCase();

      if (pathname.startsWith("/api/")) {
        if (!isOriginAllowed(req)) {
          sendJson(req, res, 403, { error: "不允许的来源 Origin" }, false);
          return;
        }
        if (method === "OPTIONS") {
          res.writeHead(204, buildCorsHeaders(req));
          res.end();
          return;
        }
        if (pathname === "/api/health" && method === "GET") {
          sendJson(req, res, 200, { ok: true, service: "cliproxyapi-usage" });
          return;
        }
        if (requireToken) {
          const got = req.headers[TOKEN_HEADER];
          if (!safeTokenEquals(got, token)) {
            sendJson(req, res, 401, { error: "缺少或无效的页面会话口令，请刷新页面" });
            return;
          }
        }
      }

      if (pathname === "/api/instances" && method === "GET") {
        const list = store.list().map((inst) => ({
          ...redactInstance(inst),
          source: inst.source,
        }));
        sendJson(req, res, 200, { instances: list });
        return;
      }

      if (pathname === "/api/instances" && method === "POST") {
        const body = await readJsonBody(req);
        const rawBaseUrl = typeof body?.baseUrl === "string" ? body.baseUrl.trim() : "";
        if (!rawBaseUrl) {
          sendJson(req, res, 400, {
            error: "CLIProxyAPI 服务地址不能为空",
            code: "INVALID_BASE_URL",
          });
          return;
        }
        try {
          normalizeBaseUrl(rawBaseUrl);
        } catch (err) {
          sendJson(req, res, 400, {
            error: err?.message || "无效的 CLIProxyAPI 服务地址",
            code: "INVALID_BASE_URL",
          });
          return;
        }

        const keepExistingKey = Boolean(body?.keepExistingKey);
        const rawManagementKey =
          body?.managementKey !== undefined && body?.managementKey !== null
            ? String(body.managementKey).trim()
            : "";
        if (!keepExistingKey && !rawManagementKey) {
          sendJson(req, res, 400, {
            error: "Management Key 不能为空",
            code: "MISSING_KEY",
          });
          return;
        }

        let saved;
        try {
          saved = store.upsert({
            id: body?.id,
            label: body?.label,
            baseUrl: body?.baseUrl,
            managementKey: body?.managementKey,
            apiVersion: body?.apiVersion,
            keepExistingKey,
          });
        } catch (err) {
          sendJson(req, res, 400, {
            error: err?.message || String(err),
            code: "INVALID_INSTANCE",
          });
          return;
        }

        aggregator.invalidate();
        const instances = store.list().map((inst) => ({
          ...redactInstance(inst),
          source: inst.source,
        }));
        sendJson(req, res, 200, {
          ok: true,
          instance: { ...redactInstance(saved), source: saved.source },
          instances,
        });
        return;
      }

      if (pathname.startsWith("/api/instances/") && method === "DELETE") {
        const id = decodeURIComponent(pathname.slice("/api/instances/".length));
        const removed = store.remove(id);
        if (!removed) {
          sendJson(req, res, 404, { error: "未找到可删除的实例" });
          return;
        }
        aggregator.invalidate();
        sendJson(req, res, 200, { ok: true, id });
        return;
      }

      if (pathname === "/api/instances/test" && method === "POST") {
        const body = await readJsonBody(req);
        const instanceId =
          body?.instanceId !== undefined && body?.instanceId !== null
            ? String(body.instanceId).trim()
            : "";
        let target = null;

        if (instanceId) {
          const existing = store.get(instanceId);
          if (!existing) {
            sendJson(req, res, 404, { error: "未找到指定实例" });
            return;
          }
          if (body?.baseUrl !== undefined && !String(body.baseUrl ?? "").trim()) {
            sendJson(req, res, 400, {
              error: "CLIProxyAPI 服务地址不能为空",
              code: "INVALID_BASE_URL",
            });
            return;
          }
          target = {
            baseUrl: body?.baseUrl !== undefined ? body.baseUrl : existing.baseUrl,
            apiVersion: body?.apiVersion !== undefined ? body.apiVersion : existing.apiVersion,
            managementKey: String(body?.managementKey || "").trim()
              ? body.managementKey
              : existing.managementKey,
          };
        } else {
          const rawBaseUrl = typeof body?.baseUrl === "string" ? body.baseUrl.trim() : "";
          const rawKey = String(body?.managementKey || "").trim();
          if (!rawBaseUrl) {
            sendJson(req, res, 400, {
              error: "CLIProxyAPI 服务地址不能为空",
              code: "INVALID_BASE_URL",
            });
            return;
          }
          if (!rawKey) {
            sendJson(req, res, 400, {
              error: "Management Key 不能为空",
              code: "MISSING_KEY",
            });
            return;
          }
          target = {
            baseUrl: body.baseUrl,
            managementKey: body.managementKey,
            apiVersion: body?.apiVersion || "auto",
          };
        }

        let client;
        try {
          normalizeBaseUrl(target.baseUrl);
          client = createClient(target);
        } catch (err) {
          sendJson(req, res, 400, {
            error: err?.message || "无效的实例连接参数",
            code: err?.code || "INVALID_INSTANCE",
          });
          return;
        }

        const result = await client.testConnection();
        sendJson(req, res, 200, result);
        return;
      }

      if (pathname === "/api/snapshot" && method === "GET") {
        const instanceId = url.searchParams.get("instance") || "";
        const forceRefresh = url.searchParams.get("refresh") === "1";
        const probeUpstream = url.searchParams.get("probe") !== "0";

        const instance = store.get(instanceId);
        if (!instance) {
          sendJson(req, res, 200, {
            empty: true,
            instances: [],
            snapshot: null,
          });
          return;
        }

        const snapshot = await aggregator.collectSnapshot(instance, {
          forceRefresh,
          probeUpstream,
          timeoutMs: getRequestTimeoutMs(),
          maxRetries: getRequestRetries(),
        });
        const lowQuotaThreshold = prefsStore.get().lowQuotaThreshold;
        const poolSummary = buildPoolSummary(snapshot.accounts, { lowQuotaThreshold });
        sendJson(req, res, 200, {
          empty: false,
          snapshot,
          poolSummary,
        });
        return;
      }

      if (pathname === "/api/snapshots/all" && method === "GET") {
        const forceRefresh = url.searchParams.get("refresh") === "1";
        const probeUpstream = url.searchParams.get("probe") !== "0";
        const instances = store.list();
        if (instances.length === 0) {
          sendJson(req, res, 200, { empty: true, overview: null });
          return;
        }
        const overview = await aggregator.collectAllSnapshots(instances, {
          forceRefresh,
          probeUpstream,
        });
        const allAccounts = Array.isArray(overview?.accounts)
          ? overview.accounts
          : (Array.isArray(overview?.instances) ? overview.instances : []).flatMap((inst) =>
              inst?.ok && Array.isArray(inst?.snapshot?.accounts) ? inst.snapshot.accounts : []
            );
        const lowQuotaThreshold = prefsStore.get().lowQuotaThreshold;
        const poolSummary = buildPoolSummary(allAccounts, { lowQuotaThreshold });
        sendJson(req, res, 200, { empty: false, overview, poolSummary });
        return;
      }

      if (pathname === "/api/accounts/toggle" && method === "POST") {
        const body = await readJsonBody(req);
        const instance = store.get(body.instanceId ? String(body.instanceId) : "");
        if (!instance) {
          sendJson(req, res, 404, { error: "未找到对应 CLIProxyAPI 实例" });
          return;
        }
        const name = String(body.name || "").trim();
        if (!name) {
          sendJson(req, res, 400, { error: "缺少账号名称 name" });
          return;
        }
        const client = createClient(instance);
        const result = await client.setAuthFileStatus({
          name,
          disabled: Boolean(body.disabled),
        });
        aggregator.invalidate();
        sendJson(req, res, 200, result);
        return;
      }

      if (pathname === "/api/accounts/refresh" && method === "POST") {
        const body = await readJsonBody(req);
        const instance = store.get(body.instanceId ? String(body.instanceId) : "");
        if (!instance) {
          sendJson(req, res, 404, { error: "未找到对应 CLIProxyAPI 实例" });
          return;
        }
        const name = String(body.name || "").trim();
        if (!name) {
          sendJson(req, res, 400, { error: "缺少账号名称 name" });
          return;
        }
        const account = await aggregator.refreshSingleAccount(instance, name, undefined, {
          timeoutMs: getRequestTimeoutMs(),
          maxRetries: getRequestRetries(),
        });
        let latestAccounts = [account];
        let foundInCache = false;
        if (aggregator?.cache instanceof Map) {
          const preferredKey = `${instance.id}|${instance.baseUrl}|true`;
          const preferredEntry = aggregator.cache.get(preferredKey);
          if (preferredEntry?.snapshot?.accounts) {
            latestAccounts = preferredEntry.snapshot.accounts;
            foundInCache = true;
          } else {
            for (const [k, entry] of aggregator.cache.entries()) {
              if (k.startsWith(`${instance.id}|`) && entry?.snapshot?.accounts) {
                latestAccounts = entry.snapshot.accounts;
                foundInCache = true;
                break;
              }
            }
          }
        }
        if (!foundInCache && typeof aggregator?.collectSnapshot === "function") {
          try {
            const snap = await aggregator.collectSnapshot(instance, {
              forceRefresh: false,
              probeUpstream: true,
            });
            if (Array.isArray(snap?.accounts)) {
              latestAccounts = snap.accounts;
            }
          } catch {
            // 回退使用刚刷新的单账号计算 poolSummary
          }
        }
        const lowQuotaThreshold = prefsStore.get().lowQuotaThreshold;
        const poolSummary = buildPoolSummary(latestAccounts, { lowQuotaThreshold });
        sendJson(req, res, 200, { ok: true, account, poolSummary });
        return;
      }

      if (pathname === "/api/accounts/batch-toggle" && method === "POST") {
        const body = await readJsonBody(req);
        const instance = store.get(body.instanceId ? String(body.instanceId) : "");
        if (!instance) {
          sendJson(req, res, 404, { error: "未找到对应 CLIProxyAPI 实例" });
          return;
        }
        const rawNames = Array.isArray(body.names) ? body.names : [];
        const names = [...new Set(rawNames.map((n) => String(n || "").trim()).filter(Boolean))];
        if (names.length === 0) {
          sendJson(req, res, 400, { error: "缺少待操作账号列表 names" });
          return;
        }
        const disabled = Boolean(body.disabled);
        const client = createClient(instance);
        const results = await mapWithConcurrency(names, 4, async (name) => {
          try {
            await client.setAuthFileStatus({ name, disabled });
            return { name, ok: true, error: "" };
          } catch (err) {
            return { name, ok: false, error: err?.message || String(err) };
          }
        });
        aggregator.invalidate(instance.id);
        const succeeded = results.filter((r) => r.ok).length;
        sendJson(req, res, 200, {
          ok: true,
          disabled,
          total: names.length,
          succeeded,
          failed: names.length - succeeded,
          results,
        });
        return;
      }

      if (pathname === "/api/auth-files/upload" && method === "POST") {
        const body = await readJsonBody(req);
        const instance = store.get(body.instanceId ? String(body.instanceId) : "");
        if (!instance) {
          sendJson(req, res, 404, { error: "未找到对应 CLIProxyAPI 实例" });
          return;
        }
        const client = createClient(instance);
        const result = await client.uploadAuthFile({
          name: body.name,
          content: body.content,
        });
        aggregator.invalidate(instance.id);
        sendJson(req, res, 200, result);
        return;
      }

      if (
        (pathname === "/api/auth-files/delete" && method === "POST") ||
        (pathname === "/api/auth-files" && method === "DELETE")
      ) {
        const body = method === "POST" ? await readJsonBody(req) : {};
        const instanceId =
          body.instanceId !== undefined
            ? String(body.instanceId)
            : url.searchParams.get("instance") || "";
        const name =
          body.name !== undefined
            ? String(body.name)
            : url.searchParams.get("name") || "";
        const instance = store.get(instanceId);
        if (!instance) {
          sendJson(req, res, 404, { error: "未找到对应 CLIProxyAPI 实例" });
          return;
        }
        const client = createClient(instance);
        const result = await client.deleteAuthFile(name);
        aggregator.invalidate(instance.id);
        sendJson(req, res, 200, result);
        return;
      }

      if (pathname === "/api/auth-files/models" && method === "GET") {
        const instanceId = url.searchParams.get("instance") || "";
        const instance = store.get(instanceId);
        if (!instance) {
          sendJson(req, res, 404, { error: "未找到对应 CLIProxyAPI 实例" });
          return;
        }
        const name = String(url.searchParams.get("name") || "").trim();
        if (!name) {
          sendJson(req, res, 400, {
            error: "缺少凭证文件名 name",
            code: "INVALID_AUTH_FILE_NAME",
          });
          return;
        }
        const client = createClient(instance);
        const result = await client.getAuthFileModels(name);
        sendJson(req, res, 200, {
          ok: true,
          name,
          available: result.available,
          models: result.models,
        });
        return;
      }

      if (pathname === "/api/logs" && method === "GET") {
        const instanceId = url.searchParams.get("instance") || "";
        const instance = store.get(instanceId);
        if (!instance) {
          sendJson(req, res, 404, { error: "未找到对应 CLIProxyAPI 实例" });
          return;
        }

        const afterParam = url.searchParams.get("after");
        const after =
          afterParam !== null && afterParam !== "" ? Number(afterParam) : undefined;
        const level = url.searchParams.get("level") || "all";
        const q = url.searchParams.get("q") || "";
        const limitParam = url.searchParams.get("limit");
        const limit =
          limitParam !== null && limitParam !== "" ? Number(limitParam) : 200;

        const client = createClient(instance);
        const result = await client.getLogs({ after });
        if (!result.available) {
          sendJson(req, res, 200, {
            available: false,
            reason: result.reason || "",
            entries: [],
            totalMatched: 0,
            lineCount: 0,
            latestTimestamp: 0,
          });
          return;
        }

        const extraSecrets = instance.managementKey ? [instance.managementKey] : [];
        const rawLines = Array.isArray(result.lines) ? result.lines : [];
        const parsed = rawLines.map((line, idx) => parseLogLine(line, idx, extraSecrets));

        const levelFilter = String(level || "all").trim().toLowerCase() || "all";
        const queryFilter = String(q || "").trim().toLowerCase();
        const totalMatched =
          levelFilter === "all" && !queryFilter
            ? parsed.length
            : parsed.filter((entry) => {
                if (
                  levelFilter !== "all" &&
                  String(entry.level || "unknown").toLowerCase() !== levelFilter
                ) {
                  return false;
                }
                if (queryFilter) {
                  const rawText = String(entry.raw || "").toLowerCase();
                  const msgText = String(entry.message || "").toLowerCase();
                  if (!rawText.includes(queryFilter) && !msgText.includes(queryFilter)) {
                    return false;
                  }
                }
                return true;
              }).length;

        const entries = filterLogEntries(parsed, { level, query: q, limit });
        sendJson(req, res, 200, {
          available: true,
          reason: "",
          entries,
          totalMatched,
          lineCount: result.lineCount,
          latestTimestamp: result.latestTimestamp,
        });
        return;
      }

      if (pathname === "/api/config" && method === "GET") {
        const instanceId = url.searchParams.get("instance") || "";
        const instance = store.get(instanceId);
        if (!instance) {
          sendJson(req, res, 404, { error: "未找到对应 CLIProxyAPI 实例" });
          return;
        }
        const client = createClient(instance);
        const raw = await client.getConfig();
        if (!raw.available || !raw.config) {
          sendJson(req, res, 200, { available: false, highlights: null, rawRedacted: null });
          return;
        }
        const sanitized = sanitizeRuntimeConfig(raw.config);
        sendJson(req, res, 200, {
          available: true,
          ...sanitized,
        });
        return;
      }

      if (pathname === "/api/requests" && method === "GET") {
        const instanceId = url.searchParams.get("instance") || "";
        const count = Number(url.searchParams.get("count")) || 50;
        const instance = store.get(instanceId);
        if (!instance) {
          sendJson(req, res, 200, { available: false, items: [], byAccount: {}, accountRanking: [] });
          return;
        }
        const client = createClient(instance);
        const [data, authFiles] = await Promise.all([
          client.getRecentRequests(count),
          client.listAuthFiles().catch(() => []),
        ]);
        const merged = requestsStore.mergeAndList(instance.id, data.items || []);
        const effectiveItems = merged.items;
        const accountRanking = buildAccountTrafficRanking(effectiveItems, authFiles);
        sendJson(req, res, 200, {
          ...data,
          available: data.available || effectiveItems.length > 0,
          newlyFetched: merged.added,
          items: effectiveItems,
          accountRanking,
        });
        return;
      }

      if (pathname === "/api/requests/clear" && method === "POST") {
        const body = await readJsonBody(req);
        const instance = store.get(body.instanceId ? String(body.instanceId) : "");
        if (!instance) {
          sendJson(req, res, 404, { error: "未找到对应 CLIProxyAPI 实例" });
          return;
        }
        requestsStore.clear(instance.id);
        sendJson(req, res, 200, { ok: true, instanceId: instance.id });
        return;
      }

      if (pathname === "/api/export" && method === "GET") {
        const type = (url.searchParams.get("type") || "snapshot").toLowerCase();
        const format = (url.searchParams.get("format") || "json").toLowerCase();
        const instanceId = url.searchParams.get("instance") || "";
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");

        if (!["snapshot", "history", "requests"].includes(type)) {
          sendJson(req, res, 400, { error: "不支持的导出类型 type（支持 snapshot/history/requests）" });
          return;
        }
        if (!["json", "csv"].includes(format)) {
          sendJson(req, res, 400, { error: "不支持的导出格式 format（支持 json/csv）" });
          return;
        }

        if (type === "snapshot") {
          let payload;
          let snapshotsForCsv = [];
          if (instanceId === "__all__") {
            const overview = await aggregator.collectAllSnapshots(store.list(), {
              forceRefresh: false,
              probeUpstream: true,
            });
            payload = overview;
            snapshotsForCsv = overview.instances.map((i) => i.snapshot).filter(Boolean);
          } else {
            const instance = store.get(instanceId);
            if (!instance) {
              sendJson(req, res, 404, { error: "未找到对应 CLIProxyAPI 实例" });
              return;
            }
            const snap = await aggregator.collectSnapshot(instance, {
              forceRefresh: false,
              probeUpstream: true,
            });
            payload = snap;
            snapshotsForCsv = [snap];
          }

          if (format === "csv") {
            sendTextDownload(req, res, {
              contentType: "text/csv; charset=utf-8",
              filename: `cliproxy-snapshot-${stamp}.csv`,
              content: buildSnapshotCsv(snapshotsForCsv),
            });
          } else {
            sendTextDownload(req, res, {
              contentType: "application/json; charset=utf-8",
              filename: `cliproxy-snapshot-${stamp}.json`,
              content: JSON.stringify(payload, null, 2),
            });
          }
          return;
        }

        if (type === "history") {
          const targetId = instanceId === "__all__" ? "" : instanceId;
          const historyData = aggregator.historyStore
            ? aggregator.historyStore.getHistory(targetId)
            : { instances: {} };
          if (format === "csv") {
            sendTextDownload(req, res, {
              contentType: "text/csv; charset=utf-8",
              filename: `cliproxy-history-${stamp}.csv`,
              content: buildHistoryCsv(historyData),
            });
          } else {
            sendTextDownload(req, res, {
              contentType: "application/json; charset=utf-8",
              filename: `cliproxy-history-${stamp}.json`,
              content: JSON.stringify(historyData, null, 2),
            });
          }
          return;
        }

        if (type === "requests") {
          let payload;
          let itemsForCsv = [];
          if (instanceId === "__all__") {
            const instances = store.list();
            const perInst = await mapWithConcurrency(
              instances,
              Math.min(4, Math.max(1, instances.length)),
              async (inst) => {
                try {
                  const client = createClient(inst);
                  const data = await client.getRecentRequests(200);
                  const merged = requestsStore.mergeAndList(inst.id, data.items || []);
                  const tagged = merged.items.map((r) => ({
                    ...r,
                    instanceId: inst.id,
                    instanceLabel: inst.label,
                  }));
                  return { id: inst.id, label: inst.label, ok: true, items: tagged };
                } catch (err) {
                  return {
                    id: inst.id,
                    label: inst.label,
                    ok: false,
                    error: err?.message || String(err),
                    items: [],
                  };
                }
              }
            );
            itemsForCsv = perInst
              .flatMap((x) => x.items)
              .sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
            payload = {
              available: itemsForCsv.length > 0,
              instances: perInst.map(({ items: _items, ...meta }) => meta),
              items: itemsForCsv,
            };
          } else {
            const instance = store.get(instanceId);
            if (!instance) {
              sendJson(req, res, 404, { error: "未找到对应 CLIProxyAPI 实例" });
              return;
            }
            const client = createClient(instance);
            const data = await client.getRecentRequests(200);
            const merged = requestsStore.mergeAndList(instance.id, data.items || []);
            itemsForCsv = merged.items.map((r) => ({
              ...r,
              instanceLabel: instance.label,
            }));
            payload = {
              ...data,
              available: data.available || merged.items.length > 0,
              items: merged.items,
            };
          }

          if (format === "csv") {
            sendTextDownload(req, res, {
              contentType: "text/csv; charset=utf-8",
              filename: `cliproxy-requests-${stamp}.csv`,
              content: buildRequestsCsv(itemsForCsv),
            });
          } else {
            sendTextDownload(req, res, {
              contentType: "application/json; charset=utf-8",
              filename: `cliproxy-requests-${stamp}.json`,
              content: JSON.stringify(payload, null, 2),
            });
          }
          return;
        }
      }

      if (pathname === "/api/prefs" && method === "GET") {
        sendJson(req, res, 200, { prefs: prefsStore.get() });
        return;
      }

      if (pathname === "/api/prefs" && method === "POST") {
        const body = await readJsonBody(req);
        const prefs = prefsStore.update(body);
        sendJson(req, res, 200, { ok: true, prefs });
        return;
      }

      if (pathname === "/api/view-prefs" && method === "GET") {
        sendJson(req, res, 200, { viewPrefs: viewPrefsStore.get() });
        return;
      }

      if (pathname === "/api/view-prefs" && method === "POST") {
        const body = await readJsonBody(req);
        const viewPrefs = viewPrefsStore.update(body || {});
        sendJson(req, res, 200, { ok: true, viewPrefs });
        return;
      }

      if (method === "GET" || method === "HEAD") {
        serveStatic(req, res, pathname, method === "HEAD");
        return;
      }

      sendJson(req, res, 404, { error: "Not Found" });
    } catch (err) {
      const status = err?.status >= 400 && err?.status < 600 ? err.status : 500;
      sendJson(req, res, status, {
        error: err?.message || String(err),
        code: err?.code || "INTERNAL_ERROR",
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  allowedOrigins.add(`http://127.0.0.1:${actualPort}`);
  allowedOrigins.add(`http://localhost:${actualPort}`);

  return {
    server,
    host,
    port: actualPort,
    token,
    url: `http://${host}:${actualPort}`,
    store,
    prefsStore,
    viewPrefsStore,
    historyStore: aggregator.historyStore ?? null,
    aggregator,
    close() {
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
