import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-tool-execution model binding for v0.3.0 model-follow routing.
 *
 * DSH 0.4.0-rc.2 exposes `tools/execute` as a public waterfall. The listener in
 * index.js snapshots `exec.agent.session.requestContext()` *before* the tool body
 * runs and carries that immutable snapshot in AsyncLocalStorage. The built-in
 * web_search tool only forwards `llmProvider` to `ctx.web.search`; this store is
 * how the full {provider, model} of that exact model request reaches the search
 * provider without changing the installed tool or consulting a global "current"
 * session / picker value.
 */
const modelBindingStorage = new AsyncLocalStorage();

/**
 * Snapshot the model request context of the Agent that owns one tool call.
 * Never falls back to requestHeader, model.current(), a dropdown, or a global
 * last-selected value: absence makes model-follow fail closed.
 *
 * @param {object|undefined} agent `exec.agent` from the tools/execute waterfall
 * @returns {Readonly<{provider: string, model: string, sessionId?: string}> | Readonly<{missing: true, reason: string}>}
 */
export function captureModelBinding(agent) {
	if (agent === undefined || agent === null) {
		return Object.freeze({ missing: true, reason: "工具调用没有所属 Agent/会话" });
	}
	let context;
	try {
		context = agent.session?.requestContext?.();
	} catch {
		return Object.freeze({ missing: true, reason: "读取会话的实际模型请求上下文失败" });
	}
	if (context === null || typeof context !== "object") {
		return Object.freeze({ missing: true, reason: "会话尚无已发送的模型请求上下文" });
	}
	const { provider, model } = context;
	if (typeof provider !== "string" || provider.trim() === "") {
		return Object.freeze({ missing: true, reason: "会话的模型请求上下文缺少 provider" });
	}
	if (typeof model !== "string" || model.trim() === "") {
		return Object.freeze({ missing: true, reason: "会话的模型请求上下文缺少 model" });
	}
	const sessionId = agent.session?.id;
	return Object.freeze({
		provider,
		model,
		...(typeof sessionId === "string" && sessionId !== "" ? { sessionId } : {})
	});
}

/** Run the rest of one tool dispatch under its captured model binding. */
export function runWithModelBinding(binding, operation) {
	return modelBindingStorage.run(binding, operation);
}

/** The binding captured for the currently executing tool dispatch, if any. */
export function currentModelBinding() {
	return modelBindingStorage.getStore();
}

/**
 * Exported for tests and for host-side callers that need to exercise the same
 * immutable dispatch scope without running the whole tool registry.
 */
export function withModelBinding(binding, operation) {
	return modelBindingStorage.run(binding, operation);
}
