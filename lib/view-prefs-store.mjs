/**
 * 插件视图偏好设置存储（排序方式、风险筛选、自动刷新间隔）。
 * 独立文件持久化，与 cliproxyapi-usage-prefs.json 完全隔离。
 */

import fs from "node:fs";
import path from "node:path";
import { resolveMagpieConfigDir } from "./instance-store.mjs";

const ALLOWED_SORT_BY = [
  "priority",
  "remaining-asc",
  "remaining-desc",
  "burn-desc",
  "name-asc",
];

const ALLOWED_AUTO_REFRESH_SEC = [0, 30, 60, 300];

export const DEFAULT_VIEW_PREFS = {
  sortBy: "priority",
  onlyAlerts: false,
  autoRefreshSec: 0,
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
 * 规范化视图偏好设置对象。
 * @param {any} raw
 * @returns {{ sortBy: "priority" | "remaining-asc" | "remaining-desc" | "burn-desc" | "name-asc", onlyAlerts: boolean, autoRefreshSec: number }}
 */
export function normalizeViewPrefs(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};

  const rawSort = typeof src.sortBy === "string" ? src.sortBy.trim() : "";
  const sortBy = /** @type {"priority" | "remaining-asc" | "remaining-desc" | "burn-desc" | "name-asc"} */ (
    ALLOWED_SORT_BY.includes(rawSort) ? rawSort : DEFAULT_VIEW_PREFS.sortBy
  );

  const onlyAlerts =
    typeof src.onlyAlerts === "boolean" ? src.onlyAlerts : DEFAULT_VIEW_PREFS.onlyAlerts;

  const hasNumericInput =
    typeof src.autoRefreshSec === "number" ||
    (typeof src.autoRefreshSec === "string" && src.autoRefreshSec.trim() !== "");
  const sec = hasNumericInput ? Number(src.autoRefreshSec) : NaN;
  const autoRefreshSec =
    Number.isFinite(sec) && ALLOWED_AUTO_REFRESH_SEC.includes(sec)
      ? sec
      : DEFAULT_VIEW_PREFS.autoRefreshSec;

  return { sortBy, onlyAlerts, autoRefreshSec };
}

export class ViewPrefsStore {
  /**
   * @param {{ configDir?: string, prefsFile?: string, viewPrefsFile?: string }} [opts]
   */
  constructor(opts = {}) {
    this.configDir = resolveMagpieConfigDir(opts.configDir);
    this.viewPrefsFile =
      opts.viewPrefsFile ??
      opts.prefsFile ??
      path.join(this.configDir, "cliproxyapi-usage-view-prefs.json");
  }

  get() {
    return normalizeViewPrefs(safeReadJson(this.viewPrefsFile, DEFAULT_VIEW_PREFS));
  }

  /**
   * 局部更新视图偏好设置并返回最新完整对象。
   * @param {{ sortBy?: string, onlyAlerts?: boolean, autoRefreshSec?: number }} [patch]
   */
  update(patch = {}) {
    const p = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    const cur = this.get();
    const next = {
      sortBy: p.sortBy !== undefined ? p.sortBy : cur.sortBy,
      onlyAlerts: p.onlyAlerts !== undefined ? p.onlyAlerts : cur.onlyAlerts,
      autoRefreshSec: p.autoRefreshSec !== undefined ? p.autoRefreshSec : cur.autoRefreshSec,
    };

    const normalized = normalizeViewPrefs(next);
    atomicWriteJson(this.viewPrefsFile, normalized);
    return normalized;
  }
}
