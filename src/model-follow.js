import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
	buildBody,
	DEFAULT_API_VERSION,
	DEFAULT_MAX_TOKENS,
	DEFAULT_MAX_USES,
	mapResponse,
	resolveKey
} from "./protocol.js";

export const MAGPIE_PLUGIN_NAME = "dsh-magpie-connect";
export const PI_AI_PLUGIN_NAME = "@deepseek-ai/dsh-llm-pi-ai";
export const NATIVE_SEARCH_PROVIDER_ID = "deepseek-search-api";
const DEFAULT_MAGPIE_BASE_URL = "http://127.0.0.1:3425/v1";
const USER_AGENT = "dsh-web-search-session-follow/0.3.0";
const UPSTREAM_ERROR_READ_LIMIT_BYTES = 32 * 1024;
const DIAGNOSTIC_MESSAGE_MAX = 240;
const DIAGNOSTIC_ID_MAX = 120;

function dshHome() {
	const env = process.env.DSH_HOME;
	return typeof env === "string" && env.trim() !== "" ? resolve(env) : join(homedir(), ".dsh");
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Normalize a configured API base URL without changing its host or port.
 * Query/fragment and trailing slashes are not part of a base; embedded
 * credentials are rejected so they can never reach headers, audit, or errors.
 */
export function normalizeBaseUrl(raw) {
	if (typeof raw !== "string" || raw.trim() === "") {
		throw new Error("缺少有效的网关地址");
	}
	let url;
	try {
		url = new URL(raw.trim());
	} catch {
		throw new Error("网关地址不是有效 URL");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("网关地址必须使用 http(s)");
	}
	if (url.username !== "" || url.password !== "") {
		throw new Error("网关地址不能内嵌用户名或密码");
	}
	const path = url.pathname.replace(/\/+$/u, "");
	return `${url.origin}${path}`;
}

/**
 * The Messages endpoint for one Magpie source.
 *
 * - The dsh-magpie-connect plugin's own search implementation appends
 *   `/messages` to its configured versioned base (default .../v1).
 * - A pi-ai provider whose protocol is `anthropic-messages` is consumed by the
 *   Anthropic SDK, which appends `/v1/messages` to its configured base URL.
 *   Other pi-ai protocols use a versioned OpenAI-style base, so `/messages` is
 *   appended to the base itself.
 *
 * Only path suffixes are added. Host, port, and the configured path prefix are
 * never re-derived or swapped.
 */
export function messagesEndpointFor(baseUrl, { via, api } = {}) {
	const base = normalizeBaseUrl(baseUrl);
	if (via === "llm-pi-ai" && api === "anthropic-messages") return `${base}/v1/messages`;
	return `${base}/messages`;
}

function readSettingsFile(path) {
	let text;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if (error && error.code === "ENOENT") return { exists: false };
		return { exists: true, error: "设置文件无法读取" };
	}
	try {
		const parsed = JSON.parse(text);
		if (!isPlainObject(parsed)) return { exists: true, error: "设置文件内容不是对象" };
		return { exists: true, value: parsed };
	} catch {
		return { exists: true, error: "设置文件不是有效 JSON" };
	}
}

function pageOverrides(parsed) {
	const page = {};
	if (Object.hasOwn(parsed, "baseUrl") && parsed.baseUrl !== undefined) {
		if (typeof parsed.baseUrl !== "string" || parsed.baseUrl.trim() === "") {
			throw new Error("设置文件中的 baseUrl 无效");
		}
		page.baseUrl = normalizeBaseUrl(parsed.baseUrl);
	}
	if (Object.hasOwn(parsed, "apiKey") && parsed.apiKey !== undefined) {
		if (typeof parsed.apiKey !== "string" || parsed.apiKey.trim() === "") {
			throw new Error("设置文件中的 apiKey 无效");
		}
		page.apiKey = parsed.apiKey.trim();
	}
	return page;
}

/**
 * Read the same page-settings override the Magpie plugin's SettingsStore uses:
 * `<dataDir>/settings.json` wins per field over the patch config, with the
 * pre-0.5 legacy file consulted only for the default data directory. A present
 * but unreadable file is an error rather than a silent fallback to a stale
 * endpoint or credential.
 */
function readMagpiePageSettings(configuredDataDir) {
	const defaultDir = join(dshHome(), "storages", "magpie-connect");
	const dataDir = typeof configuredDataDir === "string" && configuredDataDir.trim() !== ""
		? configuredDataDir
		: defaultDir;
	const primary = readSettingsFile(join(dataDir, "settings.json"));
	if (primary.exists) {
		if (primary.error !== undefined) throw new Error(primary.error);
		return pageOverrides(primary.value);
	}
	if (configuredDataDir === undefined) {
		const legacy = readSettingsFile(join(homedir(), ".dsh-magpie-connect", "settings.json"));
		if (legacy.exists) {
			if (legacy.error !== undefined) throw new Error(legacy.error);
			return pageOverrides(legacy.value);
		}
	}
	return {};
}

function enabled(entry) {
	try {
		return entry?.disabled !== true;
	} catch {
		return false;
	}
}

function entryName(entry) {
	return entry?.options?.name;
}

function pluginConfig(entry) {
	const config = entry?.options?.config;
	return isPlainObject(config) ? config : {};
}

/**
 * Discover Magpie bindings from the live Loader entries, keyed by DSH provider
 * identity. Magpie-owned adapters (dsh-magpie-connect, with their own runtime
 * page settings) establish the known local Magpie gateway origins. A pi-ai
 * custom provider is bound as a Magpie source only when its own configured
 * baseURL has that exact origin; its own baseURL, protocol, and credential
 * reference are retained in the binding. Model names, slashes, catalogs,
 * priority lists, and legacy `routes` are never consulted.
 *
 * @param {object} ctx plugin context; `ctx.get("loader")` provides live entries
 * @returns {{bindings: Map<string, object>, errors: Array<{provider?: string, message: string}>, fatal?: string}}
 */
export function discoverMagpieSources(ctx) {
	const bindings = new Map();
	const errors = [];
	let loader;
	try {
		loader = ctx?.get?.("loader");
	} catch {
		loader = undefined;
	}
	if (!loader || typeof loader.entries !== "function") {
		return {
			bindings,
			errors,
			fatal: "无法读取 DSH 已加载插件配置，不能确认当前模型是否属于 Magpie 来源；已拒绝猜测线路"
		};
	}
	let entries;
	try {
		entries = [...loader.entries()].filter(enabled);
	} catch {
		return {
			bindings,
			errors,
			fatal: "读取 DSH 已加载插件配置失败，不能确认当前模型是否属于 Magpie 来源；已拒绝猜测线路"
		};
	}

	const gatewayOrigins = new Set();
	const magpieEntries = entries.filter((entry) => entryName(entry) === MAGPIE_PLUGIN_NAME);
	for (const entry of magpieEntries) {
		const cfg = pluginConfig(entry);
		const provider = typeof cfg.providerId === "string" && cfg.providerId.trim() !== ""
			? cfg.providerId
			: MAGPIE_PLUGIN_NAME;
		const patchBaseRaw = cfg.baseUrl ?? DEFAULT_MAGPIE_BASE_URL;
		let patchBase;
		try {
			patchBase = normalizeBaseUrl(patchBaseRaw);
			gatewayOrigins.add(new URL(patchBase).origin);
		} catch (error) {
			patchBase = undefined;
			const message = error instanceof Error ? error.message : "网关地址无效";
			errors.push({ provider, message });
			bindings.set(provider, { provider, source: "magpie", via: "dsh-magpie-connect", invalidError: message });
			continue;
		}
		if (bindings.has(provider)) {
			const message = `provider "${provider}" 同时出现在多个 Magpie 来源配置中，无法唯一绑定`;
			errors.push({ provider, message });
			bindings.set(provider, { provider, source: "magpie", via: "dsh-magpie-connect", invalidError: message });
			continue;
		}
		try {
			const page = readMagpiePageSettings(cfg.dataDir);
			const baseUrl = page.baseUrl ?? patchBase;
			const origin = new URL(baseUrl).origin;
			gatewayOrigins.add(origin);
			const patchKey = typeof cfg.apiKey === "string" ? cfg.apiKey.trim() : "";
			const apiKey = page.apiKey ?? patchKey;
			bindings.set(provider, {
				provider,
				source: "magpie",
				via: "dsh-magpie-connect",
				baseURL: baseUrl,
				endpoint: messagesEndpointFor(baseUrl, { via: "dsh-magpie-connect" }),
				apiKey
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : "Magpie 运行时设置无效";
			errors.push({ provider, message });
			bindings.set(provider, {
				provider,
				source: "magpie",
				via: "dsh-magpie-connect",
				baseURL: patchBase,
				endpoint: `${patchBase}/messages`,
				invalidError: message
			});
		}
	}

	for (const entry of entries) {
		if (entryName(entry) !== PI_AI_PLUGIN_NAME) continue;
		const providers = pluginConfig(entry).providers;
		if (!isPlainObject(providers)) continue;
		for (const [provider, profile] of Object.entries(providers)) {
			if (typeof provider !== "string" || provider.trim() === "" || !isPlainObject(profile)) continue;
			const rawBase = profile.baseURL;
			if (typeof rawBase !== "string" || rawBase.trim() === "") continue;
			let baseURL;
			try {
				baseURL = normalizeBaseUrl(rawBase);
			} catch {
				continue;
			}
			if (!gatewayOrigins.has(new URL(baseURL).origin)) continue;
			if (bindings.has(provider)) {
				const message = `provider "${provider}" 同时出现在多个 Magpie 来源配置中，无法唯一绑定`;
				errors.push({ provider, message });
				bindings.set(provider, { provider, source: "magpie", via: "llm-pi-ai", invalidError: message });
				continue;
			}
			const credentialRef = typeof profile.apiKeyEnv === "string" && profile.apiKeyEnv.trim() !== "" ? profile.apiKeyEnv.trim() : undefined;
			bindings.set(provider, {
				provider,
				source: "magpie",
				via: "llm-pi-ai",
				...typeof profile.api === "string" ? { api: profile.api } : {},
				baseURL,
				endpoint: messagesEndpointFor(baseURL, { via: "llm-pi-ai", api: profile.api }),
				// pi-ai resolves only `apiKeyEnv` through credentials/environment;
				// a literal profile.apiKey is not used by the real plugin and
				// must never override apiKeyEnv here.
				...(credentialRef !== undefined ? { credentialRef } : {})
			});
		}
	}

	return { bindings, errors };
}

async function resolveMagpieKey(ctx, binding) {
	if (binding.via === "dsh-magpie-connect") {
		return typeof binding.apiKey === "string" && binding.apiKey !== "" ? binding.apiKey : undefined;
	}
	if (binding.via === "llm-pi-ai") {
		// Match the real DSH pi-ai profile semantics: only the credential
		// reference `apiKeyEnv` is resolved (credentials service -> env). A
		// literal profile apiKey has no role and must not shadow it.
		if (typeof binding.credentialRef !== "string" || binding.credentialRef === "") return undefined;
		const key = await resolveKey({ apiKeyEnv: binding.credentialRef }, ctx?.get?.("credentials"));
		return key !== undefined && key !== "" ? key : undefined;
	}
	return undefined;
}

/**
 * Safe, serializable description of the selected line. Never contains a
 * credential, an Authorization header, or an auth reference.
 */
export function safeRouteDescription(provider, model, binding) {
	if (binding !== undefined) {
		return {
			source: "magpie",
			provider,
			model,
			routeKind: "magpie-messages",
			endpointClass: "magpie-messages",
			endpoint: binding.endpoint ?? null,
			via: binding.via,
			sourceProvider: provider,
			line: `Magpie 来源 ${provider} → /messages 消息端点${binding.endpoint ? `（${binding.endpoint}）` : ""}`,
			extraModelCall: true,
			actualModel: model,
			searchModel: model
		};
	}
	return {
		source: "native",
		provider,
		model,
		routeKind: "native-deepseek-search-api",
		endpointClass: "native-deepseek-search-api",
		endpoint: NATIVE_SEARCH_PROVIDER_ID,
		via: "dsh-web-deepseek-api",
		sourceProvider: provider,
		line: `DSH 原生内置直连 Search API（deepseek-search-api）；路由键 ${provider}/${model}，不调用该模型`,
		extraModelCall: false,
		actualModel: null,
		searchModel: null
	};
}

/**
 * Resolve the hard split for a provider identity. Returns a safe descriptor for
 * tests/UI plus the internal Magpie binding when applicable.
 */
export function resolveModelFollowRoute(ctx, provider, model) {
	if (typeof provider !== "string" || provider.trim() === "") {
		throw new Error("session-follow: 当前模型缺少 provider，无法决定搜索线路");
	}
	if (typeof model !== "string" || model.trim() === "") {
		throw new Error("session-follow: 当前模型缺少完整 model ID，无法决定搜索线路");
	}
	const discovered = discoverMagpieSources(ctx);
	if (discovered.fatal !== undefined) throw new Error(`session-follow: ${discovered.fatal}`);
	const binding = discovered.bindings.get(provider);
	if (binding !== undefined && binding.invalidError !== undefined) {
		throw new Error(`session-follow: Magpie 来源 "${provider}" 配置不可用：${binding.invalidError}。未切换其他线路`);
	}
	const descriptor = safeRouteDescription(provider, model, binding);
	return { descriptor, binding };
}

function abortError(error, signal) {
	return signal?.aborted === true || (error instanceof Error && error.name === "AbortError");
}

function truncateDiagnostic(text, max) {
	const value = String(text ?? "");
	if (value.length <= max) return value;
	if (max <= 1) return value.slice(0, Math.max(0, max));
	return `${value.slice(0, max - 1)}…`;
}

/**
 * Redact a resolved credential plus generic Authorization / Bearer / x-api-key
 * patterns from text that may be echoed into errors, audit, or logs. Also
 * removes control characters and collapses whitespace.
 */
export function redactSensitiveText(input, secrets = []) {
	let out = String(input ?? "");
	out = out.replace(/\bauthorization\b[\\"']*\s*[:=]\s*[\\"']*[^,;}\]"'\n\r]+/gi, "[redacted]");
	out = out.replace(/\bx-api-key\b[\\"']*\s*[:=]\s*[\\"']*[^,;}\]"'\n\r]+/gi, "[redacted]");
	out = out.replace(/\bapi[_-]?key\b[\\"']*\s*[:=]\s*[\\"']*[^,;}\]"'\n\r]+/gi, "[redacted]");
	out = out.replace(/\bbearer\s+[^\s,;}\]"'\\]+/gi, "[redacted]");
	const variants = new Set();
	for (const secret of secrets) {
		if (typeof secret !== "string" || secret.length === 0) continue;
		variants.add(secret);
		const trimmed = secret.trim();
		if (trimmed.length > 0) variants.add(trimmed);
		try {
			for (const form of [secret, trimmed]) {
				if (form.length > 0) variants.add(encodeURIComponent(form));
			}
		} catch {
			// A lone surrogate has no percent-encoded form; exact forms still apply.
		}
	}
	for (const variant of [...variants].sort((a, b) => b.length - a.length)) {
		out = out.split(variant).join("[redacted]");
	}
	return out.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim();
}

/**
 * Read at most `maxBytes` of an upstream error body so a hostile or huge
 * response cannot grow diagnostics or memory without bound. Cancels the rest
 * of the stream when available.
 */
async function readBoundedUpstreamText(response, maxBytes = UPSTREAM_ERROR_READ_LIMIT_BYTES) {
	try {
		if (response?.body && typeof response.body.getReader === "function") {
			const reader = response.body.getReader();
			const chunks = [];
			let total = 0;
			try {
				while (total < maxBytes) {
					const { done, value } = await reader.read();
					if (done) break;
					if (value === undefined || value === null) continue;
					const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
					const remaining = maxBytes - total;
					const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
					chunks.push(slice);
					total += slice.length;
					if (chunk.length > remaining) break;
				}
			} finally {
				try {
					await reader.cancel();
				} catch {
					// Stream already closed or not cancelable; the bounded prefix is enough.
				}
			}
			const merged = new Uint8Array(total);
			let offset = 0;
			for (const chunk of chunks) {
				merged.set(chunk, offset);
				offset += chunk.length;
			}
			return new TextDecoder().decode(merged);
		}
		if (typeof response?.text === "function") {
			return String(await response.text()).slice(0, maxBytes);
		}
	} catch {
		// A status-only diagnostic remains safe and useful when the body cannot be read.
	}
	return "";
}

/**
 * Extract only allowlisted, bounded, redacted upstream diagnostic fields.
 * JSON: error.type / error.code / error.message, top-level error string,
 * type/code/message. Non-JSON: a cleaned, truncated short text. Arbitrary
 * response bodies are never copied wholesale.
 */
export function extractMagpieErrorDiagnostic(response, apiKey, rawText) {
	const secrets = typeof apiKey === "string" && apiKey !== "" ? [apiKey] : [];
	const safeField = (value, max = DIAGNOSTIC_MESSAGE_MAX) => {
		if (typeof value !== "string" && typeof value !== "number") return undefined;
		const cleaned = truncateDiagnostic(redactSensitiveText(String(value), secrets), max);
		return cleaned === "" ? undefined : cleaned;
	};
	const diagnostic = {};
	try {
		const headers = response?.headers;
		if (headers && typeof headers.get === "function") {
			for (const name of ["request-id", "requestid", "x-request-id"]) {
				const raw = headers.get(name);
				const id = safeField(raw, DIAGNOSTIC_ID_MAX);
				if (id !== undefined) {
					diagnostic.requestId = id;
					break;
				}
			}
		}
	} catch {
		// Header lookup is best-effort; missing headers never change the failure.
	}
	let parsedOk = false;
	let parsed;
	try {
		parsed = JSON.parse(rawText);
		parsedOk = true;
	} catch {
		parsedOk = false;
	}
	if (parsedOk) {
		if (isPlainObject(parsed)) {
			let type;
			let code;
			let message;
			const error = parsed.error;
			if (isPlainObject(error)) {
				type = error.type;
				code = error.code;
				message = error.message;
			} else if (typeof error === "string") {
				message = error;
			}
			if (type === undefined) type = parsed.type;
			if (code === undefined) code = parsed.code;
			if (message === undefined) message = parsed.message;
			const safeType = safeField(type);
			const safeCode = safeField(code);
			const safeMessage = safeField(message);
			if (safeType !== undefined) diagnostic.type = safeType;
			if (safeCode !== undefined) diagnostic.code = safeCode;
			if (safeMessage !== undefined) diagnostic.message = safeMessage;
		}
	} else {
		const safeMessage = safeField(rawText);
		if (safeMessage !== undefined) diagnostic.message = safeMessage;
	}
	return diagnostic;
}

function formatDiagnosticForMessage(diagnostic) {
	const parts = [];
	if (diagnostic.type !== undefined) parts.push(`type=${diagnostic.type}`);
	if (diagnostic.code !== undefined) parts.push(`code=${diagnostic.code}`);
	if (diagnostic.message !== undefined) parts.push(`message=${JSON.stringify(diagnostic.message)}`);
	if (diagnostic.requestId !== undefined) parts.push(`requestId=${diagnostic.requestId}`);
	return parts.length > 0 ? `；${parts.join("；")}` : "";
}

function diagnosticAuditFields(diagnostic) {
	return {
		...(diagnostic.type !== undefined ? { errorType: diagnostic.type } : {}),
		...(diagnostic.code !== undefined ? { errorCode: diagnostic.code } : {}),
		...(diagnostic.message !== undefined ? { errorMessage: diagnostic.message } : {}),
		...(diagnostic.requestId !== undefined ? { requestId: diagnostic.requestId } : {})
	};
}

function magpieFailure(descriptor, message, auditExtra = {}) {
	const error = new Error(message);
	error.name = "MagpieSearchError";
	error.audit = {
		provider: descriptor.provider,
		model: descriptor.model,
		actualModel: descriptor.actualModel,
		source: descriptor.source,
		routeKind: descriptor.routeKind,
		endpointClass: descriptor.endpointClass,
		endpoint: descriptor.endpoint,
		protocol: "anthropic-web-search",
		extraModelCall: descriptor.extraModelCall,
		fallback: false,
		...auditExtra
	};
	return error;
}

async function searchViaMagpie(ctx, binding, descriptor, request, signal) {
	const apiKey = await resolveMagpieKey(ctx, binding);
	if (apiKey === undefined) {
		throw magpieFailure(descriptor,
			`session-follow: Magpie 来源 "${descriptor.provider}" 缺少可用凭据（model=${descriptor.model}）；` +
			"未切换其他来源",
			{ errorMessage: "缺少可用凭据" }
		);
	}
	signal?.throwIfAborted();
	const body = {
		...buildBody(descriptor.model, request.query, { maxTokens: DEFAULT_MAX_TOKENS, maxUses: DEFAULT_MAX_USES }),
		thinking: { type: "disabled" }
	};
	let response;
	try {
		response = await fetch(descriptor.endpoint, {
			method: "POST",
			redirect: "error",
			headers: {
				authorization: `Bearer ${apiKey}`,
				"x-api-key": apiKey,
				"anthropic-version": DEFAULT_API_VERSION,
				"content-type": "application/json",
				accept: "application/json",
				"user-agent": USER_AGENT
			},
			body: JSON.stringify(body),
			...(signal !== undefined ? { signal } : {})
		});
	} catch (error) {
		if (abortError(error, signal)) throw error;
		const name = error instanceof Error && error.name ? error.name : "request failed";
		const safeName = truncateDiagnostic(redactSensitiveText(name, [apiKey]), DIAGNOSTIC_ID_MAX) || "request failed";
		throw magpieFailure(descriptor,
			`session-follow: Magpie 来源 "${descriptor.provider}" 搜索请求失败（${safeName}；model=${descriptor.model}；endpoint=${descriptor.endpoint}）；未切换其他来源`
			,
			{ errorMessage: safeName }
		);
	}
	if (!response.ok) {
		// Keep bounded, allowlisted, redacted diagnostics only; never the raw body.
		const rawText = await readBoundedUpstreamText(response);
		const diagnostic = extractMagpieErrorDiagnostic(response, apiKey, rawText);
		const detail = formatDiagnosticForMessage(diagnostic);
		throw magpieFailure(descriptor,
			`session-follow: Magpie 来源 "${descriptor.provider}" 搜索失败（HTTP ${response.status}；` +
			`model=${descriptor.model}；endpoint=${descriptor.endpoint}${detail}）；未切换其他来源`,
			{ status: response.status, ...diagnosticAuditFields(diagnostic) }
		);
	}
	let result;
	try {
		const payload = await response.json();
		signal?.throwIfAborted();
		result = mapResponse(payload);
	} catch (error) {
		if (abortError(error, signal)) throw error;
		const detail = error instanceof Error && error.message.startsWith("session-follow:") ? `：${error.message}` : "";
		const safeDetail = truncateDiagnostic(
			redactSensitiveText(error instanceof Error ? error.message : "response parse failed", [apiKey]),
			DIAGNOSTIC_MESSAGE_MAX
		);
		throw magpieFailure(descriptor,
			`session-follow: Magpie 来源 "${descriptor.provider}" 的响应无法解析为搜索结果${detail}（未切换其他来源）`
			,
			{ errorMessage: safeDetail || "响应无法解析为搜索结果" }
		);
	}
	return result;
}

async function searchViaNative(ctx, descriptor, request, signal) {
	const registry = ctx?.web?.searchProviders;
	let native;
	if (registry && typeof registry.get === "function") native = registry.get(NATIVE_SEARCH_PROVIDER_ID);
	else if (registry && typeof registry === "object") native = registry[NATIVE_SEARCH_PROVIDER_ID];
	if (!native || typeof native.search !== "function") {
		throw new Error(
			`session-follow: DSH 原生搜索 provider "${NATIVE_SEARCH_PROVIDER_ID}" 未注册；` +
			"未回退到 Magpie 或其他搜索线路"
		);
	}
	if (typeof native.available === "function" && !native.available()) {
		throw new Error(
			`session-follow: DSH 原生搜索 provider "${NATIVE_SEARCH_PROVIDER_ID}" 当前不可用；` +
			"未回退到 Magpie 或其他搜索线路"
		);
	}
	const nativeRequest = {
		query: request.query,
		maxResults: request.maxResults,
		llmProvider: descriptor.provider
	};
	if (nativeRequest.maxResults === undefined) delete nativeRequest.maxResults;
	try {
		return await native.search(nativeRequest, signal);
	} catch (error) {
		if (abortError(error, signal)) throw error;
		const message = error instanceof Error && error.message ? error.message : String(error);
		throw new Error(`session-follow: DSH 原生直连 Search API 搜索失败（未切换其他线路）：${message}`);
	}
}

/**
 * Run one model-follow search or fixed/follow test probe.
 * No retry, no alternate provider, and cancellation only travels through the
 * supplied signal for this operation.
 */
export async function executeModelFollow(ctx, binding, request, signal) {
	if (typeof binding?.provider !== "string" || binding.provider.trim() === "" ||
		typeof binding?.model !== "string" || binding.model.trim() === "") {
		throw new Error("session-follow: 缺少本次模型调用的 provider/model 绑定，已拒绝猜测搜索线路");
	}
	if (request.llmProvider !== undefined && request.llmProvider !== binding.provider) {
		throw new Error("session-follow: 搜索请求的 llmProvider 与本次工具调用的模型绑定不一致，已拒绝发送");
	}
	const { descriptor, binding: magpie } = resolveModelFollowRoute(ctx, binding.provider, binding.model);
	let result;
	if (magpie !== undefined) result = await searchViaMagpie(ctx, magpie, descriptor, request, signal);
	else result = await searchViaNative(ctx, descriptor, request, signal);
	signal?.throwIfAborted();
	return {
		result,
		descriptor,
		meta: {
			provider: descriptor.provider,
			model: descriptor.model,
			actualModel: descriptor.actualModel,
			source: descriptor.source,
			routeKind: descriptor.routeKind,
			endpointClass: descriptor.endpointClass,
			endpoint: descriptor.endpoint,
			protocol: descriptor.source === "magpie" ? "anthropic-web-search" : "deepseek-search-api",
			extraModelCall: descriptor.extraModelCall,
			fallback: false
		}
	};
}

/**
 * Safe sources view for the settings UI. Credential existence is checked
 * without returning a value.
 */
export async function listMagpieSources(ctx) {
	const discovered = discoverMagpieSources(ctx);
	const sources = [];
	for (const binding of discovered.bindings.values()) {
		const hasCredential = binding.invalidError === undefined
			? (await resolveMagpieKey(ctx, binding).catch(() => undefined)) !== undefined
			: false;
		sources.push({
			provider: binding.provider,
			via: binding.via,
			endpointClass: "magpie-messages",
			endpoint: binding.endpoint ?? null,
			hasCredential,
			...(binding.invalidError !== undefined ? { invalid: binding.invalidError } : {})
		});
	}
	return {
		sources,
		errors: discovered.errors.map((entry) => ({
			...(entry.provider !== undefined ? { provider: entry.provider } : {}),
			message: entry.message
		})),
		...(discovered.fatal !== undefined ? { error: discovered.fatal } : {})
	};
}
