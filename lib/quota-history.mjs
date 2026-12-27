/**
 * 本地额度历史记录与消耗速率/耗尽时间预测。
 *
 * 预测算法设计（抗整数阶跃噪声 + 防短时突发误报）：
 * 1. 自动识别窗口重置周期（used 回落 > 10% 时仅保留当前周期采样）；
 * 2. 指数时间衰减加权最小二乘回归（EWLS）：对近期样本赋予更高权重，平滑单次 1% 量化跳变；
 * 3. 周期平均先验收缩（Bayesian Shrinkage）：当已知窗口总时长与重置时间时，
 *    将近期 EWLS 速率与整个周期已发生的平均速率按采样跨度平滑融合，避免短时间突发把 7d 窗口预测失真；
 * 4. 置信度分级（low / medium / high）：采样跨度不足或变化过小时标记 low，不输出误导性耗尽预警。
 */

import fs from "node:fs";
import path from "node:path";
import { resolveMagpieConfigDir } from "./instance-store.mjs";

const MAX_POINTS_PER_WINDOW = 64;
const RESET_DROP_THRESHOLD = 10;
const MIN_SPAN_HOURS = 0.5; // 至少 30 分钟采样跨度
const MIN_DELTA_USED = 2; // 至少 2% 消耗变化（过滤 1% 整数阶跃噪声）
const HIGH_CONF_SPAN_HOURS = 2;
const HIGH_CONF_POINTS = 4;
const HIGH_CONF_DELTA_USED = 3;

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
 * 指数时间衰减加权最小二乘（EWLS）计算消耗斜率（%/小时）。
 * @param {Array<{ t: number, used: number }>} cycle
 * @param {number} halfLifeHours
 * @returns {number}
 */
function weightedLinearSlopePerHour(cycle, halfLifeHours) {
  const lastT = cycle[cycle.length - 1].t;
  const decay = Math.LN2 / Math.max(0.25, halfLifeHours);

  let sumW = 0;
  let sumWX = 0;
  let sumWY = 0;
  for (const pt of cycle) {
    const x = (pt.t - cycle[0].t) / 3_600_000;
    const ageH = Math.max(0, (lastT - pt.t) / 3_600_000);
    const w = Math.exp(-decay * ageH);
    sumW += w;
    sumWX += w * x;
    sumWY += w * pt.used;
  }
  if (sumW <= 0) return 0;

  const meanX = sumWX / sumW;
  const meanY = sumWY / sumW;
  let num = 0;
  let den = 0;
  for (const pt of cycle) {
    const x = (pt.t - cycle[0].t) / 3_600_000;
    const ageH = Math.max(0, (lastT - pt.t) / 3_600_000);
    const w = Math.exp(-decay * ageH);
    const dx = x - meanX;
    num += w * dx * (pt.used - meanY);
    den += w * dx * dx;
  }
  if (den <= 1e-9) return 0;
  return Math.max(0, num / den);
}

/**
 * 纯函数：根据同一窗口的历史采样点估算消耗速率、耗尽时间与置信度。
 * @param {Array<{ t: number, used: number }>} points 按时间升序排列
 * @param {string} [resetsAt] ISO 重置时间
 * @param {number} [nowMs] 当前时间戳（便于单测注入）
 * @param {{ windowSecs?: number }} [opts] 可选窗口总时长（秒），用于周期平均先验收缩
 */
export function estimateBurnRate(points, resetsAt = "", nowMs = Date.now(), opts = {}) {
  if (!Array.isArray(points) || points.length < 2) {
    return {
      ratePerHour: null,
      depletesInSecs: null,
      willSurviveReset: null,
      confidence: "low",
      points: Array.isArray(points) ? points.slice(-16) : [],
    };
  }

  // 从最后一个点往前找当前周期起点（遇到 used 明显回落说明跨过重置周期）
  let cycleStart = 0;
  for (let i = points.length - 1; i > 0; i--) {
    if (points[i - 1].used - points[i].used > RESET_DROP_THRESHOLD) {
      cycleStart = i;
      break;
    }
  }

  const cycle = points.slice(cycleStart);
  if (cycle.length < 2) {
    return {
      ratePerHour: null,
      depletesInSecs: null,
      willSurviveReset: null,
      confidence: "low",
      points: cycle.slice(-16),
    };
  }

  const first = cycle[0];
  const last = cycle[cycle.length - 1];
  const dtHours = (last.t - first.t) / 3_600_000;
  const dUsed = last.used - first.used;

  // 若无消耗增长，趋势平稳
  if (dtHours <= 1 / 60 || dUsed <= 0) {
    return {
      ratePerHour: 0,
      depletesInSecs: null,
      willSurviveReset: true,
      confidence: dtHours >= MIN_SPAN_HOURS ? "medium" : "low",
      points: cycle.slice(-16),
    };
  }

  const windowSecs = Number(opts?.windowSecs) || 0;
  const isLongWindow = windowSecs >= 86400;
  const halfLifeHours = isLongWindow ? 12 : 1.5;

  // 样本量、跨度或增量不足时，不输出易失真的耗尽预测
  const hasMinSamples =
    cycle.length >= 3 && dtHours >= MIN_SPAN_HOURS && dUsed >= MIN_DELTA_USED;

  // 1) EWLS 近期加权斜率
  const ewlsSlope = weightedLinearSlopePerHour(cycle, halfLifeHours);

  // 2) 若已知窗口总时长与重置时间，计算周期平均先验速率并做平滑收缩
  let blendedRate = ewlsSlope;
  if (windowSecs > 0 && resetsAt) {
    const resetMs = Date.parse(resetsAt);
    if (Number.isFinite(resetMs)) {
      const cycleStartMs = resetMs - windowSecs * 1000;
      const elapsedHours = (nowMs - cycleStartMs) / 3_600_000;
      if (elapsedHours >= 0.5 && last.used > 0) {
        const cycleAvgRate = last.used / elapsedHours;
        const shrinkScale = isLongWindow ? 6 : 1.5;
        const alpha = Math.min(0.85, dtHours / (dtHours + shrinkScale));
        blendedRate = alpha * ewlsSlope + (1 - alpha) * cycleAvgRate;
      }
    }
  }

  const ratePerHour = Math.round(blendedRate * 10) / 10;

  if (!hasMinSamples) {
    return {
      ratePerHour: dtHours >= MIN_SPAN_HOURS ? ratePerHour : null,
      depletesInSecs: null,
      willSurviveReset: null,
      confidence: "low",
      points: cycle.slice(-16),
    };
  }

  const remaining = Math.max(0, 100 - last.used);
  const depletesInSecs =
    ratePerHour > 0 ? Math.round((remaining / ratePerHour) * 3600) : null;

  let willSurviveReset = null;
  if (resetsAt && depletesInSecs !== null) {
    const resetMs = Date.parse(resetsAt);
    if (Number.isFinite(resetMs)) {
      const secsToReset = Math.max(0, Math.round((resetMs - nowMs) / 1000));
      willSurviveReset = depletesInSecs >= secsToReset;
    }
  }

  const confidence =
    cycle.length >= HIGH_CONF_POINTS &&
    dtHours >= HIGH_CONF_SPAN_HOURS &&
    dUsed >= HIGH_CONF_DELTA_USED
      ? "high"
      : "medium";

  return {
    ratePerHour,
    depletesInSecs,
    willSurviveReset,
    confidence,
    points: cycle.slice(-16),
  };
}

export class QuotaHistoryStore {
  /**
   * @param {{ configDir?: string, historyFile?: string }} [opts]
   */
  constructor(opts = {}) {
    this.configDir = resolveMagpieConfigDir(opts.configDir);
    this.historyFile =
      opts.historyFile ?? path.join(this.configDir, "cliproxyapi-usage-history.json");
  }

  /**
   * 记录一次快照中的全部窗口采样点，并返回带有 trend 字段增强后的 accounts。
   * @param {string} instanceId
   * @param {Array<any>} accounts
   * @param {number} [nowMs]
   */
  recordAndEnrich(instanceId, accounts, nowMs = Date.now()) {
    const data = safeReadJson(this.historyFile, { instances: {} });
    data.instances ??= {};
    data.instances[instanceId] ??= {};
    const instBucket = data.instances[instanceId];

    let changed = false;
    const enriched = accounts.map((acc) => {
      if (!Array.isArray(acc.windows) || acc.windows.length === 0) return acc;
      const accKey = acc.name || acc.id;
      instBucket[accKey] ??= {};

      const nextWindows = acc.windows.map((w) => {
        const winKey = w.name || w.model || "default";
        const list = Array.isArray(instBucket[accKey][winKey])
          ? instBucket[accKey][winKey]
          : [];
        const used = Number(w.used);

        if (Number.isFinite(used)) {
          const prev = list[list.length - 1];
          // 至少间隔 30 秒或数值变化时才追加新采样点，避免频繁刷新刷屏
          if (!prev || nowMs - prev.t >= 30_000 || Math.abs(prev.used - used) >= 0.5) {
            list.push({ t: nowMs, used });
            if (list.length > MAX_POINTS_PER_WINDOW) {
              list.splice(0, list.length - MAX_POINTS_PER_WINDOW);
            }
            instBucket[accKey][winKey] = list;
            changed = true;
          }
        }

        const trend = estimateBurnRate(list, w.resetsAt, nowMs, {
          windowSecs: w.windowSecs,
        });
        return { ...w, trend };
      });

      return { ...acc, windows: nextWindows };
    });

    if (changed) {
      try {
        atomicWriteJson(this.historyFile, data);
      } catch {
        // 历史写入失败不影响主流程展示
      }
    }

    return enriched;
  }

  /**
   * 读取持久化历史采样数据；传入 instanceId 时仅返回该实例，留空返回全部实例。
   * @param {string} [instanceId]
   */
  getHistory(instanceId = "") {
    const data = safeReadJson(this.historyFile, { instances: {} });
    const all = data?.instances && typeof data.instances === "object" ? data.instances : {};
    if (!instanceId) {
      return { instances: all };
    }
    const bucket = all[instanceId];
    return {
      instances: bucket ? { [instanceId]: bucket } : {},
    };
  }
}
