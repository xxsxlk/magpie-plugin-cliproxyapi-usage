/**
 * CLIProxyAPI 实例配置规范化、凭据解析与脱敏工具。
 * 保持纯函数设计，便于单元测试与跨模块复用。
 */

export const DEFAULT_BASE_URL = "http://127.0.0.1:8317";
export const DEFAULT_SERVICE_PORT = 3488;
export const SUPPORTED_API_VERSIONS = ["auto", "v8", "v0"];

/**
 * 规范化 CLIProxyAPI 服务基础地址：
 * - 自动补全 http:// 协议（默认本地场景）
 * - 去除末尾斜杠及用户误填的 /v0/management 或 /v8/management 后缀
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeBaseUrl(rawUrl) {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    throw new Error("CLIProxyAPI 服务地址不能为空");
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  const withScheme = hasScheme ? trimmed : `http://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`无效的 CLIProxyAPI 服务地址: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`仅支持 http/https 协议: ${parsed.protocol}`);
  }
  const cleanPath = parsed.pathname
    .replace(/\/+$/, "")
    .replace(/\/v(?:0|8)\/management(?:\/.*)?$/i, "");
  return `${parsed.origin}${cleanPath}`;
}

/**
 * 规范化 Management API 版本选项。
 * @param {string} raw
 * @returns {"auto" | "v8" | "v0"}
 */
export function normalizeApiVersion(raw) {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "auto";
  if (SUPPORTED_API_VERSIONS.includes(v)) {
    return /** @type {"auto" | "v8" | "v0"} */ (v);
  }
  return "auto";
}

/**
 * 从 Magpie auth 记录（getAuth() 返回值）提取标准化实例配置。
 * 兼容 apiKey 登录写入的 { type: "api", key, metadata: { baseUrl, label, apiVersion } }
 * 以及扁平字段形式。
 * @param {Record<string, any> | null | undefined} auth
 * @param {string} [fallbackId]
 */
export function parseInstanceFromAuth(auth, fallbackId = "default") {
  if (!auth || typeof auth !== "object") {
    return null;
  }
  const meta = auth.metadata && typeof auth.metadata === "object" ? auth.metadata : {};
  const rawUrl = meta.baseUrl || auth.baseUrl || auth.url || DEFAULT_BASE_URL;
  const managementKey = String(auth.key || meta.managementKey || auth.managementKey || "").trim();
  if (!managementKey) {
    return null;
  }
  const baseUrl = normalizeBaseUrl(rawUrl);
  const label = String(meta.label || auth.label || auth.name || new URL(baseUrl).host).trim();
  const apiVersion = normalizeApiVersion(meta.apiVersion || auth.apiVersion);
  const id = String(auth.id || meta.id || fallbackId || baseUrl);

  return {
    id,
    label,
    baseUrl,
    managementKey,
    apiVersion,
  };
}

/**
 * 对实例配置做脱敏处理，禁止向前端页面或日志暴露明文 Management Key。
 * @param {{ id: string, label: string, baseUrl: string, managementKey: string, apiVersion: string }} instance
 */
export function redactInstance(instance) {
  const key = instance?.managementKey || "";
  const maskedKey =
    key.length <= 6
      ? "*".repeat(Math.max(key.length, 4))
      : `${key.slice(0, 3)}***${key.slice(-3)}`;
  return {
    id: instance.id,
    label: instance.label,
    baseUrl: instance.baseUrl,
    apiVersion: instance.apiVersion,
    maskedKey,
    hasKey: Boolean(key),
  };
}

/**
 * 解析服务端口配置。
 * @param {unknown} value
 * @returns {number}
 */
export function resolveServicePort(value) {
  const n = Number(value);
  if (Number.isInteger(n) && n >= 0 && n <= 65535) {
    return n;
  }
  return DEFAULT_SERVICE_PORT;
}
