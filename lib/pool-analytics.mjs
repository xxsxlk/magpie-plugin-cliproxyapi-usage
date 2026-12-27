/**
 * 渠道池容量分析、预警判定与账号智能排序纯函数模块。
 * 零 Node 内置模块依赖，可在服务端与浏览器端无差别复用。
 */

const FAMILY_PRIORITY_ORDER = ["codex", "claude", "antigravity", "gemini-cli", "other"];

/**
 * 将低额度告警阈值钳位到 [1, 99]，非法输入回退默认值 20。
 * @param {unknown} lowQuotaThreshold
 * @returns {number}
 */
function clampThreshold(lowQuotaThreshold = 20) {
  if (
    lowQuotaThreshold === null ||
    lowQuotaThreshold === undefined ||
    lowQuotaThreshold === ""
  ) {
    return 20;
  }
  const n = Number(lowQuotaThreshold);
  if (!Number.isFinite(n)) return 20;
  return Math.min(99, Math.max(1, n));
}

/**
 * 提取单个额度窗口的剩余百分比（钳位到 [0, 100]）。
 * 兼容 remainingPct、remaining 与 used 三种字段形式。
 * @param {any} w
 * @returns {number | null}
 */
function extractWindowRemaining(w) {
  if (!w || typeof w !== "object") return null;

  if (w.remainingPct !== undefined && w.remainingPct !== null && w.remainingPct !== "") {
    const n = Number(w.remainingPct);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
  }

  if (w.remaining !== undefined && w.remaining !== null && w.remaining !== "") {
    const n = Number(w.remaining);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
  }

  if (w.used !== undefined && w.used !== null && w.used !== "") {
    const n = Number(w.used);
    if (!Number.isFinite(n)) return null;
    const rem = Math.max(0, Math.min(100, 100 - n));
    return Math.round(rem * 10000) / 10000;
  }

  return null;
}

/**
 * 获取账号在所有有效窗口中的最低剩余百分比。
 * @param {any} acc
 * @returns {number | null}
 */
function getAccountMinRemaining(acc) {
  if (!acc || !Array.isArray(acc.windows) || acc.windows.length === 0) {
    return null;
  }
  let min = null;
  for (const w of acc.windows) {
    const rem = extractWindowRemaining(w);
    if (rem === null) continue;
    min = min === null ? rem : Math.min(min, rem);
  }
  return min;
}

/**
 * 判断非禁用账号是否存在“按当前消耗速率将在重置前耗尽”的风险窗口。
 * @param {any} acc
 * @returns {boolean}
 */
function hasFastBurn(acc) {
  return Boolean(
    acc &&
      !acc.disabled &&
      Array.isArray(acc.windows) &&
      acc.windows.some((w) => w?.trend?.willSurviveReset === false)
  );
}

/**
 * 获取非禁用账号在所有窗口中的最大正消耗速率（%/h）。
 * @param {any} acc
 * @returns {number | null}
 */
function getAccountMaxBurnRate(acc) {
  if (!acc || acc.disabled || !Array.isArray(acc.windows) || acc.windows.length === 0) {
    return null;
  }
  let maxRate = null;
  for (const w of acc.windows) {
    const rate = Number(w?.trend?.ratePerHour);
    if (Number.isFinite(rate) && rate > 0) {
      maxRate = maxRate === null ? rate : Math.max(maxRate, rate);
    }
  }
  return maxRate;
}

/**
 * 统一判定账号是否属于需要运维关注的预警/异常账号。
 * @param {any} acc
 * @param {number} [lowQuotaThreshold=20]
 * @returns {boolean}
 */
export function isAttentionAccount(acc, lowQuotaThreshold = 20) {
  if (!acc || typeof acc !== "object" || acc.disabled) return false;
  const threshold = clampThreshold(lowQuotaThreshold);
  const minRemaining = getAccountMinRemaining(acc);
  return (
    Boolean(acc.unavailable) ||
    minRemaining === 0 ||
    (minRemaining !== null && minRemaining <= threshold) ||
    hasFastBurn(acc) ||
    Boolean(acc.probeError)
  );
}

/**
 * 按渠道聚合构建容量矩阵与重置恢复时间线摘要。
 * @param {Array<any>} [accounts=[]]
 * @param {{ lowQuotaThreshold?: number, nowMs?: number }} [opts={}]
 */
export function buildPoolSummary(accounts = [], opts = {}) {
  const list = Array.isArray(accounts) ? accounts : [];
  const threshold = clampThreshold(opts?.lowQuotaThreshold);
  const rawNow = opts?.nowMs;
  const nowMs =
    rawNow !== undefined && rawNow !== null && rawNow !== "" && Number.isFinite(Number(rawNow))
      ? Number(rawNow)
      : Date.now();

  /** @type {Map<string, any>} */
  const groupMap = new Map();

  const alerts = {
    exhaustedCount: 0,
    lowQuotaCount: 0,
    fastBurnCount: 0,
    probeErrorCount: 0,
    totalAttentionCount: 0,
  };

  for (const acc of list) {
    if (!acc || typeof acc !== "object") continue;
    const family = String(acc.family || "other").trim() || "other";

    if (!groupMap.has(family)) {
      groupMap.set(family, {
        family,
        total: 0,
        active: 0,
        healthy: 0,
        lowQuota: 0,
        exhaustedOrUnavailable: 0,
        disabled: 0,
        probeErrors: 0,
        fastBurnCount: 0,
        _windowValues: [],
        _accountMins: [],
        _priorityReset: null,
        _fallbackReset: null,
      });
    }

    const bucket = groupMap.get(family);
    bucket.total += 1;

    const disabled = Boolean(acc.disabled);
    const unavailable = Boolean(acc.unavailable);
    const minRemaining = getAccountMinRemaining(acc);

    if (!disabled && !unavailable) {
      bucket.active += 1;
    }

    let isPriorityForReset = false;
    if (disabled) {
      bucket.disabled += 1;
    } else if (unavailable || minRemaining === 0) {
      bucket.exhaustedOrUnavailable += 1;
      alerts.exhaustedCount += 1;
      isPriorityForReset = true;
    } else if (minRemaining !== null && minRemaining > 0 && minRemaining <= threshold) {
      bucket.lowQuota += 1;
      alerts.lowQuotaCount += 1;
      isPriorityForReset = true;
    } else {
      bucket.healthy += 1;
    }

    if (!disabled) {
      if (acc.probeError) {
        bucket.probeErrors += 1;
        alerts.probeErrorCount += 1;
      }
      if (hasFastBurn(acc)) {
        bucket.fastBurnCount += 1;
        alerts.fastBurnCount += 1;
      }
      if (minRemaining !== null) {
        bucket._accountMins.push(minRemaining);
      }

      if (Array.isArray(acc.windows)) {
        for (const w of acc.windows) {
          const rem = extractWindowRemaining(w);
          if (rem !== null) {
            bucket._windowValues.push(rem);
          }

          const rawReset = w?.resetsAt;
          if (rawReset !== undefined && rawReset !== null && rawReset !== "") {
            const resetMs = Date.parse(String(rawReset));
            if (Number.isFinite(resetMs) && resetMs > nowMs) {
              const candidate = {
                resetMs,
                iso:
                  typeof rawReset === "string"
                    ? rawReset
                    : new Date(resetMs).toISOString(),
              };
              if (isPriorityForReset) {
                if (!bucket._priorityReset || resetMs < bucket._priorityReset.resetMs) {
                  bucket._priorityReset = candidate;
                }
              }
              if (!bucket._fallbackReset || resetMs < bucket._fallbackReset.resetMs) {
                bucket._fallbackReset = candidate;
              }
            }
          }
        }
      }
    }

    if (isAttentionAccount(acc, threshold)) {
      alerts.totalAttentionCount += 1;
    }
  }

  const sortedFamilies = [...groupMap.keys()].sort((a, b) => {
    const ia = FAMILY_PRIORITY_ORDER.indexOf(a);
    const ib = FAMILY_PRIORITY_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  const pools = sortedFamilies.map((fam) => {
    const b = groupMap.get(fam);
    const wVals = b._windowValues;
    const accMins = b._accountMins;
    const avgRemaining = wVals.length
      ? Math.round((wVals.reduce((s, v) => s + v, 0) / wVals.length) * 10) / 10
      : null;
    const minRemaining = wVals.length
      ? Math.round(Math.min(...wVals) * 10) / 10
      : null;
    const maxRemaining = accMins.length
      ? Math.round(Math.max(...accMins) * 10) / 10
      : null;

    const chosenReset = b._priorityReset || b._fallbackReset;
    const nextResetAt = chosenReset ? chosenReset.iso : "";
    const nextResetInSecs = chosenReset
      ? Math.max(0, Math.round((chosenReset.resetMs - nowMs) / 1000))
      : null;

    return {
      family: b.family,
      total: b.total,
      active: b.active,
      healthy: b.healthy,
      lowQuota: b.lowQuota,
      exhaustedOrUnavailable: b.exhaustedOrUnavailable,
      disabled: b.disabled,
      probeErrors: b.probeErrors,
      fastBurnCount: b.fastBurnCount,
      avgRemaining,
      maxRemaining,
      minRemaining,
      nextResetAt,
      nextResetInSecs,
    };
  });

  return { pools, alerts };
}

/**
 * 对账号列表执行非破坏性排序。
 * @param {Array<any>} [accounts=[]]
 * @param {"priority" | "remaining-asc" | "remaining-desc" | "burn-desc" | "name-asc"} [sortBy="priority"]
 * @param {{ lowQuotaThreshold?: number, pinLowQuota?: boolean, displayNameFn?: (acc: any) => string }} [opts={}]
 */
export function sortAccounts(accounts = [], sortBy = "priority", opts = {}) {
  const list = Array.isArray(accounts) ? [...accounts] : [];
  const mode = String(sortBy || "priority");
  const threshold = clampThreshold(opts?.lowQuotaThreshold);
  const pinLowQuota = opts?.pinLowQuota !== false;
  const displayNameFn = typeof opts?.displayNameFn === "function" ? opts.displayNameFn : null;

  if (mode === "remaining-asc" || mode === "remaining-desc") {
    const desc = mode === "remaining-desc";
    return list.sort((a, b) => {
      const ma = getAccountMinRemaining(a);
      const mb = getAccountMinRemaining(b);
      const tierA = a?.disabled ? 2 : ma === null ? 1 : 0;
      const tierB = b?.disabled ? 2 : mb === null ? 1 : 0;
      if (tierA !== tierB) return tierA - tierB;
      if (tierA === 0) {
        return desc ? mb - ma : ma - mb;
      }
      return 0;
    });
  }

  if (mode === "burn-desc") {
    return list.sort((a, b) => {
      const ra = getAccountMaxBurnRate(a);
      const rb = getAccountMaxBurnRate(b);
      const tierA = a?.disabled ? 2 : ra === null ? 1 : 0;
      const tierB = b?.disabled ? 2 : rb === null ? 1 : 0;
      if (tierA !== tierB) return tierA - tierB;
      if (tierA === 0) {
        return rb - ra;
      }
      return 0;
    });
  }

  if (mode === "name-asc") {
    const getName = (acc) =>
      String(
        displayNameFn
          ? displayNameFn(acc)
          : acc?.label || acc?.email || acc?.name || ""
      ).trim();

    return list.sort((a, b) => {
      const na = getName(a);
      const nb = getName(b);
      const la = na.toLowerCase();
      const lb = nb.toLowerCase();
      if (la < lb) return -1;
      if (la > lb) return 1;
      return na.localeCompare(nb);
    });
  }

  // 默认 "priority" 模式：仅在此模式下遵循 pinLowQuota 置顶策略
  if (!pinLowQuota) {
    return list;
  }

  return list.sort((a, b) => {
    const minA = getAccountMinRemaining(a);
    const minB = getAccountMinRemaining(b);

    const rankOf = (acc, min) => {
      if (acc?.disabled) return 2;
      if (acc?.unavailable || (min !== null && min <= threshold)) return 0;
      return 1;
    };

    const ra = rankOf(a, minA);
    const rb = rankOf(b, minB);
    if (ra !== rb) return ra - rb;

    const valA = minA ?? 101;
    const valB = minB ?? 101;
    return valA - valB;
  });
}
