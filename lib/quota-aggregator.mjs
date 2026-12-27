/**
 * CLIProxyAPI 额度聚合器。
 * - 支持并发上限控制与内存 TTL 缓存
 * - 汇总 auth-files 账号实时额度、状态与本地 Token/请求统计
 */

import { CLIProxyClient } from "./cliproxy-client.mjs";
import { detectProviderFamily, probeAccountQuota } from "./providers/quota-probes.mjs";
import { QuotaHistoryStore } from "./quota-history.mjs";

const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_CONCURRENCY = 4;

/**
 * 带并发上限的异步 map 工具。
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
export async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));

  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  });

  await Promise.all(workers);
  return results;
}

function buildAccountsSummary(accounts) {
  return {
    totalAccounts: accounts.length,
    activeAccounts: accounts.filter((a) => !a.disabled && !a.unavailable).length,
    disabledAccounts: accounts.filter((a) => a.disabled).length,
    unavailableAccounts: accounts.filter((a) => !a.disabled && a.unavailable).length,
    probedAccounts: accounts.filter((a) => a.probed).length,
    byFamily: accounts.reduce((acc, item) => {
      acc[item.family] = (acc[item.family] || 0) + 1;
      return acc;
    }, /** @type {Record<string, number>} */ ({})),
  };
}

export class QuotaAggregator {
  /**
   * @param {{
   *   cacheTtlMs?: number,
   *   concurrency?: number,
   *   fetchImpl?: typeof fetch,
   *   clientFactory?: (instance: any) => CLIProxyClient
   * }} [options]
   */
  constructor(options = {}) {
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.getTimeoutMs =
      typeof options.getTimeoutMs === "function" ? options.getTimeoutMs : null;
    this.getMaxRetries =
      typeof options.getMaxRetries === "function" ? options.getMaxRetries : null;
    this.historyStore =
      options.historyStore === null ? null : (options.historyStore ?? new QuotaHistoryStore());
    this.clientFactory =
      options.clientFactory ??
      ((instance, extra = {}) =>
        new CLIProxyClient({
          baseUrl: instance.baseUrl,
          managementKey: instance.managementKey,
          apiVersion: instance.apiVersion,
          timeoutMs: extra.timeoutMs ?? this.getTimeoutMs?.(),
          maxRetries: extra.maxRetries ?? this.getMaxRetries?.(),
          fetchImpl: this.fetchImpl,
        }));
    /** @type {Map<string, { at: number, snapshot: any }>} */
    this.cache = new Map();
  }

  /**
   * 清除指定实例或全部实例的快照缓存。
   * @param {string} [instanceId]
   */
  invalidate(instanceId) {
    if (instanceId) {
      for (const k of this.cache.keys()) {
        if (k === instanceId || k.startsWith(`${instanceId}|`)) {
          this.cache.delete(k);
        }
      }
    } else {
      this.cache.clear();
    }
  }

  /**
   * 采集单个 CLIProxyAPI 实例的完整额度与用量快照。
   * @param {{ id: string, label: string, baseUrl: string, managementKey: string, apiVersion?: string }} instance
   * @param {{
   *   forceRefresh?: boolean,
   *   probeUpstream?: boolean,
   *   signal?: AbortSignal
   * }} [opts]
   */
  async collectSnapshot(instance, opts = {}) {
    const cacheKey = `${instance.id}|${instance.baseUrl}|${opts.probeUpstream !== false}`;
    const cached = this.cache.get(cacheKey);
    if (!opts.forceRefresh && cached && Date.now() - cached.at < this.cacheTtlMs) {
      return { ...cached.snapshot, fromCache: true };
    }

    const client = this.clientFactory(instance, {
      timeoutMs: opts.timeoutMs,
      maxRetries: opts.maxRetries,
    });
    const [authFiles, localUsage] = await Promise.all([
      client.listAuthFiles(opts.signal),
      client.getUsageStats(opts.signal).catch(() => null),
    ]);

    const probeUpstream = opts.probeUpstream !== false;

    const probedAccounts = await mapWithConcurrency(authFiles, this.concurrency, async (af) => {
      const family = detectProviderFamily(af);
      if (!probeUpstream || af.disabled) {
        return {
          ...af,
          family,
          probed: false,
          supported: family !== "other",
          plan: af.planType || "",
          balance: "",
          windows: [],
          probeError: "",
        };
      }
      const probe = await probeAccountQuota(client, af, opts.signal);
      return {
        ...af,
        ...probe,
      };
    });

    const accounts = this.historyStore
      ? this.historyStore.recordAndEnrich(instance.id, probedAccounts)
      : probedAccounts;

    const summary = buildAccountsSummary(accounts);

    const snapshot = {
      fetchedAt: new Date().toISOString(),
      fromCache: false,
      apiVersion: client.versionLabel,
      instance: {
        id: instance.id,
        label: instance.label,
        baseUrl: instance.baseUrl,
      },
      summary,
      localUsage,
      accounts,
    };

    this.cache.set(cacheKey, { at: Date.now(), snapshot });
    return snapshot;
  }

  /**
   * 仅单独重探某一个账号的实时额度，并原地更新对应缓存快照。
   * @param {{ id: string, label: string, baseUrl: string, managementKey: string, apiVersion?: string }} instance
   * @param {string} accountName
   * @param {AbortSignal} [signal]
   */
  async refreshSingleAccount(instance, accountName, signal, opts = {}) {
    const client = this.clientFactory(instance, {
      timeoutMs: opts.timeoutMs,
      maxRetries: opts.maxRetries,
    });
    const authFiles = await client.listAuthFiles(signal);
    const target = authFiles.find((f) => f.name === accountName || f.id === accountName);
    if (!target) {
      throw new Error(`未找到账号: ${accountName}`);
    }

    const family = detectProviderFamily(target);
    let updated;
    if (target.disabled) {
      updated = {
        ...target,
        family,
        probed: false,
        supported: family !== "other",
        plan: target.planType || "",
        balance: "",
        windows: [],
        probeError: "",
      };
    } else {
      const probe = await probeAccountQuota(client, target, signal);
      updated = { ...target, ...probe };
    }

    const enriched = this.historyStore
      ? this.historyStore.recordAndEnrich(instance.id, [updated])[0]
      : updated;

    // 原地更新已有缓存中的该账号并重算摘要
    let updatedSummary = null;
    for (const [k, entry] of this.cache.entries()) {
      if (!k.startsWith(`${instance.id}|`)) continue;
      const list = entry.snapshot.accounts.map((a) =>
        a.name === enriched.name ? enriched : a
      );
      updatedSummary = buildAccountsSummary(list);
      entry.snapshot = {
        ...entry.snapshot,
        fetchedAt: new Date().toISOString(),
        summary: updatedSummary,
        accounts: list,
      };
      entry.at = Date.now();
    }

    return enriched;
  }

  /**
   * 并发采集全部已配置实例的快照并聚合全盘健康度与最低额度。
   * 单实例异常不会阻断其他实例展示。
   * @param {Array<{ id: string, label: string, baseUrl: string, managementKey: string, apiVersion?: string }>} instances
   * @param {{ forceRefresh?: boolean, probeUpstream?: boolean, signal?: AbortSignal }} [opts]
   */
  async collectAllSnapshots(instances, opts = {}) {
    const list = Array.isArray(instances) ? instances : [];
    const results = await mapWithConcurrency(list, Math.min(4, Math.max(1, list.length)), async (inst) => {
      try {
        const snapshot = await this.collectSnapshot(inst, opts);
        return {
          id: inst.id,
          label: inst.label,
          baseUrl: inst.baseUrl,
          ok: true,
          error: "",
          snapshot,
        };
      } catch (err) {
        return {
          id: inst.id,
          label: inst.label,
          baseUrl: inst.baseUrl,
          ok: false,
          error: err?.message || String(err),
          snapshot: null,
        };
      }
    });

    let totalAccounts = 0;
    let activeAccounts = 0;
    let disabledAccounts = 0;
    let unavailableAccounts = 0;
    let probedAccounts = 0;
    let totalRequests = 0;
    let totalSuccess = 0;
    let totalTokens = 0;
    /** @type {Record<string, number>} */
    const byFamily = {};
    /** @type {number[]} */
    const allRemaining = [];
    /** @type {Array<any>} */
    const mergedAccounts = [];

    for (const item of results) {
      const snap = item.snapshot;
      if (!item.ok || !snap) continue;
      totalAccounts += snap.summary.totalAccounts || 0;
      activeAccounts += snap.summary.activeAccounts || 0;
      disabledAccounts += snap.summary.disabledAccounts || 0;
      unavailableAccounts += snap.summary.unavailableAccounts || 0;
      probedAccounts += snap.summary.probedAccounts || 0;
      if (snap.localUsage) {
        totalRequests += Number(snap.localUsage.totalRequests) || 0;
        totalSuccess += Number(snap.localUsage.successCount) || 0;
        totalTokens += Number(snap.localUsage.totalTokens) || 0;
      }
      for (const [fam, cnt] of Object.entries(snap.summary.byFamily || {})) {
        byFamily[fam] = (byFamily[fam] || 0) + Number(cnt || 0);
      }
      for (const acc of snap.accounts || []) {
        mergedAccounts.push({
          ...acc,
          instanceId: item.id,
          instanceLabel: item.label,
          instanceBaseUrl: item.baseUrl,
        });
        if (acc.disabled) continue;
        for (const w of acc.windows || []) {
          const rem =
            w.remaining !== undefined && w.remaining !== null
              ? Number(w.remaining)
              : 100 - (Number(w.used) || 0);
          if (Number.isFinite(rem)) {
            allRemaining.push(Math.max(0, Math.min(100, rem)));
          }
        }
      }
    }

    const healthyInstances = results.filter((r) => r.ok).length;
    const avgRemaining = allRemaining.length
      ? Math.round((allRemaining.reduce((a, b) => a + b, 0) / allRemaining.length) * 10) / 10
      : null;
    const minRemaining = allRemaining.length
      ? Math.round(Math.min(...allRemaining) * 10) / 10
      : null;

    return {
      fetchedAt: new Date().toISOString(),
      instances: results,
      accounts: mergedAccounts,
      summary: {
        totalInstances: results.length,
        healthyInstances,
        failedInstances: results.length - healthyInstances,
        totalAccounts,
        activeAccounts,
        disabledAccounts,
        unavailableAccounts,
        probedAccounts,
        avgRemaining,
        minRemaining,
        totalRequests,
        totalSuccess,
        totalTokens,
        byFamily,
      },
    };
  }
}
