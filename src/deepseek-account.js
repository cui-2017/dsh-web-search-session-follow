import { buildBody, DEFAULT_BASE_URL, mapResponse, normalizeRoute } from "./protocol.js";

// Match DSH's native Messages search defaults. Account chat model IDs can
// be aliases that the search endpoint does not accept. No user route or
// gateway configuration participates in this credential's destination.
const endpoint = `${DEFAULT_BASE_URL}/messages`;
const model = "deepseek-v4-flash";
const route = normalizeRoute();

export async function searchWithAccount(ctx, query, signal, userAgent) {
	const auth = ctx.get("deepseekAuth");
	if (auth?.routeKind?.("deepseek-account") !== "account") {
		throw new Error("session-follow: DSH 未提供 DeepSeek 账号搜索授权。");
	}
	const grant = await auth.authorize({
		consumer: "web-search-session-follow",
		accepts: ["account"],
		billing: "account",
		route: "deepseek-account",
		destination: { url: endpoint }
	}, signal);
	if (grant?.kind !== "account" || grant.endpoint !== endpoint) {
		throw new Error("session-follow: 无法取得 DeepSeek 官方搜索授权，请检查账号登录状态。");
	}
	const live = signal && grant.revoked ? AbortSignal.any([signal, grant.revoked]) : signal ?? grant.revoked;
	live?.throwIfAborted();
	const response = await fetch(endpoint, {
		method: "POST",
		redirect: "error",
		signal: live,
		headers: {
			...grant.headers,
			"anthropic-version": route.apiVersion,
			"content-type": "application/json",
			accept: "application/json",
			"user-agent": userAgent
		},
		body: JSON.stringify({ ...buildBody(model, query, route), thinking: { type: "disabled" } })
	});
	if (!response.ok) {
		// Never include server-supplied text or authorization headers in errors.
		try { await response.body?.cancel(); } catch { /* preserve the HTTP status */ }
		if (response.status === 401) {
			try { await grant.reject?.(); } catch { /* preserve the login guidance */ }
			throw new Error("session-follow: DeepSeek 账号授权已失效（HTTP 401），请重新登录。");
		}
		throw new Error(`session-follow: DeepSeek 服务端搜索失败（HTTP ${response.status}）。`);
	}
	const payload = await response.json();
	live?.throwIfAborted();
	return {
		result: mapResponse(payload),
		meta: { provider: "deepseek-account", key: "session", protocol: route.protocol, model, endpoint }
	};
}
