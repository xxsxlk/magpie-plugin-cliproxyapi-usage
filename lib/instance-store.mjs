/**
 * 多 CLIProxyAPI 实例凭据存储（独立 JSON 文件，原子写入防止损坏）。
 * 不依赖 Magpie Provider auth，与原生提供商配置完全解耦。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeApiVersion, normalizeBaseUrl, parseInstanceFromAuth } from "./config.mjs";

/**
 * 推断 Magpie 配置根目录（优先环境变量，其次标准 ~/.config/magpie）。
 */
export function resolveMagpieConfigDir(overrideDir = "") {
  if (overrideDir) return overrideDir;
  if (process.env.MAGPIE_CONFIG_DIR) return process.env.MAGPIE_CONFIG_DIR;
  return path.join(os.homedir(), ".config", "magpie");
}

/**
 * 安全读取 JSON 文件，不存在或解析失败返回 fallback。
 */
function safeReadJson(filePath, fallback) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * 原子写入 JSON 文件（先写临时文件再 rename，防止半写损坏）。
 */
function atomicWriteJson(filePath, value) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
}

export class InstanceStore {
  /**
   * @param {{
   *   configDir?: string,
   *   storeFile?: string
   * }} [opts]
   */
  constructor(opts = {}) {
    this.configDir = resolveMagpieConfigDir(opts.configDir);
    this.storeFile =
      opts.storeFile ?? path.join(this.configDir, "cliproxyapi-usage-instances.json");
  }

  /**
   * 返回全部已保存的 CLIProxyAPI 实例列表。
   */
  list() {
    const data = safeReadJson(this.storeFile, { instances: [] });
    const list = Array.isArray(data?.instances) ? data.instances : [];
    const out = [];
    for (const item of list) {
      try {
        const parsed = parseInstanceFromAuth(item, item?.id);
        if (parsed) out.push({ ...parsed, source: "plugin-store" });
      } catch {
        // 忽略损坏条目
      }
    }
    return out;
  }

  /**
   * 按 ID 查找实例；若 id 为空则返回第一个实例。
   * @param {string} [id]
   */
  get(id) {
    const all = this.list();
    if (!all.length) return null;
    if (!id) return all[0];
    return all.find((x) => x.id === id) || null;
  }

  /**
   * 新增或更新实例。
   * @param {{ id?: string, label?: string, baseUrl: string, managementKey?: string, apiVersion?: string, keepExistingKey?: boolean }} input
   */
  upsert(input) {
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const apiVersion = normalizeApiVersion(input.apiVersion);
    const host = new URL(baseUrl).host;
    const trimmedId =
      input.id !== undefined && input.id !== null ? String(input.id).trim() : "";
    const id = trimmedId || `inst:${host}`;
    const rawLabel =
      input.label !== undefined && input.label !== null ? String(input.label).trim() : "";
    const label = rawLabel || host;

    const current = this.list();
    let managementKey = String(input.managementKey || "").trim();
    if (!managementKey && trimmedId && input.keepExistingKey === true) {
      const existing = current.find((x) => x.id === trimmedId);
      if (existing?.managementKey) {
        managementKey = existing.managementKey;
      }
    }
    if (!managementKey) {
      throw new Error("Management Key 不能为空");
    }

    const next = current
      .filter((x) => x.id !== id)
      .map(({ id: xId, label: xLabel, baseUrl: xUrl, managementKey: xKey, apiVersion: xVer }) => ({
        id: xId,
        label: xLabel,
        baseUrl: xUrl,
        managementKey: xKey,
        apiVersion: xVer,
      }));
    const record = { id, label, baseUrl, managementKey, apiVersion };
    next.push(record);
    atomicWriteJson(this.storeFile, { instances: next });
    return { ...record, source: "plugin-store" };
  }

  /**
   * 删除指定实例。
   * @param {string} id
   */
  remove(id) {
    const current = this.list();
    const next = current
      .filter((x) => x.id !== id)
      .map(({ id: xId, label: xLabel, baseUrl: xUrl, managementKey: xKey, apiVersion: xVer }) => ({
        id: xId,
        label: xLabel,
        baseUrl: xUrl,
        managementKey: xKey,
        apiVersion: xVer,
      }));
    const removed = next.length !== current.length;
    if (removed) {
      atomicWriteJson(this.storeFile, { instances: next });
    }
    return removed;
  }
}
