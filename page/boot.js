// Magpie 沙箱带路页启动脚本（外链文件，遵循 Magpie 页面 CSP 禁止内联脚本的约束）。
(async () => {
  const DEFAULT_PORT = 3488;
  const titleEl = document.getElementById("title");
  const descEl = document.getElementById("desc");
  const retryBtn = document.getElementById("retry");

  function armTimeout(targetUrl) {
    setTimeout(() => {
      if (titleEl) titleEl.textContent = "未能打开本地额度服务";
      if (descEl) descEl.textContent = `无法访问 ${targetUrl}，请确认插件已启用后点击重试。`;
      if (retryBtn) retryBtn.hidden = false;
    }, 5000);
  }

  async function navigate() {
    if (retryBtn) retryBtn.hidden = true;
    if (titleEl) titleEl.textContent = "正在连接 CLIProxyAPI 额度服务…";

    let port = DEFAULT_PORT;
    let dark = "";
    let lang = "";
    let service = "";
    let tokensParam = "";

    try {
      const theme = await window.magpie?.ready;
      if (theme && typeof theme === "object") {
        if (typeof theme.dark === "boolean") dark = theme.dark ? "1" : "0";
        if (theme.lang) lang = String(theme.lang);
        if (theme.tokens && typeof theme.tokens === "object") {
          const slim = {};
          for (const [k, v] of Object.entries(theme.tokens)) {
            const s = String(v ?? "").trim();
            if (s) slim[k] = s;
          }
          if (Object.keys(slim).length) {
            try {
              tokensParam = btoa(unescape(encodeURIComponent(JSON.stringify(slim))));
            } catch {}
          }
        }
      }
    } catch {
      // 无 bridge 时回退默认
    }

    try {
      const s = window.magpie?.service;
      if (typeof s === "string" && /^https?:\/\//i.test(s)) {
        service = s.replace(/\/+$/, "");
      }
    } catch {}

    try {
      const opts = await window.magpie?.options?.get?.();
      if (opts && Number.isFinite(Number(opts.port)) && Number(opts.port) > 0) {
        port = Number(opts.port);
      }
    } catch {}

    const params = new URLSearchParams();
    if (dark) params.set("dark", dark);
    if (lang) params.set("lang", lang);
    if (tokensParam) params.set("tokens", tokensParam);
    const qs = params.toString();

    const base = service || `http://127.0.0.1:${port}`;
    const target = qs ? `${base}/?${qs}` : `${base}/`;

    if (descEl) descEl.textContent = `正在打开 ${target}`;
    armTimeout(target);
    window.location.replace(target);
  }

  if (retryBtn) {
    retryBtn.addEventListener("click", () => {
      window.location.reload();
    });
  }

  navigate();
})();
