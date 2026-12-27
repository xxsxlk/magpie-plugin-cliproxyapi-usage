/**
 * CLIProxyAPI 运行日志脱敏、结构化解析与筛选纯函数模块。
 * 确保任何日志展示或接口响应都不会泄露 Bearer 令牌、API Key、JWT、Cookie、URL 凭据与自定义密钥。
 */

const SENSITIVE_JSON_KEYS =
  "access_token|refresh_token|id_token|api_key|apiKey|client_secret|secret_key|secret|password|token|authorization|credential|management_key|managementKey|cookie|set-cookie|x-api-key|x-management-key|x-goog-api-key";

const JSON_SECRET_RE = new RegExp(
  `("(?:${SENSITIVE_JSON_KEYS})"\\s*:\\s*")((?:[^"\\\\]|\\\\.)*)(")`,
  "gi"
);

const ESCAPED_JSON_BODY = String.raw`(?:[^\\"]|\\\\\\\\|\\\\\\"|\\\\[^\\"]|\\[^\\"])*`;

const ESCAPED_JSON_SECRET_RE = new RegExp(
  String.raw`(\\"(?:${SENSITIVE_JSON_KEYS})\\"\s*:\s*\\")(${ESCAPED_JSON_BODY})(\\")`,
  "gi"
);

const SENSITIVE_QUERY_RE =
  /([?&](?:key|token|access_token|refresh_token|id_token|api_key|apiKey|secret|client_secret)=)([^&\s"'#<>)}\]]+)/gi;

const KV_SECRET_RE =
  /(^|[\s,;(\[{])((?:token|api_key|apiKey|secret|password|access_token|refresh_token|id_token|client_secret|management_key|managementKey|credential)=)(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s,;)\]}]+))/gi;

const URL_CREDENTIALS_RE =
  /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s:@]+)(?::([^/\s@]+))?@/g;

const COOKIE_HEADER_RE =
  /\b(Cookie|Set-Cookie)(\s*:\s*)(?:"((?:[^"\\\r\n]|\\.)*)"|'((?:[^'\\\r\n]|\\.)*)'|([^\s"'}\]][^\r\n"'}\]]*))/gi;

const AUTH_HEADER_RE =
  /\b(Authorization)(\s*:\s*)(?:(Bearer|Basic|Token)\s+)?(?:"((?:[^"\\\r\n]|\\.)*)"|'((?:[^'\\\r\n]|\\.)*)'|([^\s"'`,;)}\]]+))/gi;

const KEY_HEADER_RE =
  /\b(X-Management-Key|X-Api-Key|X-Goog-Api-Key)(\s*:\s*)(?:"((?:[^"\\\r\n]|\\.)*)"|'((?:[^'\\\r\n]|\\.)*)'|([^\s"'`,;)}\]]+))/gi;

const BEARER_TOKEN_RE = /\b(Bearer\s+)([^\s"'`,;)}\]]+)/gi;
const SK_TOKEN_RE = /\bsk-[A-Za-z0-9_-]{8,}\b/g;
const GOOGLE_KEY_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/g;
const JWT_TOKEN_RE =
  /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;

const LEVEL_MAP = {
  fatal: "error",
  panic: "error",
  error: "error",
  err: "error",
  warning: "warn",
  warn: "warn",
  info: "info",
  inf: "info",
  debug: "debug",
  dbg: "debug",
  trace: "debug",
};

function mapLevelToken(raw) {
  return LEVEL_MAP[String(raw || "").toLowerCase()] || "unknown";
}

/**
 * 对单行运行日志进行全量敏感信息脱敏。
 * @param {unknown} line
 * @param {string[]} [extraSecrets=[]]
 * @returns {string}
 */
export function redactLogLine(line, extraSecrets = []) {
  if (line === null || line === undefined) return "";
  let out = String(line);
  if (!out) return "";

  // 1. HTTP 鉴权头与 Cookie
  out = out.replace(COOKIE_HEADER_RE, (full, header, sep, dq, sq, bare) => {
    if (dq !== undefined) return dq ? `${header}${sep}"***"` : full;
    if (sq !== undefined) return sq ? `${header}${sep}'***'` : full;
    if (bare !== undefined) return `${header}${sep}***`;
    return full;
  });
  out = out.replace(AUTH_HEADER_RE, (_, header, sep, scheme, dq, sq) => {
    if (dq !== undefined) return `${header}${sep}${scheme ? `${scheme} ` : ""}"***"`;
    if (sq !== undefined) return `${header}${sep}${scheme ? `${scheme} ` : ""}'***'`;
    return `${header}${sep}${scheme ? `${scheme} ` : ""}***`;
  });
  out = out.replace(KEY_HEADER_RE, (_, header, sep, dq, sq) => {
    if (dq !== undefined) return `${header}${sep}"***"`;
    if (sq !== undefined) return `${header}${sep}'***'`;
    return `${header}${sep}***`;
  });

  // 2. URL 凭据与敏感 Query 参数
  out = out.replace(URL_CREDENTIALS_RE, (_, proto, _user, pass) => {
    return pass !== undefined ? `${proto}***:***@` : `${proto}***@`;
  });
  out = out.replace(SENSITIVE_QUERY_RE, "$1***");

  // 3. 结构化 JSON（含转义 JSON）敏感字段
  out = out.replace(JSON_SECRET_RE, (full, prefix, val, suffix) => {
    return val ? `${prefix}***${suffix}` : full;
  });
  out = out.replace(ESCAPED_JSON_SECRET_RE, (full, prefix, val, suffix) => {
    return val ? `${prefix}***${suffix}` : full;
  });

  // 4. 常规 key=value 形式
  out = out.replace(KV_SECRET_RE, (full, lead, keyEq, dqVal, sqVal, bareVal) => {
    if (dqVal !== undefined) return dqVal ? `${lead}${keyEq}"***"` : full;
    if (sqVal !== undefined) return sqVal ? `${lead}${keyEq}'***'` : full;
    if (bareVal !== undefined) return `${lead}${keyEq}***`;
    return full;
  });

  // 5. 自定义明文密钥精确遮罩（需在前缀正则改写 sk-/AIza/JWT 之前执行，防止尾段泄露）
  if (Array.isArray(extraSecrets) && extraSecrets.length > 0) {
    const normalized = extraSecrets
      .filter((s) => typeof s === "string" && s.trim().length >= 4)
      .map((s) => s.trim())
      .sort((a, b) => b.length - a.length);

    for (const secret of normalized) {
      if (out.includes(secret)) {
        out = out.split(secret).join("***");
      }
    }
  }

  // 6. 独立令牌与密钥模式（Bearer / sk- / AIza / JWT）
  out = out.replace(JWT_TOKEN_RE, "eyJ***.***.***");
  out = out.replace(BEARER_TOKEN_RE, "$1***");
  out = out.replace(SK_TOKEN_RE, "sk-***");
  out = out.replace(GOOGLE_KEY_RE, "AIza***");

  return out;
}

/**
 * 解析并脱敏单行日志，提取时间戳、级别与正文。
 * @param {unknown} rawLine
 * @param {number} [index=0]
 * @param {string[]} [extraSecrets=[]]
 */
export function parseLogLine(rawLine, index = 0, extraSecrets = []) {
  const safeIndex = Number.isFinite(Number(index)) ? Number(index) : 0;
  const raw = redactLogLine(rawLine, extraSecrets).replace(/\r?\n$/, "");

  let timestamp = "";
  let rest = raw;

  const bracketTsMatch = raw.match(
    /^\s*\[(\d{4}[-/]\d{2}[-/]\d{2}(?:[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?)\]\s*(.*)$/
  );
  if (bracketTsMatch) {
    timestamp = bracketTsMatch[1];
    rest = bracketTsMatch[2];
  } else {
    const leadingTsMatch = raw.match(
      /^\s*(\d{4}[-/]\d{2}[-/]\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s*(.*)$/
    );
    if (leadingTsMatch) {
      timestamp = leadingTsMatch[1];
      rest = leadingTsMatch[2];
    }
  }

  let level = "unknown";
  let message = rest;

  const jsonLevelMatch = raw.match(
    /"level"\s*:\s*"(fatal|panic|error|err|warn|warning|info|inf|debug|dbg|trace)"/i
  );
  const kvLevelMatch = raw.match(
    /\blevel=(?:"|')?(fatal|panic|error|err|warn|warning|info|inf|debug|dbg|trace)(?:"|')?\b/i
  );
  const bracketLevelMatch = rest.match(
    /^\s*\[(fatal|panic|error|err|warn|warning|info|inf|debug|dbg|trace)\]\s*[:\-]?\s*(.*)$/i
  );
  const anyBracketLevelMatch = rest.match(
    /\[(fatal|panic|error|err|warn|warning|info|inf|debug|dbg|trace)\]/i
  );
  const leadingLevelMatch = rest.match(
    /^\s*(?:[-|]\s*)?(fatal|panic|error|err|warn|warning|info|inf|debug|dbg|trace)\b(?:\s*[:|\-]\s*|\s+)(.*)$/i
  );
  const uppercaseTokenMatch = rest.match(
    /\b(FATAL|PANIC|ERROR|ERR|WARN|WARNING|INFO|DEBUG)\b/
  );

  if (jsonLevelMatch) {
    level = mapLevelToken(jsonLevelMatch[1]);
  } else if (kvLevelMatch) {
    level = mapLevelToken(kvLevelMatch[1]);
  } else if (bracketLevelMatch) {
    level = mapLevelToken(bracketLevelMatch[1]);
    message = bracketLevelMatch[2] || rest;
  } else if (leadingLevelMatch) {
    level = mapLevelToken(leadingLevelMatch[1]);
    message = leadingLevelMatch[2] || rest;
  } else if (anyBracketLevelMatch) {
    level = mapLevelToken(anyBracketLevelMatch[1]);
  } else if (uppercaseTokenMatch) {
    level = mapLevelToken(uppercaseTokenMatch[1]);
  }

  message = redactLogLine(message.trim(), extraSecrets);

  return {
    index: safeIndex,
    timestamp,
    level,
    message,
    raw,
  };
}

/**
 * 按级别、关键词与尾部条数上限过滤日志条目（返回最新匹配 N 条）。
 * @param {Array<{ index?: number, timestamp?: string, level?: string, message?: string, raw?: string }>} [entries=[]]
 * @param {{ level?: string, query?: string, limit?: number }} [opts={}]
 */
export function filterLogEntries(entries = [], opts = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const levelFilter = String(opts?.level || "all").trim().toLowerCase() || "all";
  const query = String(opts?.query || "").trim().toLowerCase();

  const rawLimit = opts?.limit;
  const parsedLimit = Number(rawLimit);
  const limit =
    rawLimit !== undefined &&
    rawLimit !== null &&
    rawLimit !== "" &&
    Number.isFinite(parsedLimit)
      ? Math.min(500, Math.max(1, Math.round(parsedLimit)))
      : 200;

  const filtered = list.filter((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const entryLevel = String(entry.level || "unknown").toLowerCase();
    if (levelFilter !== "all" && entryLevel !== levelFilter) {
      return false;
    }
    if (query) {
      const rawText = String(entry.raw || "").toLowerCase();
      const msgText = String(entry.message || "").toLowerCase();
      if (!rawText.includes(query) && !msgText.includes(query)) {
        return false;
      }
    }
    return true;
  });

  if (filtered.length > limit) {
    return filtered.slice(-limit);
  }
  return filtered;
}
