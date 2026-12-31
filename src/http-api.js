/**
 * Pure request router for the `/web-search/*` settings API consumed by the
 * client settings panel (same shape as pin-session's pin-http.js so tests
 * need no HTTP). All impure edges are injected via `io`:
 *   - getConfig(): async → full view {mode, priority, fallback, routes, modelFollow}
 *   - persist(patch): async → saved {mode?, priority, fallback}
 *   - testRun(key): async → fixed-route result (legacy `{key}` request)
 *   - testModelFollowFixed({provider, model}): async → fixed-model result
 *   - testModelFollowFollow({sessionId}): async → verified-session follow result
 */

const MODES = new Set(["model-follow", "priority-chain"]);

/** Validation/early failure still names an explicit (unresolved) line. */
function unresolvedTestBody(testKind, error, { provider = null, model = null } = {}) {
  return {
    ok: false,
    testKind,
    provider,
    model,
    actualModel: null,
    source: "unresolved",
    routeKind: "unresolved",
    endpointClass: "unresolved",
    endpoint: null,
    line: `线路未解析：${error}`,
    extraModelCall: null,
    searchModel: null,
    sessionContext: testKind === "fixed-model" ? "none" : "unverified",
    ...(testKind === "follow" ? { sessionVerified: false } : {}),
    error
  };
}

/**
 * Handle one API request.
 * @param {{method: string, subPath: string, body: unknown, io: object}} input
 * @returns {Promise<{code: number, body: unknown}>}
 */
export async function handleApiRequest({ method, subPath, body, io }) {
  if (method === "GET" && subPath === "config") {
    return { code: 200, body: await io.getConfig() };
  }
  if (method === "POST" && subPath === "config") {
    const patch = {};
    if (body?.mode !== undefined) {
      if (!MODES.has(body.mode)) {
        return { code: 400, body: { error: `mode 仅支持 model-follow | priority-chain，收到 "${String(body.mode)}"` } };
      }
      patch.mode = body.mode;
    }
    if (body?.priority !== undefined) {
      if (!Array.isArray(body.priority)) {
        return { code: 400, body: { error: "priority 必须是路由 key 字符串数组" } };
      }
      patch.priority = body.priority;
    }
    if (body?.fallback !== undefined) {
      if (body.fallback !== "official" && body.fallback !== "none") {
        return { code: 400, body: { error: `fallback 仅支持 official | none，收到 "${body.fallback}"` } };
      }
      patch.fallback = body.fallback;
    }
    if (Object.keys(patch).length === 0) {
      return { code: 400, body: { error: "请求体没有可识别的字段（mode / priority / fallback）" } };
    }
    const saved = await io.persist(patch);
    return { code: 200, body: { ok: true, ...(await io.getConfig()), ...saved } };
  }
  if (method === "POST" && subPath === "test") {
    const kind = body?.kind ?? (body?.key !== undefined ? "route" : undefined);
    if (kind === "route") {
      const key = typeof body?.key === "string" ? body.key.trim() : "";
      if (key.length === 0) {
        return { code: 400, body: { error: "缺少 key（要测试的路由名）" } };
      }
      return { code: 200, body: await io.testRun(key) };
    }
    if (kind === "model-follow-fixed") {
      const provider = typeof body?.provider === "string" ? body.provider.trim() : "";
      // Preserve the full model ID. Only surrounding whitespace from a text
      // input is trimmed; internal slashes, case and version text stay intact.
      const model = typeof body?.model === "string" ? body.model.trim() : "";
      if (provider === "" || model === "") {
        const error = "固定模型测试需要明确填写 provider 与完整 model";
        return { code: 400, body: unresolvedTestBody("fixed-model", error, { provider: provider || null, model: model || null }) };
      }
      if (typeof io.testModelFollowFixed !== "function") {
        const error = "当前 Host 未接入固定模型测试";
        return { code: 501, body: unresolvedTestBody("fixed-model", error, { provider, model }) };
      }
      return { code: 200, body: await io.testModelFollowFixed({ provider, model }) };
    }
    if (kind === "model-follow-follow") {
      const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      if (sessionId === "") {
        const error = "跟随测试需要真实会话身份（sessionId）；设置页 HTTP 请求本身没有模型会话上下文";
        return { code: 400, body: unresolvedTestBody("follow", error) };
      }
      if (typeof io.testModelFollowFollow !== "function") {
        const error = "当前 Host 未接入跟随测试";
        return { code: 501, body: unresolvedTestBody("follow", error) };
      }
      // Deliberately pass only the session identity. Client-supplied provider /
      // model / llmProvider fields are never forwarded to the Host binding.
      return { code: 200, body: await io.testModelFollowFollow({ sessionId }) };
    }
    return { code: 400, body: { error: `未知测试类型 "${String(kind)}"（支持 route | model-follow-fixed | model-follow-follow）` } };
  }
  return { code: 404, body: { error: `未知接口 ${method} /web-search/${subPath}` } };
}
