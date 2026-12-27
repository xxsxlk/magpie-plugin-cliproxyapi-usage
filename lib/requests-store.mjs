/**
 * 本地请求流水持久化缓冲仓库。
 * 由于 CLIProxyAPI 的 /management/usage-queue 为内存 FIFO 消费队列（读取即弹出，默认仅保留 60 秒），
 * 每次手动拉取的新记录会在此去重合并并持久化（单实例保留最近 MAX_RECORDS 条），避免二次刷新丢失。
 */

import fs from "node:fs";
import path from "node:path";
import { resolveMagpieConfigDir } from "./instance-store.mjs";

const MAX_RECORDS_PER_INSTANCE = 500;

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

function recordFingerprint(r) {
  if (!r || typeof r !== "object") return "";
  if (r.requestId) return `rid:${r.requestId}`;
  return [
    r.timestamp || "",
    r.model || "",
    r.authIndex ?? "",
    r.source || "",
    r.latencyMs ?? 0,
    r.totalTokens ?? 0,
    r.failed ? "1" : "0",
  ].join("|");
}

export class RequestsStore {
  /**
   * @param {{ configDir?: string, requestsFile?: string }} [opts]
   */
  constructor(opts = {}) {
    this.configDir = resolveMagpieConfigDir(opts.configDir);
    this.requestsFile =
      opts.requestsFile ?? path.join(this.configDir, "cliproxyapi-usage-requests.json");
  }

  /**
   * 读取指定实例已缓存的流水列表（按时间倒序）。
   * @param {string} instanceId
   */
  list(instanceId) {
    const data = safeReadJson(this.requestsFile, { instances: {} });
    const arr = data?.instances?.[instanceId];
    return Array.isArray(arr) ? arr : [];
  }

  /**
   * 将本次从 usage-queue 弹出的新记录与本地历史合并去重并持久化，返回最新完整列表（时间倒序）。
   * @param {string} instanceId
   * @param {Array<Record<string, any>>} incoming
   */
  mergeAndList(instanceId, incoming = []) {
    const data = safeReadJson(this.requestsFile, { instances: {} });
    data.instances ??= {};
    const existing = Array.isArray(data.instances[instanceId]) ? data.instances[instanceId] : [];
    const seen = new Set(existing.map(recordFingerprint));

    let added = 0;
    const merged = [...existing];
    for (const item of Array.isArray(incoming) ? incoming : []) {
      const fp = recordFingerprint(item);
      if (!fp || seen.has(fp)) continue;
      seen.add(fp);
      merged.push(item);
      added += 1;
    }

    // 按时间戳倒序排列，保留最新 MAX_RECORDS_PER_INSTANCE 条
    merged.sort((a, b) => {
      const ta = Date.parse(a?.timestamp || "") || 0;
      const tb = Date.parse(b?.timestamp || "") || 0;
      return tb - ta;
    });
    const trimmed = merged.slice(0, MAX_RECORDS_PER_INSTANCE);

    if (added > 0) {
      data.instances[instanceId] = trimmed;
      try {
        atomicWriteJson(this.requestsFile, data);
      } catch {
        // 写入失败不影响内存返回
      }
    }

    return { items: trimmed, added };
  }

  /**
   * 清空指定实例的本地流水缓存。
   * @param {string} instanceId
   */
  clear(instanceId) {
    const data = safeReadJson(this.requestsFile, { instances: {} });
    if (data?.instances && instanceId in data.instances) {
      delete data.instances[instanceId];
      atomicWriteJson(this.requestsFile, data);
    }
  }
}
