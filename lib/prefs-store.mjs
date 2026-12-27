/**
 * 插件本地偏好设置存储（告警阈值、账号自定义备注别名）。
 * 完全本地持久化，不修改 CLIProxyAPI 服务端任何配置。
 */

import fs from "node:fs";
import path from "node:path";
import { resolveMagpieConfigDir } from "./instance-store.mjs";

export const DEFAULT_PREFS = {
  lowQuotaThreshold: 20,
  pinLowQuota: true,
  requestTimeoutSec: 20,
  requestRetries: 1,
  aliases: {},
};

function safeReadJson(filePath, fallback) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function atomicWriteJson(filePath, value) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmp, filePath);
}

/**
 * 规范化偏好设置对象。
 * @param {any} raw
 */
export function normalizePrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const threshold = Number(src.lowQuotaThreshold);
  const lowQuotaThreshold =
    Number.isFinite(threshold) && threshold >= 1 && threshold <= 99
      ? Math.round(threshold)
      : DEFAULT_PREFS.lowQuotaThreshold;
  const pinLowQuota =
    typeof src.pinLowQuota === "boolean" ? src.pinLowQuota : DEFAULT_PREFS.pinLowQuota;
  const rawTimeout = Number(src.requestTimeoutSec);
  const requestTimeoutSec =
    Number.isFinite(rawTimeout) && rawTimeout >= 5 && rawTimeout <= 120
      ? Math.round(rawTimeout)
      : DEFAULT_PREFS.requestTimeoutSec;
  const rawRetries = Number(src.requestRetries);
  const requestRetries =
    Number.isFinite(rawRetries) && rawRetries >= 0 && rawRetries <= 5
      ? Math.round(rawRetries)
      : DEFAULT_PREFS.requestRetries;

  /** @type {Record<string, string>} */
  const aliases = {};
  if (src.aliases && typeof src.aliases === "object" && !Array.isArray(src.aliases)) {
    for (const [k, v] of Object.entries(src.aliases)) {
      const key = String(k || "").trim();
      const val = String(v || "").trim().slice(0, 60);
      if (key && val) aliases[key] = val;
    }
  }

  return { lowQuotaThreshold, pinLowQuota, requestTimeoutSec, requestRetries, aliases };
}

export class PrefsStore {
  /**
   * @param {{ configDir?: string, prefsFile?: string }} [opts]
   */
  constructor(opts = {}) {
    this.configDir = resolveMagpieConfigDir(opts.configDir);
    this.prefsFile =
      opts.prefsFile ?? path.join(this.configDir, "cliproxyapi-usage-prefs.json");
  }

  get() {
    return normalizePrefs(safeReadJson(this.prefsFile, DEFAULT_PREFS));
  }

  /**
   * 局部更新偏好设置并返回最新完整对象。
   * @param {{ lowQuotaThreshold?: number, pinLowQuota?: boolean, aliasKey?: string, aliasValue?: string }} patch
   */
  update(patch = {}) {
    const cur = this.get();
    const next = {
      lowQuotaThreshold:
        patch.lowQuotaThreshold !== undefined
          ? patch.lowQuotaThreshold
          : cur.lowQuotaThreshold,
      pinLowQuota:
        patch.pinLowQuota !== undefined ? patch.pinLowQuota : cur.pinLowQuota,
      requestTimeoutSec:
        patch.requestTimeoutSec !== undefined
          ? patch.requestTimeoutSec
          : cur.requestTimeoutSec,
      requestRetries:
        patch.requestRetries !== undefined
          ? patch.requestRetries
          : cur.requestRetries,
      aliases: { ...cur.aliases },
    };

    if (typeof patch.aliasKey === "string" && patch.aliasKey.trim()) {
      const k = patch.aliasKey.trim();
      const v = String(patch.aliasValue ?? "").trim().slice(0, 60);
      if (v) next.aliases[k] = v;
      else delete next.aliases[k];
    }

    const normalized = normalizePrefs(next);
    atomicWriteJson(this.prefsFile, normalized);
    return normalized;
  }
}
