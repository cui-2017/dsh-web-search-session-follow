import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  buildBody,
  buildOpenRouterBody,
  DEFAULT_ZAI_MODEL,
  errorDetail,
  mapOpenRouterResponse,
  mapResponse,
  mapZaiResponse,
  normalizeRoute,
  planAttempts,
  PROTOCOL_OPENROUTER,
  PROTOCOL_ZAI,
  resolveKey
} from "./protocol.js";
import {
  loadRuntimeConfig,
  normalizeMode,
  normalizePriority,
  resolveRoutingMode,
  saveRuntimeConfig
} from "./runtime-config.js";
import { handleApiRequest } from "./http-api.js";
import { searchWithAccount } from "./deepseek-account.js";
import { captureModelBinding, currentModelBinding, runWithModelBinding } from "./model-binding.js";
import {
  executeModelFollow,
  listMagpieSources,
  NATIVE_SEARCH_PROVIDER_ID,
  resolveModelFollowRoute
} from "./model-follow.js";

/** Cordis plugin name used by loader diagnostics. */
export const name = "web-search-session-follow";
/** The seams this plugin wires: search provider, optional HTTP UI, and the tools/execute waterfall. */
export const inject = ["web", "webServer"];

/** Stable provider id; set `searchProvider: session-follow` on the web seam to select it. */
const PROVIDER_ID = "session-follow";
/** Attribution header, bumped with the package version. */
const USER_AGENT = "dsh-web-search-session-follow/0.3.0";
const NO_SESSION_TEST_NOTE = "固定测试不使用任何会话或页面选择值";

/**
 * Resolve the audit root: `$DSH_HOME` when set (matches harness layout),
 * otherwise the default DSH home directory.
 */
function auditRoot() {
  return process.env.DSH_HOME || join(homedir(), ".dsh");
}

/**
 * Best-effort local call audit, one JSON line per search under
 * `<DSH_HOME>/web-search-session-follow/audit.jsonl`.
 *
 * This deliberately does NOT write a session event anymore: v0.1.0 appended
 * a custom `web/session-follow-search-request` event, but the harness core
 * only accepts event types on its fixed `KNOWN_SESSION_EVENT_TYPES` allowlist
 * (`Session.append` offers no way to mark events ignorable). Any session log
 * containing an unknown type fails cold-load validation
 * (`SessionFormatUnsupportedError`) — subagent catalogs rendered those children
 * as unavailable and whole sessions could no longer be reopened from disk.
 * See README "会话日志安全" for the full contract.
 *
 * @param {Record<string, unknown>} entry fields to record (never secrets)
 * @param {string} [root] audit root override (tests); defaults to {@link auditRoot}
 */
export function recordAudit(entry, root = auditRoot()) {
  try {
    const dir = join(root, "web-search-session-follow");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "audit.jsonl"), `${JSON.stringify({ time: Date.now(), ...entry })}\n`);
  } catch {
    // Auditing is best-effort; never block or change the search outcome.
  }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Remove a known credential value from diagnostic text (never log secrets). */
function redactKnown(text, secrets) {
  let out = String(text);
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) out = out.split(secret).join("[redacted]");
  }
  return out;
}

function routeTestModel(attempt) {
  if (!attempt?.ok) return undefined;
  const route = attempt.route;
  if (route.protocol === PROTOCOL_OPENROUTER) return route.model;
  if (route.protocol === PROTOCOL_ZAI) return route.model ?? DEFAULT_ZAI_MODEL;
  return route.model ?? "deepseek-v4-flash";
}

function routeTestEndpoint(attempt) {
  if (!attempt?.ok) return undefined;
  return attempt.route.protocol === PROTOCOL_OPENROUTER
    ? `${attempt.route.baseURL}/chat/completions`
    : `${attempt.route.baseURL}/messages`;
}

function safeErrorText(error, secrets = []) {
  return redactKnown(errorMessage(error), secrets);
}

/**
 * Register a search provider that follows the effective model request of each
 * tool invocation in `mode: model-follow` (v0.3.0 hard split), while retaining
 * the complete v0.1/v0.2 priority-chain and fallback semantics in
 * `mode: priority-chain`.
 *
 * Model-follow wiring:
 *   1. `tools/execute` snapshots `exec.agent.session.requestContext()` at the
 *      exact tool boundary and carries it in AsyncLocalStorage;
 *   2. `ctx.web.search` calls this provider in that same async chain;
 *   3. the provider resolves Magpie provider identities from live Loader
 *      entries and sends to that source's own `/messages` endpoint, or delegates
 *      non-Magpie models directly to DSH's registered `deepseek-search-api`
 *      provider (no recursion, no model call from this plugin);
 *   4. there is no retry and no fallback to another supplier or route.
 *
 * @param {object} ctx cordis plugin context (`ctx.web`, optional `ctx.webServer`,
 *        `ctx.get('agents')`, `ctx.get('loader')`, `ctx.get('credentials')`)
 * @param {{routes?: Record<string, object>, fallback?: "official"|"none",
 *          priority?: string[], mode?: "model-follow"|"priority-chain"}} config
 *        cordis seed; persisted config.json takes precedence. An absent `mode`
 *        preserves the legacy chain unless this seed explicitly opts in.
 */
export function apply(ctx, config = {}) {
  const routes = config.routes ?? {};
  /** Built-in official route (same defaults as @deepseek-ai/dsh-web-search-deepseek). */
  const officialFallbackRoute = normalizeRoute({});
  const root = auditRoot();
  const seedPriority = Array.isArray(config.priority) ? config.priority : undefined;
  const seedMode = normalizeMode(config.mode);

  /** Runtime config read per call: config.json > cordis seed > legacy default. */
  const readRuntime = () => {
    const file = loadRuntimeConfig(root);
    return {
      mode: resolveRoutingMode(file?.mode, seedMode),
      modeSource: normalizeMode(file?.mode) !== undefined ? "runtime" : seedMode !== undefined ? "seed" : "legacy-compat",
      priority: file?.priority ?? normalizePriority(seedPriority),
      fallback: file?.fallback ?? (config.fallback === "none" ? "none" : "official")
    };
  };

  /**
   * Bind the exact model request context for each web_search tool execution.
   * The listener is global (untagged), so DSH delivers all agents' tools/execute
   * events to it; the binding lives only in this dispatch's AsyncLocalStorage,
   * not in a process-wide variable.
   */
  if (typeof ctx.on === "function") {
    ctx.on("tools/execute", (exec, next) => {
      if (exec?.name !== "web_search") return next();
      const binding = captureModelBinding(exec.agent);
      return runWithModelBinding(binding, () => next());
    });
  }

  /** Read the current session's routed `{provider, model}` (legacy chain only). */
  const currentRouted = () => {
    try {
      const session = ctx.get("agents")?.currentInitiator?.()?.session;
      return session?.requestContext?.() ?? session?.requestHeader?.()?.config;
    } catch {
      return undefined;
    }
  };

  /**
   * Execute one planned legacy attempt over the wire and map the response.
   * @returns {Promise<{result: {sources: Array, truncated: boolean}, meta: object}>}
   */
  const executeAttempt = async (attempt, request, signal) => {
    const route = attempt.route;
    const credentials = ctx.get("credentials");
    const apiKey = await resolveKey(route, credentials);
    if (apiKey === undefined) {
      throw new Error(
        `路由 "${attempt.provider}" 的搜索凭据不可用：` +
          `credentials 服务中没有 "${route.apiKeyEnv}"，环境变量也未设置。` +
          `请通过 Models 页/credentials 存储，或在路由里写死 apiKey。`
      );
    }

    const isOpenRouter = route.protocol === PROTOCOL_OPENROUTER;
    const isZai = route.protocol === PROTOCOL_ZAI;
    // Model per dialect. openrouter: session model first, then route's pinned
    // search model. zai never inherits a foreign session model. anthropic keeps
    // the classic inherit behavior for callers with a session model.
    const model = isOpenRouter
      ? (attempt.sessionModel ?? route.model)
      : isZai
        ? (route.model ?? DEFAULT_ZAI_MODEL)
        : (route.model ?? attempt.sessionModel ?? "deepseek-v4-flash");
    if (model === undefined) {
      throw new Error(`会话没有可用的模型名，且路由 "${attempt.provider}" 未配置 model——openrouter-online 协议必须知道模型`);
    }
    const endpoint = isOpenRouter ? `${route.baseURL}/chat/completions` : `${route.baseURL}/messages`;
    const body = isOpenRouter ? buildOpenRouterBody(model, request.query, route) : buildBody(model, request.query, route);

    const headers = isOpenRouter
      ? {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": USER_AGENT
        }
      : {
          "x-api-key": apiKey,
          authorization: `Bearer ${apiKey}`,
          "anthropic-version": route.apiVersion,
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": USER_AGENT
        };
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify(body),
      ...(signal !== undefined ? { signal } : {})
    });
    if (!response.ok) {
      let text = "";
      try {
        text = await response.text();
      } catch {
        text = "";
      }
      // Server-supplied detail is useful for legacy diagnostics, but a synthetic
      // key must never survive in an error if an upstream echoes it back.
      throw new Error(`搜索端点 HTTP ${response.status}（${endpoint}）：${redactKnown(errorDetail(text), [apiKey])}`);
    }
    const parsed = await response.json();
    const result = isOpenRouter ? mapOpenRouterResponse(parsed) : isZai ? mapZaiResponse(parsed) : mapResponse(parsed);
    return {
      result,
      meta: { provider: attempt.provider, key: attempt.key, protocol: route.protocol, model, endpoint, apiKeyEnv: route.apiKeyEnv }
    };
  };

  /** Legacy priority-chain behavior, unchanged for mode: priority-chain. */
  const runLegacySearch = async (request, signal) => {
    const runtime = readRuntime();
    const routed = currentRouted();
    if (runtime.priority.includes("session") && request.llmProvider && request.llmProvider !== routed?.provider) {
      throw new Error("session-follow: 搜索请求与当前会话的模型路由不一致，请重试。");
    }
    const plan = planAttempts(runtime.priority, routed, routes);
    const failures = [];
    for (const attempt of plan) {
      signal?.throwIfAborted();
      // Only a live session may request account authorization. Never expose it
      // to named routes or the settings test endpoint, or retry it on a key.
      if (attempt.key === "session" && routed?.provider === "deepseek-account") {
        const { result, meta } = await searchWithAccount(ctx, request.query, signal, USER_AGENT);
        recordAudit({ ...meta, query: request.query, fallback: false });
        return result;
      }
      if (!attempt.ok) {
        failures.push({ key: attempt.key, error: attempt.reason });
        continue;
      }
      try {
        const { result, meta } = await executeAttempt(attempt, request, signal);
        recordAudit({
          ...meta,
          query: request.query,
          fallback: false,
          ...(failures.length > 0 ? { attempts: failures } : {})
        });
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        failures.push({ key: attempt.key, error: safeErrorText(error) });
      }
    }

    const chainNote = failures.length > 0
      ? `优先级链全部失败：${failures.map((f) => `${f.key}（${f.error}）`).join(" → ")}`
      : "优先级链为空";
    if (runtime.fallback === "none") {
      throw new Error(`session-follow: ${chainNote}。当前配置 fallback:"none"，不回退；可在设置「Web 搜索」面板调整优先级或回退策略`);
    }
    const officialAttempt = { key: "official", provider: "builtin-deepseek-official", route: officialFallbackRoute };
    try {
      const { result, meta } = await executeAttempt(officialAttempt, request, signal);
      recordAudit({
        ...meta,
        query: request.query,
        fallback: `${chainNote}；已自动回退内置官方方案（Anthropic Messages + web_search_20250305）`,
        attempts: failures
      });
      return result;
    } catch (error) {
      throw new Error(`session-follow: ${chainNote}；已自动回退内置官方方案（Anthropic Messages + web_search_20250305），但回退也失败：${safeErrorText(error)}`);
    }
  };

  ctx.web.registerSearchProvider({
    id: PROVIDER_ID,
    available() {
      return true;
    },
    async search(request, signal) {
      const runtime = readRuntime();
      if (runtime.mode === "model-follow") {
        const binding = currentModelBinding();
        if (!binding || binding.missing === true) {
          throw new Error(
            `session-follow: 无法跟随当次模型：${binding?.reason ?? "没有本次工具执行绑定"}；已拒绝猜测线路。` +
              "请通过在正常会话中调用 web_search 发起搜索"
          );
        }
        if (request.llmProvider !== undefined && request.llmProvider !== binding.provider) {
          throw new Error("session-follow: 搜索请求的 llmProvider 与当次工具调用的模型请求上下文不一致，已拒绝发送");
        }
        let outcome;
        try {
          outcome = await executeModelFollow(
            ctx,
            { provider: binding.provider, model: binding.model },
            {
              query: request.query,
              ...(request.maxResults !== undefined ? { maxResults: request.maxResults } : {}),
              llmProvider: binding.provider
            },
            signal
          );
        } catch (error) {
          // Upstream failures must leave the same safe routing metadata as a
          // successful call plus the already-redacted status/diagnostic.
          if (error && typeof error === "object" && error.audit && typeof error.audit === "object") {
            recordAudit({ ...error.audit, query: request.query });
          }
          throw error;
        }
        recordAudit({ ...outcome.meta, query: request.query });
        return outcome.result;
      }
      return runLegacySearch(request, signal);
    }
  });

  // Optional wiring: when a webServer exists (web profile), serve the settings
  // panel's JSON API under /web-search/*. Missing webServer (tests, non-web
  // profiles) simply never fires this injection.
  ctx.inject?.(["webServer"], (sctx) => {
    sctx.effect?.(() => sctx.webServer.register({
      kind: "prefix",
      path: "/web-search",
      handler: (req, res) => {
        const send = (code, payload) => {
          res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify(payload));
        };
        const readBody = () => new Promise((resolve) => {
          let data = "";
          req.on("data", (chunk) => { data += chunk; });
          req.on("end", () => {
            try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); }
          });
        });
        (async () => {
          try {
            const url = new URL(req.url, "http://dsh.local");
            const subPath = url.pathname.replace(/^\/web-search\/?/, "");
            const body = req.method === "POST" ? await readBody() : {};
            const out = await handleApiRequest({ method: req.method ?? "GET", subPath, body, io });
            send(out.code, out.body);
          } catch (error) {
            send(500, { error: String((error && error.message) || error) });
          }
        })();
      }
    }), "web-search-session-follow: settings api route");
  });

  /** Route summaries for the settings panel (booleans only — no secret values). */
  const routeSummaries = async () => {
    const credentials = ctx.get("credentials");
    const summaries = {};
    for (const [key, raw] of Object.entries(routes)) {
      try {
        const normalized = normalizeRoute(raw);
        const hit = await resolveKey(normalized, credentials);
        summaries[key] = {
          protocol: normalized.protocol,
          baseURL: normalized.baseURL,
          apiKeyEnv: normalized.apiKeyEnv,
          model: normalized.model ?? null,
          hasKey: hit !== undefined
        };
      } catch (error) {
        summaries[key] = {
          protocol: raw?.protocol ?? "anthropic-web-search",
          baseURL: raw?.baseURL ?? null,
          apiKeyEnv: raw?.apiKeyEnv ?? null,
          model: raw?.model ?? null,
          hasKey: false,
          invalid: errorMessage(error)
        };
      }
    }
    return summaries;
  };

  const runFixedModelProbe = async (descriptor, provider, model, testKind) => {
    const query = testKind === "fixed-model"
      ? "dsh web search fixed-model test"
      : "dsh web search follow-session test";
    const base = {
      testKind,
      provider: descriptor.provider,
      model: descriptor.model,
      actualModel: descriptor.actualModel,
      source: descriptor.source,
      routeKind: descriptor.routeKind,
      endpointClass: descriptor.endpointClass,
      endpoint: descriptor.endpoint,
      line: descriptor.line,
      extraModelCall: descriptor.extraModelCall,
      searchModel: descriptor.searchModel,
      sessionContext: testKind === "fixed-model" ? "none" : "verified-session"
    };
    try {
      const outcome = await executeModelFollow(
        ctx,
        { provider, model },
        { query, maxResults: 10, llmProvider: provider },
        AbortSignal.timeout(30_000)
      );
      recordAudit({ ...outcome.meta, query, test: true });
      return {
        ok: true,
        ...base,
        total: outcome.result.sources.length,
        samples: outcome.result.sources.slice(0, 3).map((s) => ({ url: s.url, title: s.title ?? null }))
      };
    } catch (error) {
      if (error && typeof error === "object" && error.audit && typeof error.audit === "object") {
        recordAudit({ ...error.audit, query, test: true });
      }
      return { ok: false, ...base, error: safeErrorText(error) };
    }
  };

  /**
   * A test result must always name its line, even when routing could not be
   * resolved. Keep the same fields as a resolved result with explicit
   * placeholders instead of returning only an error string.
   */
  const unresolvedTestResult = ({
    testKind,
    provider = null,
    model = null,
    error,
    sessionVerified = false,
    sessionId,
    boundProvider,
    boundModel
  }) => {
    const message = safeErrorText(error);
    return {
      ok: false,
      testKind,
      provider: provider ?? null,
      model: model ?? null,
      actualModel: null,
      source: "unresolved",
      routeKind: "unresolved",
      endpointClass: "unresolved",
      endpoint: null,
      line: `线路未解析：${message}`,
      extraModelCall: null,
      searchModel: null,
      sessionContext: testKind === "fixed-model" ? "none" : sessionVerified ? "verified-session" : "unverified",
      ...(sessionVerified ? { sessionVerified: true } : { sessionVerified: false }),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(boundProvider !== undefined ? { boundProvider } : {}),
      ...(boundModel !== undefined ? { boundModel } : {}),
      error: message
    };
  };

  const io = {
    getConfig: async () => {
      const runtime = readRuntime();
      const sources = await listMagpieSources(ctx);
      return {
        mode: runtime.mode,
        modeSource: runtime.modeSource,
        priority: runtime.priority,
        fallback: runtime.fallback,
        routes: await routeSummaries(),
        modes: [
          { id: "model-follow", label: "跟随当次模型（硬分流）" },
          { id: "priority-chain", label: "旧优先级链（兼容）" }
        ],
        modelFollow: {
          active: runtime.mode === "model-follow",
          label: "按本次模型调用的实际 {provider, model} 硬分流",
          legacyRelation: "priority-chain 才使用下方优先级与回退设置；model-follow 下旧 priority/fallback 与任何旧 Magpie 路由都不参与搜索线路或回退，仅保留用于兼容和固定路由测试。",
          magpieSources: sources.sources,
          magpieErrors: sources.errors,
          ...(sources.error !== undefined ? { discoveryError: sources.error } : {}),
          nativeRoute: {
            provider: NATIVE_SEARCH_PROVIDER_ID,
            routeKind: "native-deepseek-search-api",
            endpointClass: "native-deepseek-search-api",
            label: "DSH 内置直连 Search API（deepseek-search-api，不额外调用模型）"
          },
          tests: {
            fixedModel: "独立固定 provider/model，不使用会话或旧优先级/回退；显示实际模型与线路。",
            follow: "仅使用服务端核验的真实活动会话及其实际 requestContext；客户端提交的 provider/model 被忽略。"
          }
        }
      };
    },
    persist: (patch) => saveRuntimeConfig(root, patch),
    testRun: async (key) => {
      if (key === "session") {
        return {
          ok: false,
          key,
          testKind: "fixed-route",
          error: "session 是跟随键，固定路由测试没有会话上下文；请使用固定模型测试或跟随测试"
        };
      }
      const [attempt] = planAttempts([key], undefined, routes);
      if (attempt === undefined) return { ok: false, key, testKind: "fixed-route", error: `未知路由 "${key}"` };
      if (!attempt.ok) return { ok: false, key, testKind: "fixed-route", error: attempt.reason };
      const model = routeTestModel(attempt);
      const endpoint = routeTestEndpoint(attempt);
      const common = {
        key,
        testKind: "fixed-route",
        provider: attempt.provider,
        model: model ?? null,
        protocol: attempt.route.protocol,
        routeKind: "legacy-route",
        endpointClass: attempt.route.protocol,
        endpoint: endpoint ?? null,
        line: `固定路由 ${key}（${attempt.route.protocol} → ${endpoint ?? "?"}；model=${model ?? "未指定"}）`,
        sessionContext: "none"
      };
      try {
        const query = "dsh web search fixed-route test";
        const { result, meta } = await executeAttempt(attempt, { query }, AbortSignal.timeout(30_000));
        recordAudit({ ...meta, query, fallback: false, test: true });
        return {
          ok: true,
          ...common,
          provider: meta.provider,
          model: meta.model,
          endpoint: meta.endpoint,
          total: result.sources.length,
          samples: result.sources.slice(0, 3).map((s) => ({ url: s.url, title: s.title ?? null }))
        };
      } catch (error) {
        return { ok: false, ...common, error: safeErrorText(error) };
      }
    },
    testModelFollowFixed: async ({ provider, model }) => {
      let descriptor;
      try {
        descriptor = resolveModelFollowRoute(ctx, provider, model).descriptor;
      } catch (error) {
        return unresolvedTestResult({ testKind: "fixed-model", provider, model, error });
      }
      const agents = ctx.get("agents");
      if (agents && typeof agents.withoutInitiator === "function") {
        return agents.withoutInitiator(() => runFixedModelProbe(descriptor, provider, model, "fixed-model"));
      }
      return runFixedModelProbe(descriptor, provider, model, "fixed-model");
    },
    testModelFollowFollow: async ({ sessionId }) => {
      if (readRuntime().mode !== "model-follow") {
        return unresolvedTestResult({
          testKind: "follow",
          error: "当前模式不是 model-follow；跟随测试只能验证 model-follow 的实际线路，请先切换模式"
        });
      }
      const agents = ctx.get("agents");
      const agent = agents && typeof agents.get === "function" ? agents.get(sessionId) : undefined;
      if (agent === undefined || agent === null) {
        return unresolvedTestResult({
          testKind: "follow",
          error: "找不到该活动会话；设置页 HTTP 请求本身没有模型上下文，不能用默认模型或客户端填写的 model 冒充当前会话"
        });
      }
      let context;
      try {
        context = agent.session?.requestContext?.();
      } catch {
        context = undefined;
      }
      if (context === null || typeof context !== "object" ||
          typeof context.provider !== "string" || context.provider.trim() === "" ||
          typeof context.model !== "string" || context.model.trim() === "") {
        return unresolvedTestResult({
          testKind: "follow",
          sessionId,
          error: "该会话尚无已发送模型请求的实际 provider/model；不会借用其他会话或填入默认模型"
        });
      }
      const provider = context.provider;
      const model = context.model;
      let descriptor;
      try {
        descriptor = resolveModelFollowRoute(ctx, provider, model).descriptor;
      } catch (error) {
        return unresolvedTestResult({
          testKind: "follow",
          sessionId,
          provider,
          model,
          error,
          sessionVerified: true,
          boundProvider: provider,
          boundModel: model
        });
      }
      const run = () => runFixedModelProbe(descriptor, provider, model, "follow");
      const result = agents && typeof agents.withInitiator === "function"
        ? await agents.withInitiator(agent, run)
        : await run();
      return {
        ...result,
        testKind: "follow",
        sessionVerified: true,
        sessionId,
        boundProvider: provider,
        boundModel: model
      };
    }
  };
}
