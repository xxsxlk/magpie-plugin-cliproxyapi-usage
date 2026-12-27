/**
 * 导出格式化（CSV / JSON）与按账号维度流量排行聚合工具。
 */

import { detectProviderFamily } from "./providers/quota-probes.mjs";

const UTF8_BOM = "\uFEFF";

/**
 * RFC 4180 CSV 单元格转义。
 * @param {unknown} val
 */
export function escapeCsvCell(val) {
  if (val === null || val === undefined) return "";
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * 将表头与二维行数组序列化为带 UTF-8 BOM 的 CSV 字符串。
 * @param {string[]} headers
 * @param {Array<Array<unknown>>} rows
 */
export function toCsv(headers, rows) {
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(","));
  }
  return `${UTF8_BOM}${lines.join("\r\n")}\r\n`;
}

/**
 * 将单个或多个实例快照导出为 CSV。
 * @param {Array<Record<string, any>> | Record<string, any>} snapshotOrList
 */
export function buildSnapshotCsv(snapshotOrList) {
  const snapshots = Array.isArray(snapshotOrList)
    ? snapshotOrList.filter(Boolean)
    : snapshotOrList
      ? [snapshotOrList]
      : [];

  const headers = [
    "instance_label",
    "instance_url",
    "account_name",
    "account_label",
    "family",
    "status",
    "plan",
    "window_name",
    "remaining_pct",
    "used_pct",
    "resets_at",
    "rate_per_hour",
    "probe_error",
    "fetched_at",
  ];

  const rows = [];
  for (const snap of snapshots) {
    const instLabel = snap.instance?.label || snap.instance?.id || "";
    const instUrl = snap.instance?.baseUrl || "";
    const fetchedAt = snap.fetchedAt || "";
    const accounts = Array.isArray(snap.accounts) ? snap.accounts : [];

    for (const acc of accounts) {
      const status = acc.disabled ? "disabled" : acc.unavailable ? "unavailable" : "active";
      const windows = Array.isArray(acc.windows) ? acc.windows : [];
      if (windows.length === 0) {
        rows.push([
          instLabel,
          instUrl,
          acc.name || "",
          acc.label || "",
          acc.family || "",
          status,
          acc.plan || "",
          "",
          "",
          "",
          "",
          "",
          acc.probeError || acc.statusMessage || "",
          fetchedAt,
        ]);
      } else {
        for (const w of windows) {
          const used = Number.isFinite(Number(w.used)) ? Number(w.used) : "";
          const remaining =
            w.remaining !== undefined && w.remaining !== null && Number.isFinite(Number(w.remaining))
              ? Number(w.remaining)
              : used !== ""
                ? Math.round((100 - Number(used)) * 10) / 10
                : "";
          rows.push([
            instLabel,
            instUrl,
            acc.name || "",
            acc.label || "",
            acc.family || "",
            status,
            acc.plan || "",
            w.name || "",
            remaining,
            used,
            w.resetsAt || "",
            w.trend?.ratePerHour ?? "",
            acc.probeError || "",
            fetchedAt,
          ]);
        }
      }
    }
  }

  return toCsv(headers, rows);
}

/**
 * 将请求流水列表导出为 CSV。
 * @param {Array<Record<string, any>>} items
 */
export function buildRequestsCsv(items) {
  const list = Array.isArray(items) ? items : [];
  const headers = [
    "instance_label",
    "timestamp",
    "model",
    "provider",
    "source",
    "auth_index",
    "latency_ms",
    "input_tokens",
    "output_tokens",
    "cached_tokens",
    "total_tokens",
    "status",
    "endpoint",
  ];

  const rows = list.map((r) => [
    r.instanceLabel || "",
    r.timestamp || "",
    r.model || "",
    r.provider || "",
    r.source || "",
    r.authIndex !== undefined && r.authIndex !== null ? String(r.authIndex) : "",
    r.latencyMs ?? 0,
    r.inputTokens ?? 0,
    r.outputTokens ?? 0,
    r.cachedTokens ?? 0,
    r.totalTokens ?? 0,
    r.failed ? "failed" : "success",
    r.endpoint || "",
  ]);

  return toCsv(headers, rows);
}

/**
 * 将本地额度历史采样数据导出为 CSV。
 * @param {{ instances?: Record<string, Record<string, Record<string, Array<{ t: number, used: number }>>>> }} historyData
 */
export function buildHistoryCsv(historyData) {
  const headers = [
    "instance_id",
    "account_name",
    "window_name",
    "timestamp",
    "used_pct",
    "remaining_pct",
  ];

  const rows = [];
  const instances = historyData?.instances && typeof historyData.instances === "object"
    ? historyData.instances
    : {};

  for (const [instId, accMap] of Object.entries(instances)) {
    if (!accMap || typeof accMap !== "object") continue;
    for (const [accName, winMap] of Object.entries(accMap)) {
      if (!winMap || typeof winMap !== "object") continue;
      for (const [winName, points] of Object.entries(winMap)) {
        if (!Array.isArray(points)) continue;
        for (const pt of points) {
          const used = Number(pt?.used);
          const remaining = Number.isFinite(used) ? Math.round((100 - used) * 10) / 10 : "";
          const ts = Number.isFinite(Number(pt?.t)) ? new Date(Number(pt.t)).toISOString() : "";
          rows.push([instId, accName, winName, ts, Number.isFinite(used) ? used : "", remaining]);
        }
      }
    }
  }

  return toCsv(headers, rows);
}

/**
 * 按账号维度（authIndex / source）聚合请求流水，生成流量与失败率排行。
 * @param {Array<Record<string, any>>} items
 * @param {Array<Record<string, any>>} [accounts] 可选的账号元数据列表，用于反查可读名称与渠道
 */
export function buildAccountTrafficRanking(items, accounts = []) {
  const list = Array.isArray(items) ? items : [];
  const accList = Array.isArray(accounts) ? accounts : [];

  /** @type {Map<string, any>} */
  const byAuthIndex = new Map();
  /** @type {Map<string, any>} */
  const bySource = new Map();
  for (const acc of accList) {
    if (acc?.authIndex !== undefined && acc?.authIndex !== null && String(acc.authIndex).trim() !== "") {
      byAuthIndex.set(String(acc.authIndex).trim(), acc);
    }
    if (acc?.email) bySource.set(String(acc.email).toLowerCase(), acc);
    if (acc?.name) bySource.set(String(acc.name).toLowerCase(), acc);
    if (acc?.label) bySource.set(String(acc.label).toLowerCase(), acc);
  }

  /** @type {Map<string, any>} */
  const buckets = new Map();

  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const authIndex =
      r.authIndex !== undefined && r.authIndex !== null ? String(r.authIndex).trim() : "";
    const source = String(r.source || "").trim();
    const matched =
      (authIndex !== "" && byAuthIndex.get(authIndex)) ||
      (source && bySource.get(source.toLowerCase())) ||
      null;

    const key = matched
      ? `acc:${matched.name}`
      : authIndex !== ""
        ? `idx:${authIndex}`
        : source
          ? `src:${source}`
          : "unknown";

    let row = buckets.get(key);
    if (!row) {
      const resolvedFamily =
        matched?.family ||
        (matched ? detectProviderFamily(matched) : "") ||
        (r.provider ? detectProviderFamily({ provider: r.provider }) : "") ||
        "other";
      row = {
        key,
        authIndex: authIndex !== "" ? authIndex : (matched?.authIndex !== undefined && matched?.authIndex !== null ? String(matched.authIndex) : ""),
        accountName: matched?.name || "",
        label: matched?.label || source || (authIndex !== "" ? `#${authIndex}` : "未知账号"),
        family: resolvedFamily,
        requests: 0,
        successCount: 0,
        failures: 0,
        totalTokens: 0,
        cachedTokens: 0,
        totalLatencyMs: 0,
        latencyCount: 0,
      };
      buckets.set(key, row);
    }

    row.requests += 1;
    if (r.failed) row.failures += 1;
    else row.successCount += 1;
    row.totalTokens += Number(r.totalTokens) || 0;
    row.cachedTokens += Number(r.cachedTokens) || 0;
    const lat = Number(r.latencyMs) || 0;
    if (lat > 0) {
      row.totalLatencyMs += lat;
      row.latencyCount += 1;
    }
  }

  return Array.from(buckets.values())
    .map((row) => ({
      key: row.key,
      authIndex: row.authIndex,
      accountName: row.accountName,
      label: row.label,
      family: row.family,
      requests: row.requests,
      successCount: row.successCount,
      failures: row.failures,
      failureRate:
        row.requests > 0 ? Math.round((row.failures / row.requests) * 1000) / 10 : 0,
      totalTokens: row.totalTokens,
      cachedTokens: row.cachedTokens,
      avgLatencyMs:
        row.latencyCount > 0 ? Math.round(row.totalLatencyMs / row.latencyCount) : 0,
    }))
    .sort((a, b) => b.requests - a.requests || b.totalTokens - a.totalTokens);
}
