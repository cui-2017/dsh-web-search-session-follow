import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../src/index.js";

const endpoint = "https://api.deepseek.com/anthropic/v1/messages";
const account = { provider: "deepseek-account", model: "deepseek-flash" };
const gateway = { provider: "magpie-responses", model: "example/one" };
const routes = {
	"deepseek-official": {},
	"magpie-responses": { baseURL: "https://gateway.example/v1", apiKeyEnv: "GATEWAY_KEY" }
};

function setup(t, options = {}) {
	const root = mkdtempSync(join(tmpdir(), "sfs-account-"));
	const previous = process.env.DSH_HOME;
	process.env.DSH_HOME = root;
	t.after(() => {
		if (previous === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previous;
	});
	const log = { requests: [], auth: [], keys: [], rejections: 0 };
	const logout = new AbortController();
	const grant = {
		kind: "account", endpoint, headers: { "x-dsh-auth-token": "mock-account", "x-client-platform": "web" },
		revoked: logout.signal, reject: async () => { log.rejections++; }
	};
	const session = { requestContext: () => state.route, requestHeader: () => ({ config: gateway }) };
	const services = {
		agents: { currentInitiator: () => ({ session }) },
		deepseekAuth: {
			routeKind: id => id === account.provider ? "account" : undefined,
			authorize: async req => { log.auth.push(req); return state.grant; }
		},
		credentials: { resolve: async key => { log.keys.push(key); return { value: "mock-key" }; } }
	};
	const state = { root, grant, services, log, logout, route: account };
	const originalFetch = globalThis.fetch;
	t.after(() => { globalThis.fetch = originalFetch; });
	globalThis.fetch = async (url, init) => {
		log.requests.push({ url, ...init, body: JSON.parse(init.body) });
		if (state.respond) return state.respond(init);
		return Response.json({ content: [{ type: "web_search_tool_result", content: [
			{ type: "web_search_result", url: "https://result.example/" }
		] }] });
	};
	apply({ get: k => services[k], web: { registerSearchProvider: p => { state.provider = p; } } },
		{ priority: ["session"], fallback: "none", routes, ...options });
	state.run = signal => state.provider.search({ query: "example", llmProvider: state.route.provider }, signal);
	return state;
}

test("account session uses only DSH headers and the fixed Messages endpoint", async t => {
	const s = setup(t, { routes: { "deepseek-account": { baseURL: "https://gateway.example/v1" } } });
	assert.equal((await s.run()).sources[0].url, "https://result.example/");
	assert.deepEqual(s.log.keys, []);
	assert.deepEqual(s.log.auth, [{ consumer: "web-search-session-follow", accepts: ["account"],
		billing: "account", route: "deepseek-account", destination: { url: endpoint } }]);
	const [req] = s.log.requests;
	assert.equal(req.url, endpoint);
	assert.equal(req.redirect, "error");
	assert.equal(req.headers["x-dsh-auth-token"], "mock-account");
	assert.equal(req.headers["x-client-platform"], "web");
	assert.equal(req.headers.authorization, undefined);
	assert.equal(req.headers["x-api-key"], undefined);
	assert.equal(req.body.model, "deepseek-v4-flash");
	assert.equal(req.body.tools[0].type, "web_search_20250305");
	assert.equal(req.body.thinking.type, "disabled");
	const audit = readFileSync(join(s.root, "web-search-session-follow", "audit.jsonl"), "utf8");
	assert.equal(JSON.parse(audit).provider, "deepseek-account");
	assert.doesNotMatch(audit, /mock-account|x-dsh-auth-token|mock-key/);
});

test("live provider and model changes keep account, gateway and API keys separate", async t => {
	const s = setup(t);
	for (const route of [account, gateway, { ...gateway, model: "example/two" },
		{ provider: "deepseek-official", model: "deepseek-v4-pro" }]) {
		s.route = route;
		await s.run();
	}
	assert.equal(s.log.auth.length, 1);
	assert.deepEqual(s.log.keys, ["GATEWAY_KEY", "GATEWAY_KEY", "DEEPSEEK_API_KEY"]);
	assert.deepEqual(s.log.requests.slice(1).map(r => [r.url, r.body.model, r.headers["x-dsh-auth-token"]]), [
		["https://gateway.example/v1/messages", "example/one", undefined],
		["https://gateway.example/v1/messages", "example/two", undefined],
		[endpoint, "deepseek-v4-pro", undefined]
	]);
});

test("missing, mismatched or misdirected account grants never retry on an API key", async t => {
	const s = setup(t, { priority: ["session", "deepseek-official"], fallback: "official" });
	for (const grant of [{ ...s.grant, kind: "api-key" }, { ...s.grant, endpoint: "https://gateway.example" }, undefined]) {
		s.grant = grant;
		await assert.rejects(s.run(), /授权/);
	}
	delete s.services.deepseekAuth;
	await assert.rejects(s.run(), /授权/);
	assert.deepEqual(s.log.keys, []);
	assert.deepEqual(s.log.requests, []);
});

test("stale session context cannot authorize account search", async t => {
	const s = setup(t);
	await assert.rejects(s.provider.search({ query: "example", llmProvider: gateway.provider }), /不一致/);
	assert.deepEqual(s.log.auth, []);
	assert.deepEqual(s.log.requests, []);
});

for (const status of [401, 403, 503]) {
	test(`HTTP ${status} stops the account search and only 401 invalidates the grant`, async t => {
		const s = setup(t, { fallback: "official" });
		s.respond = () => new Response("mock-account", { status });
		await assert.rejects(s.run(), error => error.message.includes(String(status)) && !error.message.includes("mock-account"));
		assert.equal(s.log.rejections, status === 401 ? 1 : 0);
		assert.equal(s.log.requests.length, 1);
		assert.deepEqual(s.log.keys, []);
	});
}

for (const source of ["logout", "caller"]) {
	test(`${source} aborts an in-flight account search without retry`, async t => {
		const s = setup(t, { fallback: "official" });
		const caller = new AbortController();
		s.respond = ({ signal }) => {
			(source === "caller" ? caller : s.logout).abort();
			signal.throwIfAborted();
			assert.fail("outgoing request was not cancelled");
		};
		await assert.rejects(s.run(caller.signal), { name: "AbortError" });
		assert.equal(s.log.requests.length, 1);
		assert.deepEqual(s.log.keys, []);
	});
}
