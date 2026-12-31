window.__ModuleLoader__.load({
  id: "dsh-web-search-session-follow",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    let react_jsx_runtime = require("react/jsx-runtime");
    let react = require("react");

    // ── CSS (settings-tab scoped) ──────────────────────────────────────
    const css = ".wsf_section{width:100%;max-width:820px;display:flex;flex-direction:column;gap:14px}.wsf_card{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:10px}.wsf_card h3{margin:0;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}.wsf_hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.5}.wsf_row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}.wsf_chain{display:flex;flex-direction:column;gap:6px}.wsf_hop{display:flex;align-items:center;gap:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 10px;background:var(--dsw-alias-bg-layer-1);flex-wrap:wrap}.wsf_pos{flex:none;width:20px;color:var(--dsw-alias-label-tertiary);font-size:12px;text-align:center}.wsf_meta{flex:1;min-width:120px;display:flex;flex-direction:column;gap:1px}.wsf_key{font-size:13px;color:var(--dsw-alias-label-primary);font-weight:500;display:flex;align-items:center;gap:6px}.wsf_sub{font-size:11px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wsf_dot{flex:none;border-radius:999px;width:7px;height:7px;display:inline-block;background:var(--dsw-alias-label-tertiary)}.wsf_dot[data-on=\"true\"]{background:var(--dsw-alias-state-success-primary)}.wsf_dot[data-invalid=\"true\"]{background:var(--dsw-alias-state-error-primary)}.wsf_btn{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer;border-radius:6px;padding:3px 10px;font-size:12px}.wsf_btn:hover{background:var(--dsw-alias-interactive-bg-hover)}.wsf_btn:disabled{opacity:.45;cursor:default}.wsf_btn[data-primary=\"true\"]{background:var(--dsw-alias-state-business-primary);border-color:transparent;color:#fff}.wsf_icon{flex:none;width:24px;height:24px;padding:0;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;cursor:pointer;border-radius:6px;line-height:1}.wsf_icon:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}.wsf_icon:disabled{opacity:.35;cursor:default}.wsf_sel{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;border-radius:6px;padding:4px 8px;font-size:12px;min-width:180px;max-width:100%}.wsf_input{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;border-radius:6px;padding:5px 8px;font-size:12px;min-width:160px;flex:1}.wsf_test{font-size:12px;line-height:1.5;border-top:1px dashed var(--dsw-alias-border-l2);padding-top:6px;margin-top:2px;word-break:break-word;flex-basis:100%}.wsf_test a{color:var(--dsw-alias-state-business-primary)}.wsf_err{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:1.5}.wsf_ok{color:var(--dsw-alias-state-success-primary);font-size:12px}.wsf_metaLine{font-size:11px;color:var(--dsw-alias-label-tertiary);line-height:1.55}.wsf_banner{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 10px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary)}.wsf_badge{display:inline-block;border-radius:999px;padding:1px 8px;font-size:11px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1)}.wsf_chip{font-size:11px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:2px 6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);cursor:pointer}.wsf_list{display:flex;flex-direction:column;gap:4px}";
    const tagId = "dsh-web-search-session-follow/settings.css";
    if (typeof document !== "undefined" && !document.querySelector("style[data-plugin-css=\"" + tagId + "\"]")) {
      const tag = document.createElement("style");
      tag.dataset.plugin = "dsh-web-search-session-follow";
      tag.dataset.pluginCss = tagId;
      tag.textContent = css;
      document.head.appendChild(tag);
    }

    // ── Settings panel API (/web-search/*, served by the host half) ────
    async function api(method, path, body) {
      const res = await fetch("/web-search/" + path, {
        method,
        headers: { "content-type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || ("HTTP " + res.status));
      return payload;
    }

    const { jsx, jsxs } = react_jsx_runtime;

    function errorText(e) {
      return String((e && e.message) || e);
    }

    function selectMainSessionId(state) {
      if (!state || typeof state !== "object") return undefined;
      const rows = state.byId || {};
      const order = Array.isArray(state.ids) ? state.ids : Object.keys(rows);
      const selected = [];
      for (const id of order) {
        const row = rows[id];
        const n = row && row.retainedBy ? row.retainedBy.mainView : 0;
        if (typeof n === "number" && n > 0) selected.push(id);
      }
      return selected.length === 1 ? selected[0] : undefined;
    }

    function kindLabel(t) {
      if (!t) return "测试";
      if (t.testKind === "fixed-model") return "固定模型测试";
      if (t.testKind === "follow") return "跟随会话测试";
      if (t.testKind === "fixed-route") return "固定路由测试";
      return "测试";
    }

    function unresolvedClientResult(testKind, error, extra) {
      const base = {
        ok: false,
        testKind,
        provider: (extra && extra.provider) || null,
        model: (extra && extra.model) || null,
        actualModel: null,
        source: "unresolved",
        routeKind: "unresolved",
        endpointClass: "unresolved",
        endpoint: null,
        line: "线路未解析：" + error,
        extraModelCall: null,
        searchModel: null,
        sessionContext: testKind === "fixed-model" ? "none" : "unverified",
        ...(testKind === "follow" ? { sessionVerified: false } : {})
      };
      return Object.assign(base, extra || {}, { error, line: "线路未解析：" + error });
    }

    function resultMetaLines(t) {
      const lines = [];
      if (!t) return lines;
      lines.push("测试类型：" + kindLabel(t));
      if (t.provider !== undefined || t.model !== undefined) {
        const label = t.source === "native"
          ? "模型路由键（不调用模型）："
          : t.source === "magpie"
            ? "实际模型："
            : "模型：";
        lines.push(label + (t.provider || "?") + " / " + (t.model || "未解析"));
      }
      if (t.line) lines.push("实际线路：" + t.line);
      if (t.endpointClass || t.source || t.routeKind) {
        lines.push("线路元数据：来源=" + (t.source || "?") + " · 端点类别=" + (t.endpointClass || "?") + " · routeKind=" + (t.routeKind || "?"));
      }
      if (typeof t.extraModelCall === "boolean") {
        lines.push(t.extraModelCall ? "模型调用：该线路会额外调用模型" : "模型调用：该线路不额外调用模型");
      }
      if (t.testKind === "follow" && t.sessionVerified === true) {
        lines.push("会话上下文：Host 已核验指定的活动会话及其真实 requestContext" + (t.sessionId ? "（" + t.sessionId + "）" : ""));
      } else if (t.testKind === "fixed-model" || t.testKind === "fixed-route") {
        lines.push("会话上下文：不使用（固定测试，不读取或借用任何会话模型）");
      }
      return lines;
    }

    function TestResult(props) {
      const t = props.value;
      if (!t) return null;
      if (t.busy) return jsx("div", { className: "wsf_test wsf_hint", children: "测试中…" });
      const meta = resultMetaLines(t);
      const metaNodes = meta.map((line, i) => jsx("div", { className: "wsf_metaLine", children: line }, String(i)));
      let outcome;
      if (t.ok === true) {
        const total = typeof t.total === "number" ? t.total : 0;
        const samples = Array.isArray(t.samples) ? t.samples : [];
        outcome = jsxs("div", { className: "wsf_ok", children: [
          "✓ 搜索已执行，返回 " + total + " 条结果",
          samples.slice(0, 2).map((s, si) => {
            const rawUrl = s && typeof s.url === "string" ? s.url : "";
            let safeUrl = null;
            try {
              const parsed = new URL(rawUrl);
              if (parsed.protocol === "http:" || parsed.protocol === "https:") safeUrl = parsed.href;
            } catch (e) {
              safeUrl = null;
            }
            return jsxs("span", { children: [
              si === 0 ? "：" : "；",
              safeUrl
                ? jsx("a", { href: safeUrl, target: "_blank", rel: "noreferrer", children: s.title || safeUrl })
                : jsx("span", { children: (s && (s.title || rawUrl)) || "（无链接）" })
            ] }, String(si));
          })
        ] });
      } else {
        outcome = jsx("div", { className: "wsf_err", children: "✗ " + (t.error || "测试失败") });
      }
      return jsxs("div", { className: "wsf_test", children: [outcome, ...metaNodes] });
    }

    function SessionSectionBody(props) {
      const { useSessions } = props;
      const mainSessionId = useSessions(selectMainSessionId);
      const [state, setState] = react.useState(null);
      const [mode, setMode] = react.useState("priority-chain");
      const [order, setOrder] = react.useState([]);
      const [fallback, setFallback] = react.useState("official");
      const [busy, setBusy] = react.useState(false);
      const [savedAt, setSavedAt] = react.useState(null);
      const [error, setError] = react.useState(null);
      const [tests, setTests] = react.useState({});
      const [addKey, setAddKey] = react.useState("");
      const [fixedProvider, setFixedProvider] = react.useState("");
      const [fixedModel, setFixedModel] = react.useState("");
      const [fixedTest, setFixedTest] = react.useState(null);
      const [fixedBusy, setFixedBusy] = react.useState(false);
      const [followTest, setFollowTest] = react.useState(null);
      const [followBusy, setFollowBusy] = react.useState(false);
      // Request generations: a response may only land if no newer request,
      // session switch, input change, or unmount happened since it started.
      const followSeq = react.useRef(0);
      const fixedSeq = react.useRef(0);

      const load = react.useCallback(async () => {
        try {
          const cfg = await api("GET", "config");
          setState(cfg);
          setMode(cfg.mode || "priority-chain");
          setOrder(cfg.priority || []);
          setFallback(cfg.fallback || "official");
          setError(null);
        } catch (e) {
          setError(errorText(e));
        }
      }, []);
      react.useEffect(() => { load(); }, [load]);
      // A result from one main session must never be shown as verification of a
      // newly selected session. Switching or unmounting bumps the generation so
      // any in-flight response for the old session is discarded.
      react.useEffect(() => {
        followSeq.current += 1;
        setFollowTest(null);
        setFollowBusy(false);
        return () => { followSeq.current += 1; };
      }, [mainSessionId]);
      react.useEffect(() => () => {
        followSeq.current += 1;
        fixedSeq.current += 1;
      }, []);

      if (state === null) {
        return jsx("div", { className: "wsf_section", children: jsx("div", { className: "wsf_hint", children: error ? ("加载失败：" + error) : "加载搜索配置中……" }) });
      }

      const metaFor = (key) => (key === "session" ? { protocol: "session-follow", sub: "跟随当前会话路由的 provider" } : state.routes && state.routes[key]);
      const subFor = (key) => {
        const m = metaFor(key);
        if (!m) return "";
        if (key === "session") return m.sub;
        const host = (() => { try { return new URL(m.baseURL).host; } catch { return m.baseURL || "?"; } })();
        return (m.protocol || "?") + " · " + host + (m.invalid ? " · 配置无效" : "");
      };
      const dotState = (key) => {
        if (key === "session") return "true";
        const m = metaFor(key);
        if (!m) return "false";
        if (m.invalid) return "false";
        return m.hasKey === false ? "false" : "true";
      };
      const move = (i, delta) => {
        setOrder((prev) => {
          const next = [...prev];
          const j = i + delta;
          if (j < 0 || j >= next.length) return prev;
          [next[i], next[j]] = [next[j], next[i]];
          return next;
        });
        setSavedAt(null);
      };
      const remove = (key) => { setOrder((prev) => prev.filter((k) => k !== key)); setSavedAt(null); };
      const add = () => {
        const key = addKey;
        if (!key || order.includes(key)) return;
        setOrder((prev) => [...prev, key]);
        setAddKey("");
        setSavedAt(null);
      };
      const save = async () => {
        setBusy(true);
        try {
          const saved = await api("POST", "config", { mode, priority: order, fallback });
          // The POST response is only the saved runtime document. Reload the
          // full view so routes, Magpie sources, and the new modeSource stay
          // accurate; fall back to a merged view if that refresh fails.
          let fresh = null;
          try { fresh = await api("GET", "config"); } catch (e) { fresh = null; }
          const next = fresh || Object.assign({}, state, saved, { modeSource: "runtime" });
          setState(next);
          setMode(next.mode || saved.mode || mode);
          setOrder(next.priority || saved.priority || order);
          setFallback(next.fallback || saved.fallback || fallback);
          setSavedAt(Date.now());
          setError(null);
        } catch (e) {
          setError(errorText(e));
        } finally {
          setBusy(false);
        }
      };
      const runTest = async (key) => {
        setTests((prev) => ({ ...prev, [key]: { busy: true } }));
        try {
          const out = await api("POST", "test", { kind: "route", key });
          setTests((prev) => ({ ...prev, [key]: out }));
        } catch (e) {
          setTests((prev) => ({ ...prev, [key]: { ok: false, testKind: "fixed-route", error: errorText(e) } }));
        }
      };
      const runFixed = async () => {
        const seq = ++fixedSeq.current;
        const provider = fixedProvider.trim();
        const model = fixedModel.trim();
        if (!provider || !model) {
          setFixedBusy(false);
          setFixedTest(unresolvedClientResult(
            "fixed-model",
            "请填写 provider 与完整 model；固定模型测试不会填入默认模型",
            { provider: provider || null, model: model || null }
          ));
          return;
        }
        setFixedBusy(true);
        setFixedTest({ busy: true });
        try {
          const out = await api("POST", "test", { kind: "model-follow-fixed", provider, model });
          if (fixedSeq.current !== seq) return;
          setFixedTest(out);
        } catch (e) {
          if (fixedSeq.current !== seq) return;
          setFixedTest(unresolvedClientResult("fixed-model", errorText(e), { provider, model }));
        } finally {
          if (fixedSeq.current === seq) setFixedBusy(false);
        }
      };
      const runFollow = async () => {
        if (!mainSessionId) {
          followSeq.current += 1;
          setFollowBusy(false);
          setFollowTest(unresolvedClientResult("follow", "没有可用的唯一当前主会话，不能执行跟随测试；请从已选模型的聊天界面打开设置"));
          return;
        }
        const seq = ++followSeq.current;
        const requestedSessionId = mainSessionId;
        setFollowBusy(true);
        setFollowTest({ busy: true });
        try {
          // Deliberately send only the client-visible session identity. The Host
          // ignores any client model/provider and reads the live Agent's actual
          // requestContext itself.
          const out = await api("POST", "test", { kind: "model-follow-follow", sessionId: requestedSessionId });
          if (followSeq.current !== seq) return;
          setFollowTest(out);
        } catch (e) {
          if (followSeq.current !== seq) return;
          setFollowTest(unresolvedClientResult("follow", errorText(e)));
        } finally {
          if (followSeq.current === seq) setFollowBusy(false);
        }
      };

      const candidates = ["session", ...Object.keys(state.routes || {})].filter((k) => !order.includes(k));
      const mf = state.modelFollow || {};
      const magpieSources = Array.isArray(mf.magpieSources) ? mf.magpieSources : [];
      const magpieErrors = Array.isArray(mf.magpieErrors) ? mf.magpieErrors : [];

      return jsxs("div", { className: "wsf_section", children: [
        // Mode + hard-split explanation
        jsxs("div", { className: "wsf_card", children: [
          jsx("h3", { children: "搜索路由模式" }),
          jsx("div", { className: "wsf_hint", children: "model-follow 按本次 web_search 所属模型调用的实际 {provider, model} 硬分流；priority-chain 保留旧优先级链与回退含义。模式保存后下一次搜索立即生效。" }),
          jsxs("div", { className: "wsf_row", children: [
            jsx("select", { className: "wsf_sel", value: mode, onChange: (e) => { setMode(e.target.value); setSavedAt(null); followSeq.current += 1; setFollowBusy(false); setFollowTest(null); }, children: [
              jsx("option", { value: "model-follow", children: "model-follow — 跟随当次模型（硬分流，推荐）" }, "model-follow"),
              jsx("option", { value: "priority-chain", children: "priority-chain — 旧优先级链（兼容）" }, "priority-chain")
            ] }),
            jsx("span", { className: "wsf_badge", children: "当前生效：" + state.mode + (state.modeSource ? "（" + state.modeSource + "）" : "") }),
            jsxs("button", { className: "wsf_btn", "data-primary": "true", disabled: busy, onClick: save, children: ["保存", savedAt ? " ✓" : ""] })
          ] }),
          jsx("div", { className: "wsf_banner", children: mf.legacyRelation || "model-follow 与旧 priority/fallback 的关系：旧设置仅用于 priority-chain 兼容和固定路由测试。" }),
          jsx("div", { className: "wsf_hint", children: "model-follow 分流：属于 Magpie 来源（按已加载的 Magpie/pi-ai provider 身份与配置绑定）→ 该来源自己的 /messages 端点，传完整 model ID；其他模型 → " + ((mf.nativeRoute && mf.nativeRoute.label) || "DSH 内置直连 Search API") + "。失败不跨线路重试，旧 priority/fallback 与旧 Magpie 路由设置不参与 model-follow。" }),
          mf.discoveryError && jsx("div", { className: "wsf_err", children: mf.discoveryError }),
          magpieErrors.map((item, i) => jsx("div", { className: "wsf_err", children: (item.provider ? "Magpie 来源 " + item.provider + "：" : "") + item.message }, "mfe" + i)),
          jsxs("div", { className: "wsf_list", children: [
            jsx("div", { className: "wsf_hint", children: "已识别的 Magpie 来源（用于 model-follow 硬分流；不展示密钥）：" }, "mf-title"),
            magpieSources.length === 0 && jsx("div", { className: "wsf_hint", children: "尚未识别到可绑定的 Magpie 来源。" }, "mf-none"),
            ...magpieSources.map((s) => jsxs("div", { className: "wsf_metaLine", children: [
              s.provider,
              " · ",
              s.endpointClass || "magpie-messages",
              s.endpoint ? " · " + s.endpoint : "",
              s.hasCredential === false ? " · 缺少凭据（将报错，不换线路）" : "",
              s.invalid ? " · 配置无效：" + s.invalid : ""
            ] }, "mfs-" + s.provider))
          ] })
        ] }),

        // Legacy priority chain
        jsxs("div", { className: "wsf_card", children: [
          jsx("h3", { children: "旧优先级链（仅 priority-chain 模式使用）" }),
          jsx("div", { className: "wsf_hint", children: "每次 web_search 按此顺序尝试，第一个成功的路由生效；全部失败才走下方回退策略。mode=model-follow 时以下 chain/fallback 不参与路由或回退，仅原样保留以便切回旧模式。" }),
          jsxs("div", { className: "wsf_chain", children: [
            order.map((key, i) => {
              const t = tests[key];
              return jsxs("div", { className: "wsf_hop", children: [
                jsx("span", { className: "wsf_pos", children: String(i + 1) }),
                jsx("span", { className: "wsf_dot", "data-on": dotState(key), "data-invalid": metaFor(key) && metaFor(key).invalid ? "true" : "false" }),
                jsxs("span", { className: "wsf_meta", children: [
                  jsxs("span", { className: "wsf_key", children: [key === "session" ? "session（跟随会话）" : key] }),
                  jsx("span", { className: "wsf_sub", children: subFor(key) })
                ] }),
                jsx("button", { className: "wsf_btn", disabled: busy || (t && t.busy), onClick: () => runTest(key), children: t && t.busy ? "测试中…" : "固定路由测试" }),
                jsx("button", { className: "wsf_icon", disabled: i === 0, onClick: () => move(i, -1), children: "↑" }),
                jsx("button", { className: "wsf_icon", disabled: i === order.length - 1, onClick: () => move(i, 1), children: "↓" }),
                jsx("button", { className: "wsf_icon", onClick: () => remove(key), children: "✕" }),
                jsx(TestResult, { value: t })
              ] }, key);
            }),
            order.length === 0 && jsx("div", { className: "wsf_hint", children: "优先级为空：priority-chain 每次搜索都会失败并走回退策略。" })
          ] }),
          jsxs("div", { className: "wsf_row", children: [
            jsxs("div", { className: "wsf_row", children: [
              jsx("select", { className: "wsf_sel", value: addKey, onChange: (e) => setAddKey(e.target.value), children: [
                jsx("option", { value: "", children: "选择要加入的路由……" }, "placeholder"),
                candidates.map((k) => jsx("option", { value: k, children: k === "session" ? "session（跟随会话）" : k }, k))
              ] }),
              jsx("button", { className: "wsf_btn", disabled: busy || !addKey, onClick: add, children: "加入" })
            ] })
          ] }),
          jsxs("div", { className: "wsf_row", children: [
            jsxs("select", { className: "wsf_sel", value: fallback, onChange: (e) => { setFallback(e.target.value); setSavedAt(null); }, children: [
              jsx("option", { value: "official", children: "official — 旧链全失败后回退内置官方搜索（DeepSeek）" }, "official"),
              jsx("option", { value: "none", children: "none — 旧链全失败后不回退，直接报错（省余额）" }, "none")
            ] }),
            jsxs("button", { className: "wsf_btn", "data-primary": "true", disabled: busy, onClick: save, children: ["保存", savedAt ? " ✓" : ""] })
          ] }),
          jsx("div", { className: "wsf_hint", children: "official / none 只影响 priority-chain 模式；model-follow 下旧 chain 或 fallback 成功/失败都不会让搜索换到另一条线路。" }),
          error && jsx("div", { className: "wsf_err", children: error })
        ] }),

        // Fixed model test
        jsxs("div", { className: "wsf_card", children: [
          jsx("h3", { children: "固定模型测试（独立，不读取任何会话）" }),
          jsx("div", { className: "wsf_hint", children: "明确填写 provider 与完整 model ID；按 model-follow 规则真实执行一次搜索，并明确显示来源/provider、端点类别和是否额外调用模型：Magpie 显示实际模型；原生 Search API 只显示模型路由键（不调用该模型）。不会使用页面下拉、旧优先级、回退或当前会话模型。" }),
          jsxs("div", { className: "wsf_row", children: [
            jsx("input", { className: "wsf_input", value: fixedProvider, placeholder: "provider，例如 magpie-responses 或 deepseek-official", onChange: (e) => { fixedSeq.current += 1; setFixedBusy(false); setFixedProvider(e.target.value); setFixedTest(null); } }),
            jsx("input", { className: "wsf_input", value: fixedModel, placeholder: "完整 model ID，例如 minimax-code/DeepSeek-Flash", onChange: (e) => { fixedSeq.current += 1; setFixedBusy(false); setFixedModel(e.target.value); setFixedTest(null); } }),
            jsx("button", { className: "wsf_btn", "data-primary": "true", disabled: fixedBusy, onClick: runFixed, children: fixedBusy ? "测试中…" : "固定模型测试" })
          ] }),
          magpieSources.length > 0 && jsxs("div", { className: "wsf_row", children: [
            jsx("span", { className: "wsf_hint", children: "点击已识别来源填入 provider：" }),
            magpieSources.map((s) => jsx("button", { className: "wsf_chip", onClick: () => { fixedSeq.current += 1; setFixedBusy(false); setFixedProvider(s.provider); setFixedTest(null); }, children: s.provider }, "chip-" + s.provider))
          ] }),
          jsx(TestResult, { value: fixedTest })
        ] }),

        // Follow test (real session only)
        jsxs("div", { className: "wsf_card", children: [
          jsx("h3", { children: "跟随当前会话测试" }),
          jsx("div", { className: "wsf_hint", children: "只有在浏览器能提供唯一的当前主会话身份、Host 能在活动 Agent 中核验该会话及其实际 requestContext 时才执行。HTTP 设置请求本身没有会话上下文；不会填默认模型，不会借用其他会话。客户端提交的 provider/model 不被接受。" }),
          mainSessionId
            ? jsx("div", { className: "wsf_banner", children: "客户端按唯一 mainView 选出的主会话：" + mainSessionId + "。点击后只把该 sessionId 交给 Host；Host 只核验这个指定的活动会话及其真实 requestContext 的最新实际请求 {provider, model}，不证明它就是客户端当前主会话。" })
            : jsx("div", { className: "wsf_err", children: "未找到唯一的当前主会话。请从已选模型的聊天界面打开设置后再点测；本版本不会填入默认模型或声称“当前会话已验证”。" }),
          mode !== "model-follow" && jsx("div", { className: "wsf_err", children: "当前配置模式不是 model-follow；跟随测试只验证 model-follow 的硬分流。请先保存切换到 model-follow。" }),
          jsxs("div", { className: "wsf_row", children: [
            jsx("button", { className: "wsf_btn", "data-primary": "true", disabled: !mainSessionId || followBusy || busy || mode !== "model-follow", onClick: runFollow, children: followBusy ? "跟随测试中…" : "跟随测试（验证指定主会话的实际模型请求）" })
          ] }),
          jsx(TestResult, { value: followTest })
        ] })
      ] });
    }

    function WebSearchSection(props) {
      if (typeof props.useSessions !== "function") {
        return jsx("div", { className: "wsf_section", children: jsx("div", { className: "wsf_hint", children: "当前界面没有提供会话列表，无法执行跟随测试；固定模型测试仍可在 Host 设置中独立使用。本页不会填默认模型或冒充当前会话已验证。" }) });
      }
      return jsx(SessionSectionBody, props);
    }

    // ── Slot registration ─────────────────────────────────────────────
    const inject = ["slots"];
    function apply(ctx) {
      ctx.slots.inject("settings.section", () => ctx.slots.register({
        name: "settings.section",
        id: "web-search",
        order: 80,
        label: () => "Web 搜索",
        children: {}
      }, WebSearchSection));
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  }
});
