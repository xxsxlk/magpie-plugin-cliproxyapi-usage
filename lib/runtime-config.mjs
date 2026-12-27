/**
 * CLIProxyAPI 运行配置脱敏与关键字段提取。
 * - 递归脱敏密钥、Token、密码与代理 URL 凭据
 * - 提取重试、代理、统计开关、超额策略与模型映射等核心只读字段
 */

const SENSITIVE_KEY_RE =
  /secret|password|passwd|passphrase|token|api[-_]?key|private[-_]?key|public[-_]?key|access[-_]?key|auth[-_]?key|master[-_]?key|signing[-_]?key|encryption[-_]?key|authorization|bearer|cookie|credential/i;

const URL_WITH_USERINFO_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s]*@/;
const BEARER_VALUE_RE = /^bearer\s+\S+/i;

/**
 * 脱敏单个敏感字符串。
 * @param {string} val
 */
export function maskSecretValue(val) {
  const s = String(val ?? "").trim();
  if (!s) return "";
  if (s.length <= 6) return "***";
  return `${s.slice(0, 3)}***${s.slice(-2)}`;
}

/**
 * 脱敏 URL 中可能包含的用户名和密码（如 http://user:pass@127.0.0.1:7890）。
 * @param {string} rawUrl
 */
export function maskProxyUrl(rawUrl) {
  const s = String(rawUrl ?? "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.username || u.password) {
      u.username = "***";
      u.password = "***";
      return u.toString();
    }
    return s;
  } catch {
    return s.replace(/\/\/([^/@:]*):([^/@]+)@/, "//***:***@");
  }
}

/**
 * 递归深拷贝并脱敏配置对象中的全部敏感字段。
 * @param {unknown} input
 * @param {string} [parentKey]
 * @returns {any}
 */
export function redactConfigDeep(input, parentKey = "") {
  if (input === null || input === undefined) return input;

  if (typeof input === "string") {
    if (SENSITIVE_KEY_RE.test(parentKey)) {
      return maskSecretValue(input);
    }
    if (BEARER_VALUE_RE.test(input.trim())) {
      return `Bearer ${maskSecretValue(input.trim().replace(/^bearer\s+/i, ""))}`;
    }
    if (/proxy/i.test(parentKey) || URL_WITH_USERINFO_RE.test(input.trim())) {
      return maskProxyUrl(input);
    }
    return input;
  }

  if (Array.isArray(input)) {
    return input.map((item) => redactConfigDeep(item, parentKey));
  }

  if (typeof input === "object") {
    /** @type {Record<string, any>} */
    const out = {};
    for (const [k, v] of Object.entries(input)) {
      out[k] = redactConfigDeep(v, k);
    }
    return out;
  }

  return input;
}

/**
 * 从多种可能版本的配置字段中提取模型映射 / 别名列表。
 * @param {Record<string, any>} cfg
 * @returns {Array<{ scope: string, from: string, to: string }>}
 */
function extractModelAliases(cfg) {
  /** @type {Array<{ scope: string, from: string, to: string }>} */
  const list = [];

  const pushMapping = (scope, from, to) => {
    const f = String(from ?? "").trim();
    const t = String(to ?? "").trim();
    if (!f || !t) return;
    list.push({ scope: String(scope || "global"), from: f, to: t });
  };

  // 1. oauth-model-alias: { codex: [{ name, alias }], claude: { from: to } }
  const oauthAlias = cfg["oauth-model-alias"] ?? cfg.oauth_model_alias ?? cfg.oauthModelAlias;
  if (oauthAlias && typeof oauthAlias === "object") {
    for (const [scope, entries] of Object.entries(oauthAlias)) {
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          if (entry && typeof entry === "object") {
            pushMapping(
              scope,
              entry.name ?? entry.from ?? entry.model,
              entry.alias ?? entry.to ?? entry.target
            );
          }
        }
      } else if (entries && typeof entries === "object") {
        for (const [from, to] of Object.entries(entries)) {
          if (typeof to === "string") pushMapping(scope, from, to);
        }
      }
    }
  }

  // 2. oauth-model-mappings / model-aliases / model-mappings
  for (const key of ["oauth-model-mappings", "model-aliases", "model-mappings", "modelAliases"]) {
    const block = cfg[key];
    if (!block) continue;
    if (Array.isArray(block)) {
      for (const entry of block) {
        if (entry && typeof entry === "object") {
          pushMapping(
            key,
            entry.from ?? entry.name ?? entry.source,
            entry.to ?? entry.alias ?? entry.target
          );
        }
      }
    } else if (typeof block === "object") {
      for (const [k, v] of Object.entries(block)) {
        if (typeof v === "string") {
          pushMapping(key, k, v);
        } else if (Array.isArray(v)) {
          for (const entry of v) {
            if (entry && typeof entry === "object") {
              pushMapping(
                k,
                entry.from ?? entry.name ?? entry.source,
                entry.to ?? entry.alias ?? entry.target
              );
            }
          }
        }
      }
    }
  }

  // 3. ampcode.model-mappings
  const ampMappings = cfg.ampcode?.["model-mappings"] ?? cfg.ampcode?.modelMappings;
  if (Array.isArray(ampMappings)) {
    for (const entry of ampMappings) {
      if (entry && typeof entry === "object") {
        pushMapping("ampcode", entry.from ?? entry.name, entry.to ?? entry.alias);
      }
    }
  }

  return list;
}

/**
 * 提取面向面板展示的核心运行态摘要，并返回完整脱敏配置。
 * @param {Record<string, any> | null | undefined} rawConfig
 */
export function sanitizeRuntimeConfig(rawConfig) {
  if (!rawConfig || typeof rawConfig !== "object") {
    return {
      highlights: null,
      rawRedacted: null,
    };
  }

  const redacted = redactConfigDeep(rawConfig);
  const remoteMgmt =
    redacted["remote-management"] ?? redacted.remote_management ?? redacted.management ?? {};
  const quotaExceeded = redacted["quota-exceeded"] ?? redacted.quota_exceeded ?? {};
  const apiKeys = rawConfig["api-keys"] ?? rawConfig.api_keys ?? rawConfig.apiKeys;

  const highlights = {
    port: redacted.port ?? null,
    debug: Boolean(redacted.debug),
    usageStatisticsEnabled: Boolean(
      redacted["usage-statistics-enabled"] ??
        redacted.usage_statistics_enabled ??
        redacted.usageStatisticsEnabled
    ),
    loggingToFile: Boolean(
      redacted["logging-to-file"] ?? redacted.logging_to_file ?? redacted.loggingToFile
    ),
    requestRetry:
      redacted["request-retry"] ?? redacted.request_retry ?? redacted.requestRetry ?? null,
    maxRetryInterval:
      redacted["max-retry-interval"] ??
      redacted.max_retry_interval ??
      redacted.maxRetryInterval ??
      null,
    proxyUrl: String(redacted["proxy-url"] ?? redacted.proxy_url ?? redacted.proxy ?? "").trim(),
    authDir: String(redacted["auth-dir"] ?? redacted.auth_dir ?? "").trim(),
    apiKeyCount: Array.isArray(apiKeys) ? apiKeys.length : 0,
    allowRemoteManagement: Boolean(
      remoteMgmt["allow-remote"] ?? remoteMgmt.allow_remote ?? remoteMgmt.allowRemote
    ),
    quotaSwitchProject: Boolean(
      quotaExceeded["switch-project"] ?? quotaExceeded.switch_project
    ),
    quotaSwitchPreviewModel: Boolean(
      quotaExceeded["switch-preview-model"] ?? quotaExceeded.switch_preview_model
    ),
    modelAliases: extractModelAliases(redacted),
  };

  return {
    highlights,
    rawRedacted: redacted,
  };
}
