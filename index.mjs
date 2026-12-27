/**
 * Magpie 纯侧边栏页面插件入口：CLIProxyAPI 额度明细与账号管理。
 *
 * 设计边界（方案 A）：
 * - 不注册任何 Provider / 模型 / auth 钩子，彻底不出现在 Magpie「提供商」列表，
 *   对现有原生路由与推理链路零干扰。
 * - 加载时启动仅监听 127.0.0.1 的本地 HTTP 服务，供侧边栏「CLIProxyAPI 额度」页面使用。
 */

import { DEFAULT_SERVICE_PORT, resolveServicePort } from "./lib/config.mjs";
import { InstanceStore } from "./lib/instance-store.mjs";
import { QuotaAggregator } from "./lib/quota-aggregator.mjs";
import { startServer } from "./lib/server.mjs";

const sharedAggregator = new QuotaAggregator();
let servicePromise = null;

/**
 * 幂等启动本地详情页服务（仅启动一次）。
 * @param {Record<string, any>} [options]
 */
export function ensureLocalService(options = {}) {
  if (servicePromise) return servicePromise;
  const port = resolveServicePort(
    options?.port ?? process.env.CLIPROXYAPI_USAGE_PORT ?? DEFAULT_SERVICE_PORT
  );
  const store = new InstanceStore();
  servicePromise = startServer({ port, store, aggregator: sharedAggregator })
    .then((info) => {
      console.log(`[cliproxyapi-usage] detail page service listening on ${info.url}`);
      const rawClose = info.close;
      info.close = async () => {
        servicePromise = null;
        return rawClose();
      };
      return info;
    })
    .catch((err) => {
      console.error("[cliproxyapi-usage] local service failed to start:", err?.message || err);
      servicePromise = null;
      return null;
    });
  return servicePromise;
}

export default {
  id: "cliproxyapi-usage",
  server: async (_input, options) => {
    await ensureLocalService(options);
    // 返回空钩子对象：不注册 Provider，不向 Magpie 暴露任何模型或提供商编辑项
    return {};
  },
};
