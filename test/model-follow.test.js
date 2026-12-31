import test from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { apply } from "../src/index.js";
import { handleApiRequest } from "../src/http-api.js";
import { loadRuntimeConfig, normalizeMode, resolveRoutingMode, saveRuntimeConfig } from "../src/runtime-config.js";
import { mapResponse } from "../src/protocol.js";
import {
  discoverMagpieSources,
  messagesEndpointFor,
  normalizeBaseUrl,
  redactSensitiveText
} from "../src/model-follow.js";
import { captureModelBinding, runWithModelBinding } from "../src/model-binding.js";

const KEY_A = "SYNTHETIC_MAGPIE_PLUGIN_A_SECRET";
const KEY_B = "SYNTHETIC_MAGPIE_SECOND_PLUGIN_SECRET";
const KEY_RESP = "SYNTHETIC_MAGPIE_RESPONSES_SECRET";
const KEY_ANTH = "SYNTHETIC_MAGPIE_ANTHROPIC_SECRET";
const KEY_OR = "SYNTHETIC_MAGPIE_COMPLETIONS_SECRET";
const KEY_PAGE = "SYNTHETIC_MAGPIE_PAGE_OVERRIDE_SECRET";
const ALL_KEYS = [KEY_A, KEY_B, KEY_RESP, KEY_ANTH, KEY_OR, KEY_PAGE];

const REAL_FETCH = globalThis.fetch;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function magpieSuccess(tag = "magpie-result") {
  return new Response(JSON.stringify({
    content: [{
      type: "web_search_tool_result",
      content: [{ type: "web_search_result", url: `https://${tag}.example/1`, title: "Synthetic result" }]
    }]
  }), { status: 200, headers: { "content-type": "application/json" } });
}

async function waitFor(predicate, label, detail = () => "", maxTicks = 500) {
  for (let i = 0; i < maxTicks; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`timed out waiting for ${label}${detail()}`);
}

function makeEntries(root) {
  const dataA = join(root, "magpie-a");
  const dataB = join(root, "magpie-b");
  mkdirSync(dataA, { recursive: true });
  mkdirSync(dataB, { recursive: true });
  return [
    {
      disabled: false,
      options: {
        name: "dsh-magpie-connect",
        config: { providerId: "dsh-magpie-connect", baseUrl: "http://127.0.0.1:41001/v1", apiKey: KEY_A, dataDir: dataA }
      }
    },
    {
      disabled: false,
      options: {
        name: "dsh-magpie-connect",
        config: { providerId: "magpie-second", baseUrl: "http://127.0.0.1:41002/v1", apiKey: KEY_B, dataDir: dataB }
      }
    },
    {
      disabled: false,
      options: {
        name: "@deepseek-ai/dsh-llm-pi-ai",
        config: {
          providers: {
            "magpie-responses": { baseURL: "http://127.0.0.1:41001/v1", apiKeyEnv: "MAGPIE_RESP_KEY", api: "openai-responses" },
            "magpie-anthropic": { baseURL: "http://127.0.0.1:41001", apiKeyEnv: "MAGPIE_ANTH_KEY", api: "anthropic-messages" },
            "magpie": { baseURL: "http://127.0.0.1:41001/v1", apiKeyEnv: "MAGPIE_OR_KEY", api: "openai-completions" },
            "native-provider": { baseURL: "https://native.example/v1", apiKeyEnv: "NATIVE_CHAT_KEY", api: "openai-completions" },
            "magpie-lookalike": { baseURL: "https://native.example/v1", apiKeyEnv: "NATIVE_CHAT_KEY", api: "openai-completions" }
          }
        }
      }
    }
  ];
}

function makeHarness(t, options = {}) {
  const root = options.root ?? mkdtempSync(join(tmpdir(), "sfs-model-follow-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  });
  const entries = options.entries ?? makeEntries(root);
  const credentialValues = options.credentials ?? {
    MAGPIE_RESP_KEY: KEY_RESP,
    MAGPIE_ANTH_KEY: KEY_ANTH,
    MAGPIE_OR_KEY: KEY_OR
  };
  const logs = {
    fetch: [],
    native: [],
    withoutInitiator: 0,
    withInitiator: 0,
    auditPath: join(root, "web-search-session-follow", "audit.jsonl")
  };
  const registered = [];
  const listeners = {};
  const handlers = [];
  const nativeProvider = {
    id: "deepseek-search-api",
    available: () => options.nativeAvailable !== false,
    search: async (request, signal) => {
      logs.native.push({
        request: { ...request },
        initiator: agentsService.currentInitiator(),
        aborted: signal?.aborted === true
      });
      if (options.nativeSearch) return options.nativeSearch(request, signal);
      return { sources: [{ url: "https://native-search.example/result", title: "Native synthetic" }], truncated: false };
    }
  };
  const webProviders = new Map([["deepseek-search-api", nativeProvider]]);
  if (options.extraProviders) for (const [id, p] of Object.entries(options.extraProviders)) webProviders.set(id, p);
  const initiatorStore = new AsyncLocalStorage();
  const agentRecords = new Map();
  const agentsService = {
    get: (id) => agentRecords.get(id),
    list: () => [...agentRecords.values()],
    currentInitiator: () => initiatorStore.getStore(),
    withoutInitiator: (fn) => {
      logs.withoutInitiator += 1;
      return initiatorStore.run(undefined, fn);
    },
    withInitiator: (agent, fn) => {
      logs.withInitiator += 1;
      return initiatorStore.run(agent, fn);
    }
  };
  const loader = { *entries() { for (const entry of entries) yield entry; } };
  const services = new Map([
    ["loader", loader],
    ["agents", agentsService],
    ["credentials", { resolve: async (ref) => (ref in credentialValues ? { ref, value: credentialValues[ref] } : undefined) }]
  ]);
  const webServer = {
    register: (spec) => {
      handlers.push(spec);
      return () => {};
    }
  };
  const ctx = {
    web: {
      registerSearchProvider: (provider) => {
        registered.push(provider);
        return () => {};
      },
      searchProviders: webProviders
    },
    webServer,
    on: (event, listener) => {
      listeners[event] = listener;
      return () => {};
    },
    inject: (ids, fn) => {
      if (ids.includes("webServer")) fn({ webServer, effect: (cb) => cb() });
    },
    get: (id) => services.get(id)
  };
  apply(ctx, {
    mode: "model-follow",
    priority: ["session"],
    fallback: "none",
    routes: {},
    ...options.config
  });

  function addAgent(provider, model, id = `session-${Math.random().toString(16).slice(2)}`) {
    const state = { provider, model };
    const session = {
      id,
      requestContext: () => (state.provider === undefined && state.model === undefined ? undefined : { provider: state.provider, model: state.model }),
      requestHeader: () => ({ config: { provider: state.provider, model: state.model } })
    };
    const agent = { id, session, status: "idle" };
    if (id) agentRecords.set(id, agent);
    return {
      agent,
      session,
      set: (p, m) => { state.provider = p; state.model = m; },
      clear: () => { state.provider = undefined; state.model = undefined; }
    };
  }

  function callSearch(handle, request = {}, signal) {
    const rc = handle.agent.session.requestContext();
    const req = {
      query: "synthetic query",
      ...(rc && rc.provider !== undefined ? { llmProvider: rc.provider } : {}),
      ...request
    };
    const listener = listeners["tools/execute"];
    if (!listener) throw new Error("tools/execute listener not registered");
    // Real DSH runs tool bodies inside the initiating Agent's ALS boundary.
    // Entering it here keeps the legacy currentInitiator() behavior authentic.
    return initiatorStore.run(handle.agent, () => listener(
      { name: "web_search", agent: handle.agent },
      () => registered[0].search(req, signal)
    ));
  }

  function http(method, path, body) {
    const handler = handlers[0]?.handler;
    assert.equal(typeof handler, "function", "settings handler should be registered");
    return new Promise((resolve, reject) => {
      let settled = false;
      const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
      req.method = method;
      req.url = `/web-search/${path}`;
      const res = {
        code: 0,
        writeHead(code) { this.code = code; },
        end(data) {
          if (settled) return;
          settled = true;
          try { resolve({ code: this.code, body: JSON.parse(data) }); }
          catch (error) { reject(error); }
        }
      };
      try { handler(req, res); } catch (error) { reject(error); }
    });
  }

  function readAudit() {
    if (!existsSync(logs.auditPath)) return [];
    return readFileSync(logs.auditPath, "utf8").trimEnd().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  }

  const fetchImpl = options.fetchImpl ?? (async (url) => {
    if (String(url).includes("41002")) return magpieSuccess("magpie-second");
    return magpieSuccess("magpie");
  });
  globalThis.fetch = async (url, init = {}) => {
    const entry = {
      url: String(url),
      method: init.method,
      redirect: init.redirect,
      headers: init.headers ?? {},
      body: init.body ? JSON.parse(init.body) : undefined,
      signal: init.signal
    };
    logs.fetch.push(entry);
    return fetchImpl(entry, init);
  };
  t.after(() => { globalThis.fetch = REAL_FETCH; });

  return { root, ctx, logs, registered, listeners, handlers, webProviders, nativeProvider, agentsService, addAgent, callSearch, http, readAudit, entries };
}

function assertNoSecrets(text, keys = ALL_KEYS) {
  for (const key of keys) assert.equal(text.includes(key), false, `must not contain synthetic secret ${key}`);
  assert.equal(/Bearer\s+SYNTHETIC/i.test(text), false, "must not contain an Authorization value");
}

function assertNoAuthEcho(text) {
  assert.equal(/SYNTHETIC/i.test(text), false, "must not contain any synthetic credential text");
  assert.equal(/\b(?:authorization|bearer|x-api-key)\b/i.test(text), false, "must not contain echoed auth header names or schemes");
}

test("runtime mode normalization: absent mode stays legacy; explicit seed/runtime resolves without silent reinterpretation", () => {
  assert.equal(normalizeMode(undefined), undefined);
  assert.equal(normalizeMode("bogus"), undefined);
  assert.equal(normalizeMode("model-follow"), "model-follow");
  assert.equal(resolveRoutingMode(undefined, undefined), "priority-chain");
  assert.equal(resolveRoutingMode(undefined, "model-follow"), "model-follow");
  assert.equal(resolveRoutingMode("priority-chain", "model-follow"), "priority-chain");
  assert.equal(resolveRoutingMode("model-follow", "priority-chain"), "model-follow");
  const root = mkdtempSync(join(tmpdir(), "sfs-mode-cfg-"));
  const legacySaved = saveRuntimeConfig(root, { priority: ["session"], fallback: "none" });
  assert.deepEqual(legacySaved, { priority: ["session"], fallback: "none" });
  assert.equal(loadRuntimeConfig(root).mode, undefined);
  const switched = saveRuntimeConfig(root, { mode: "model-follow" });
  assert.equal(switched.mode, "model-follow");
  assert.equal(loadRuntimeConfig(root).mode, "model-follow");
  // Saving old fields later keeps the explicit mode instead of dropping it.
  assert.equal(saveRuntimeConfig(root, { fallback: "official" }).mode, "model-follow");
});

test("Magpie messages endpoint helpers preserve host, port, and configured path; malformed or credentialed URLs are rejected", () => {
  assert.equal(normalizeBaseUrl("http://127.0.0.1:3425/v1/"), "http://127.0.0.1:3425/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:3425"), "http://127.0.0.1:3425");
  assert.equal(messagesEndpointFor("http://127.0.0.1:3425/v1", { via: "dsh-magpie-connect" }), "http://127.0.0.1:3425/v1/messages");
  assert.equal(messagesEndpointFor("http://127.0.0.1:3425", { via: "llm-pi-ai", api: "anthropic-messages" }), "http://127.0.0.1:3425/v1/messages");
  assert.equal(messagesEndpointFor("http://127.0.0.1:3425/v1", { via: "llm-pi-ai", api: "openai-completions" }), "http://127.0.0.1:3425/v1/messages");
  assert.throws(() => normalizeBaseUrl("http://user:pass@127.0.0.1:3425/v1"), /不能内嵌用户名或密码/);
  assert.throws(() => normalizeBaseUrl("ftp://127.0.0.1:3425"), /http/);
});

test("discovery binds only real provider identities and preserves each Magpie source's own endpoint and credential", async (t) => {
  const h = makeHarness(t);
  const discovered = discoverMagpieSources(h.ctx);
  assert.equal(discovered.fatal, undefined);
  assert.deepEqual([...discovered.bindings.keys()].sort(), [
    "dsh-magpie-connect",
    "magpie",
    "magpie-anthropic",
    "magpie-responses",
    "magpie-second"
  ]);
  assert.equal(discovered.bindings.has("native-provider"), false);
  assert.equal(discovered.bindings.has("magpie-lookalike"), false);
  assert.equal(discovered.bindings.get("magpie-anthropic").endpoint, "http://127.0.0.1:41001/v1/messages");
  assert.equal(discovered.bindings.get("magpie-second").endpoint, "http://127.0.0.1:41002/v1/messages");
});

test("model-follow: Magpie plugin source sends full model ID to its own /messages endpoint with its own credential", async (t) => {
  const h = makeHarness(t);
  const agent = h.addAgent("dsh-magpie-connect", "minimax-code/DeepSeek-Flash");
  const result = await h.callSearch(agent, { query: "synthetic one" });
  assert.equal(result.sources[0].url, "https://magpie.example/1");
  assert.equal(h.logs.fetch.length, 1);
  assert.equal(h.logs.fetch[0].url, "http://127.0.0.1:41001/v1/messages");
  assert.equal(h.logs.fetch[0].headers.authorization, `Bearer ${KEY_A}`);
  assert.equal(h.logs.fetch[0].headers["x-api-key"], KEY_A);
  assert.equal(h.logs.fetch[0].body.model, "minimax-code/DeepSeek-Flash");
  assert.equal(h.logs.fetch[0].body.tools[0].type, "web_search_20250305");
  assert.equal(h.logs.native.length, 0);
  const audit = h.readAudit();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].provider, "dsh-magpie-connect");
  assert.equal(audit[0].model, "minimax-code/DeepSeek-Flash");
  assert.equal(audit[0].source, "magpie");
  assert.equal(audit[0].routeKind, "magpie-messages");
  assert.equal(audit[0].endpointClass, "magpie-messages");
  assert.equal(audit[0].endpoint, "http://127.0.0.1:41001/v1/messages");
  assert.equal(audit[0].fallback, false);
  assertNoSecrets(readFileSync(h.logs.auditPath, "utf8"));
});

test("every Magpie pi-ai source keeps its own endpoint, credential, and the same full model ID", async (t) => {
  const h = makeHarness(t);
  const model = "vendor/shared/Exact-Model-ID-42";
  const cases = [
    ["magpie-responses", "http://127.0.0.1:41001/v1/messages", KEY_RESP],
    ["magpie-anthropic", "http://127.0.0.1:41001/v1/messages", KEY_ANTH],
    ["magpie", "http://127.0.0.1:41001/v1/messages", KEY_OR],
    ["magpie-second", "http://127.0.0.1:41002/v1/messages", KEY_B]
  ];
  for (const [provider, endpoint, key] of cases) {
    const agent = h.addAgent(provider, model);
    await h.callSearch(agent, { query: `query for ${provider}` });
    const hit = h.logs.fetch.at(-1);
    assert.equal(hit.url, endpoint);
    assert.equal(hit.headers["x-api-key"], key);
    assert.equal(hit.headers.authorization, `Bearer ${key}`);
    assert.equal(hit.body.model, model);
  }
  assert.equal(h.logs.fetch.length, cases.length);
  assert.equal(h.logs.native.length, 0);
});

test("same model ID on a non-Magpie provider takes native direct Search API and makes zero Magpie requests", async (t) => {
  const h = makeHarness(t, {
    config: {
      priority: ["magpie-responses", "session"],
      fallback: "official",
      routes: {
        "magpie-responses": { baseURL: "http://127.0.0.1:49999/v1", apiKey: "legacy-old-secret-should-not-be-used" },
        "deepseek-official": { baseURL: "https://legacy-official.example/v1", apiKey: "legacy-old-secret-should-not-be-used" }
      }
    }
  });
  const model = "minimax-code/DeepSeek-Flash";
  for (const provider of ["native-provider", "magpie-lookalike"]) {
    const result = await h.callSearch(h.addAgent(provider, model), { query: "same name native" });
    assert.equal(result.sources[0].url, "https://native-search.example/result");
  }
  assert.equal(h.logs.fetch.length, 0);
  assert.equal(h.logs.native.length, 2);
  assert.equal(h.logs.native[0].request.llmProvider, "native-provider");
  assert.equal(h.logs.native[0].request.query, "same name native");
  assert.equal(h.logs.native[1].request.llmProvider, "magpie-lookalike");
  const audit = readFileSync(h.logs.auditPath, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.equal(audit.length, 2);
  assert.equal(audit[0].source, "native");
  assert.equal(audit[0].routeKind, "native-deepseek-search-api");
  assert.equal(audit[0].endpointClass, "native-deepseek-search-api");
  assertNoSecrets(readFileSync(h.logs.auditPath, "utf8"));
});

test("Magpie runtime page settings override patch endpoint/key without swapping host or port", async (t) => {
  const h = makeHarness(t);
  const secondEntry = h.entries.find((e) => e.options.config.providerId === "magpie-second");
  const dataDir = secondEntry.options.config.dataDir;
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({
    baseUrl: "http://127.0.0.1:41099/v1",
    apiKey: KEY_PAGE
  }));
  await h.callSearch(h.addAgent("magpie-second", "vendor/model-A"), { query: "page override" });
  assert.equal(h.logs.fetch[0].url, "http://127.0.0.1:41099/v1/messages");
  assert.equal(h.logs.fetch[0].headers["x-api-key"], KEY_PAGE);
  // Unrelated Magpie source is unchanged.
  await h.callSearch(h.addAgent("dsh-magpie-connect", "vendor/model-A"), { query: "other source" });
  assert.equal(h.logs.fetch[1].url, "http://127.0.0.1:41001/v1/messages");
  assert.equal(h.logs.fetch[1].headers["x-api-key"], KEY_A);
});

test("model switching and same-session overlapping tool calls keep each call's captured model and route", async (t) => {
  const gates = [];
  let fetchCount = 0;
  const h = makeHarness(t, {
    fetchImpl: async () => {
      fetchCount += 1;
      if (fetchCount > 2) return magpieSuccess("third");
      const gate = deferred();
      gates.push(gate);
      return gate.promise;
    }
  });
  const agent = h.addAgent("magpie-responses", "vendor/first-model");
  const p1 = h.callSearch(agent, { query: "first in-flight" });
  let state1 = "pending";
  p1.then(() => { state1 = "fulfilled"; }, (error) => { state1 = `rejected: ${error.message}`; });
  await waitFor(() => gates.length >= 1, "first fetch", () => ` (gates=${gates.length}, p1=${state1})`);
  // Switch the session while the first tool call is still in flight.
  agent.set("magpie-second", "vendor/second-model");
  const p2 = h.callSearch(agent, { query: "second after switch" });
  await waitFor(() => gates.length >= 2, "second fetch", () => ` (gates=${gates.length})`);
  assert.equal(h.logs.fetch[0].body.model, "vendor/first-model");
  assert.equal(h.logs.fetch[0].url, "http://127.0.0.1:41001/v1/messages");
  assert.equal(h.logs.fetch[1].body.model, "vendor/second-model");
  assert.equal(h.logs.fetch[1].url, "http://127.0.0.1:41002/v1/messages");
  gates[1].resolve(magpieSuccess("second"));
  gates[0].resolve(magpieSuccess("first"));
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.sources[0].url, "https://first.example/1");
  assert.equal(r2.sources[0].url, "https://second.example/1");
  // A new call after the switch uses the new model; nothing is sticky from the old call.
  await h.callSearch(agent, { query: "third" });
  assert.equal(h.logs.fetch[2].body.model, "vendor/second-model");
});

test("concurrent searches are isolated and cancellation affects only the cancelled call", async (t) => {
  const gates = new Map();
  const h = makeHarness(t, {
    fetchImpl: async (entry, init) => {
      const gate = deferred();
      gates.set(entry.body.model, gate);
      init?.signal?.addEventListener("abort", () => {
        gate.reject(init.signal.reason ?? new DOMException("synthetic cancel", "AbortError"));
      }, { once: true });
      return gate.promise;
    }
  });
  const a = h.addAgent("magpie-responses", "vendor/tenant-a");
  const b = h.addAgent("magpie-second", "vendor/tenant-b");
  const controllerA = new AbortController();
  const pA = h.callSearch(a, { query: "cancel me" }, controllerA.signal);
  const pB = h.callSearch(b, { query: "keep me" });
  await waitFor(() => gates.size >= 2, "two concurrent fetches", () => ` (gates=${gates.size})`);
  controllerA.abort(new DOMException("synthetic cancel", "AbortError"));
  await assert.rejects(pA, (error) => error && error.name === "AbortError");
  assert.equal(gates.get("vendor/tenant-a") !== undefined, true);
  gates.get("vendor/tenant-b").resolve(magpieSuccess("tenant-b"));
  const outB = await pB;
  assert.equal(outB.sources[0].url, "https://tenant-b.example/1");
  assert.equal(h.logs.fetch.length, 2);
  assert.equal(h.logs.fetch.find((f) => f.body.model === "vendor/tenant-a").signal.aborted, true);
  // The uncancelled call was given no signal at all; it must not see A's abort.
  assert.notEqual(h.logs.fetch.find((f) => f.body.model === "vendor/tenant-b").signal?.aborted, true);
  assert.equal(h.logs.native.length, 0);
});

test("a failed Magpie search keeps a redacted diagnostic and failure audit and never retries native or legacy routes", async (t) => {
  const h = makeHarness(t, {
    config: {
      priority: ["deepseek-official", "session"],
      fallback: "official",
      routes: {
        "deepseek-official": { baseURL: "https://legacy-official.example/v1", apiKey: "SYNTHETIC_LEGACY_OFFICIAL_SECRET" }
      }
    },
    fetchImpl: async () => new Response(JSON.stringify({ error: `echo ${KEY_A}` }), { status: 503 })
  });
  await assert.rejects(
    h.callSearch(h.addAgent("dsh-magpie-connect", "vendor/model-fail"), { query: "fail" }),
    (error) => {
      assert.match(error.message, /HTTP 503/);
      assert.match(error.message, /vendor\/model-fail/);
      assert.match(error.message, /未切换其他来源/);
      assertNoSecrets(error.message);
      return true;
    }
  );
  assert.equal(h.logs.fetch.length, 1);
  assert.equal(h.logs.native.length, 0);
  assert.equal(h.logs.fetch[0].url, "http://127.0.0.1:41001/v1/messages");
  const audit = h.readAudit();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].status, 503);
  assert.equal(audit[0].source, "magpie");
  assert.equal(audit[0].routeKind, "magpie-messages");
  assert.equal(audit[0].model, "vendor/model-fail");
  assert.equal(audit[0].errorMessage, "echo [redacted]");
  assertNoSecrets(readFileSync(h.logs.auditPath, "utf8"));
});

test("a failed native search never falls back to Magpie or legacy routes", async (t) => {
  const h = makeHarness(t, {
    nativeSearch: async () => { throw new Error("native synthetic failure"); },
    config: { priority: ["magpie-responses", "session"], fallback: "official" }
  });
  await assert.rejects(
    h.callSearch(h.addAgent("native-provider", "vendor/native-fail"), { query: "fail native" }),
    /DSH 原生直连 Search API 搜索失败.*native synthetic failure/
  );
  assert.equal(h.logs.native.length, 1);
  assert.equal(h.logs.fetch.length, 0);
});

test("both legacy priority/fallback combinations leave the hard split intact", async (t) => {
  for (const combo of [
    { priority: ["session"], fallback: "none" },
    { priority: ["magpie-responses", "session"], fallback: "official" }
  ]) {
    const h = makeHarness(t, {
      config: {
        ...combo,
        routes: {
          "magpie-responses": { baseURL: "http://127.0.0.1:49999/v1", apiKey: "legacy-secret" },
          "deepseek-official": { baseURL: "https://legacy-official.example/v1", apiKey: "legacy-secret" }
        }
      }
    });
    await h.callSearch(h.addAgent("magpie-responses", "vendor/magpie-combo"), { query: "combo magpie" });
    assert.equal(h.logs.fetch.length, 1);
    assert.equal(h.logs.fetch[0].url, "http://127.0.0.1:41001/v1/messages");
    assert.equal(h.logs.native.length, 0);
    await h.callSearch(h.addAgent("native-provider", "vendor/native-combo"), { query: "combo native" });
    assert.equal(h.logs.fetch.length, 1);
    assert.equal(h.logs.native.length, 1);
  }
});

test("missing/fake session binding, mismatched llmProvider, and missing context are refused before any network call", async (t) => {
  const h = makeHarness(t);
  const provider = h.registered[0];
  // Direct provider call (as a settings HTTP or another plugin would do) has no tool dispatch context.
  await assert.rejects(provider.search({ query: "no context", llmProvider: "magpie-responses" }), /无法跟随当次模型/);
  assert.equal(h.logs.fetch.length + h.logs.native.length, 0);

  const listener = h.listeners["tools/execute"];
  await assert.rejects(
    listener({ name: "web_search", agent: undefined }, () => provider.search({ query: "fake agent" })),
    /没有所属 Agent/
  );
  const uninitialized = h.addAgent("magpie-responses", "vendor/m");
  uninitialized.clear();
  await assert.rejects(h.callSearch(uninitialized), /尚无已发送的模型请求上下文/);
  const real = h.addAgent("magpie-responses", "vendor/m");
  await assert.rejects(
    h.callSearch(real, { llmProvider: "other-provider" }),
    /llmProvider.*不一致/
  );
  assert.equal(h.logs.fetch.length + h.logs.native.length, 0);
  assert.equal(captureModelBinding(undefined).missing, true);
});

test("config without mode stays legacy; explicit runtime mode overrides seed and decides the routing rule", async (t) => {
  const legacyRoutes = {
    "legacy-magpie": {
      baseURL: "http://127.0.0.1:41077/v1",
      apiKey: "SYNTHETIC_LEGACY_ROUTE_KEY",
      model: "vendor/legacy-model"
    }
  };
  // No mode in seed and no runtime file -> v0.1/v0.2 priority-chain, untouched.
  const legacy = makeHarness(t, {
    config: { mode: undefined, priority: ["legacy-magpie"], fallback: "none", routes: legacyRoutes }
  });
  await legacy.callSearch(legacy.addAgent("native-provider", "vendor/legacy-model"), { query: "legacy" });
  assert.equal(legacy.logs.fetch[0].url, "http://127.0.0.1:41077/v1/messages");
  assert.equal(legacy.logs.fetch[0].body.model, "vendor/legacy-model");
  assert.equal(legacy.logs.native.length, 0);

  const h = makeHarness(t, {
    config: { mode: "model-follow", priority: ["legacy-magpie"], fallback: "official", routes: legacyRoutes }
  });
  // Seed model-follow ignores the legacy priority chain even though it names a Magpie route.
  await h.callSearch(h.addAgent("native-provider", "vendor/native-model"), { query: "seeded model-follow" });
  assert.equal(h.logs.fetch.length, 0);
  assert.equal(h.logs.native.length, 1);

  // An explicit runtime mode wins over the seed (both directions).
  saveRuntimeConfig(h.root, { mode: "priority-chain", priority: ["legacy-magpie"], fallback: "none" });
  await h.callSearch(h.addAgent("native-provider", "vendor/native-model"), { query: "runtime legacy" });
  assert.equal(h.logs.fetch.length, 1);
  assert.equal(h.logs.fetch[0].url, "http://127.0.0.1:41077/v1/messages");
  assert.equal(h.logs.native.length, 1);

  saveRuntimeConfig(h.root, { mode: "model-follow", priority: ["legacy-magpie"], fallback: "official" });
  await h.callSearch(h.addAgent("native-provider", "vendor/native-model"), { query: "runtime model-follow" });
  assert.equal(h.logs.fetch.length, 1);
  assert.equal(h.logs.native.length, 2);
});

test("fixed model tests label actual model and line, run independently, and do not treat HTTP failure as search success", async (t) => {
  let fail = false;
  const h = makeHarness(t, {
    fetchImpl: async () => {
      if (fail) return new Response("synthetic upstream down", { status: 502 });
      return magpieSuccess("fixed");
    }
  });
  const magpieFixed = await h.http("POST", "test", {
    kind: "model-follow-fixed",
    provider: "magpie-responses",
    model: "minimax-code/DeepSeek-Flash"
  });
  assert.equal(magpieFixed.code, 200);
  assert.equal(magpieFixed.body.ok, true);
  assert.equal(magpieFixed.body.testKind, "fixed-model");
  assert.equal(magpieFixed.body.provider, "magpie-responses");
  assert.equal(magpieFixed.body.model, "minimax-code/DeepSeek-Flash");
  assert.equal(magpieFixed.body.actualModel, "minimax-code/DeepSeek-Flash");
  assert.equal(magpieFixed.body.source, "magpie");
  assert.equal(magpieFixed.body.routeKind, "magpie-messages");
  assert.equal(magpieFixed.body.endpointClass, "magpie-messages");
  assert.equal(magpieFixed.body.endpoint, "http://127.0.0.1:41001/v1/messages");
  assert.match(magpieFixed.body.line, /Magpie 来源 magpie-responses/);
  assert.equal(magpieFixed.body.extraModelCall, true);
  assert.equal(magpieFixed.body.sessionContext, "none");
  assert.equal(magpieFixed.body.total, 1);
  assert.equal(h.logs.fetch.at(-1).body.model, "minimax-code/DeepSeek-Flash");

  const nativeFixed = await h.http("POST", "test", {
    kind: "model-follow-fixed",
    provider: "native-provider",
    model: "same-name/model"
  });
  assert.equal(nativeFixed.code, 200);
  assert.equal(nativeFixed.body.ok, true);
  assert.equal(nativeFixed.body.source, "native");
  assert.equal(nativeFixed.body.provider, "native-provider");
  assert.equal(nativeFixed.body.model, "same-name/model");
  assert.equal(nativeFixed.body.actualModel, null);
  assert.equal(nativeFixed.body.routeKind, "native-deepseek-search-api");
  assert.equal(nativeFixed.body.endpointClass, "native-deepseek-search-api");
  assert.equal(nativeFixed.body.extraModelCall, false);
  assert.match(nativeFixed.body.line, /DSH 原生内置直连 Search API/);
  assert.match(nativeFixed.body.line, /路由键 native-provider\/same-name\/model，不调用该模型/);
  assert.equal(h.logs.fetch.length, 1);
  assert.equal(h.logs.native.length, 1);
  assert.equal(h.logs.withoutInitiator, 2);
  assert.equal(h.logs.withInitiator, 0);

  fail = true;
  const failed = await h.http("POST", "test", {
    kind: "model-follow-fixed",
    provider: "magpie-responses",
    model: "minimax-code/failing-model"
  });
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.testKind, "fixed-model");
  assert.equal(failed.body.provider, "magpie-responses");
  assert.equal(failed.body.model, "minimax-code/failing-model");
  assert.equal(failed.body.actualModel, "minimax-code/failing-model");
  assert.equal(failed.body.routeKind, "magpie-messages");
  assert.match(failed.body.line, /Magpie 来源 magpie-responses/);
  assert.match(failed.body.error, /HTTP 502/);
  assertNoSecrets(JSON.stringify(failed.body));
  const failedAudit = h.readAudit().filter((entry) => entry.test === true && entry.model === "minimax-code/failing-model");
  assert.equal(failedAudit.length, 1);
  assert.equal(failedAudit[0].status, 502);
  assert.equal(failedAudit[0].routeKind, "magpie-messages");
  assert.equal(failedAudit[0].fallback, false);
  assertNoSecrets(JSON.stringify(failedAudit));

  const missing = await h.http("POST", "test", { kind: "model-follow-fixed" });
  assert.equal(missing.code, 400);
  assert.match(missing.body.error, /固定模型测试需要明确填写 provider 与完整 model/);
  assert.equal(missing.body.ok, false);
  assert.equal(missing.body.testKind, "fixed-model");
  assert.equal(missing.body.source, "unresolved");
  assert.equal(missing.body.routeKind, "unresolved");
  assert.equal(missing.body.actualModel, null);
  assert.equal(missing.body.provider, null);
  assert.equal(missing.body.model, null);
  assert.match(missing.body.line, /^线路未解析：固定模型测试需要明确填写 provider 与完整 model/);
});

test("settings config view shows modes, legacy relationship, and safe source metadata but never credentials", async (t) => {
  const h = makeHarness(t);
  const out = await h.http("GET", "config");
  assert.equal(out.code, 200);
  assert.equal(out.body.mode, "model-follow");
  assert.equal(out.body.modeSource, "seed");
  assert.equal(out.body.priority[0], "session");
  assert.equal(out.body.fallback, "none");
  assert.equal(out.body.modelFollow.active, true);
  assert.match(out.body.modelFollow.legacyRelation, /priority-chain/);
  assert.match(out.body.modelFollow.legacyRelation, /不参与/);
  assert.equal(out.body.modelFollow.nativeRoute.provider, "deepseek-search-api");
  const providers = out.body.modelFollow.magpieSources.map((s) => s.provider);
  assert.equal(providers.includes("magpie-responses"), true);
  assert.equal(providers.includes("magpie-anthropic"), true);
  assert.equal(providers.includes("magpie-second"), true);
  for (const source of out.body.modelFollow.magpieSources) {
    assert.equal(source.endpointClass, "magpie-messages");
    assert.equal(source.hasCredential, true);
    assert.equal("apiKey" in source, false);
    assert.equal("authorization" in source, false);
  }
  assertNoSecrets(JSON.stringify(out.body));
});

test("settings HTTP without session identity never pretends to be a current-session test", async (t) => {
  const h = makeHarness(t);
  const noSession = await h.http("POST", "test", { kind: "model-follow-follow" });
  assert.equal(noSession.code, 400);
  assert.match(noSession.body.error, /真实会话身份/);
  assert.match(noSession.body.error, /没有模型会话上下文/);
  assert.equal(noSession.body.source, "unresolved");
  assert.equal(noSession.body.routeKind, "unresolved");
  assert.equal(noSession.body.actualModel, null);
  assert.match(noSession.body.line, /^线路未解析：/);
  const fake = await h.http("POST", "test", {
    kind: "model-follow-follow",
    sessionId: "synthetic-nonexistent-session",
    provider: "magpie-responses",
    model: "spoofed/model"
  });
  assert.equal(fake.code, 200);
  assert.equal(fake.body.ok, false);
  assert.equal(fake.body.sessionVerified, false);
  assert.match(fake.body.error, /找不到该活动会话/);
  assert.match(fake.body.line, /^线路未解析：/);
  assert.equal(fake.body.source, "unresolved");
  assert.equal(h.logs.fetch.length, 0);
  assert.equal(h.logs.native.length, 0);

  const uninitialized = h.addAgent("magpie-responses", "vendor/model");
  uninitialized.clear();
  const noContext = await h.http("POST", "test", { kind: "model-follow-follow", sessionId: uninitialized.session.id });
  assert.equal(noContext.body.ok, false);
  assert.equal(noContext.body.sessionVerified, false);
  assert.match(noContext.body.error, /尚无已发送模型请求/);
  assert.match(noContext.body.line, /^线路未解析：/);
  assert.equal(noContext.body.source, "unresolved");
  assert.equal(h.logs.fetch.length + h.logs.native.length, 0);
});

test("follow test uses only the server-verified live session's actual requestContext and ignores client model/provider spoofing", async (t) => {
  const h = makeHarness(t);
  const real = h.addAgent("magpie-second", "vendor/actual-session-model", "real-session-1");
  const follow = await h.http("POST", "test", {
    kind: "model-follow-follow",
    sessionId: "real-session-1",
    provider: "magpie-responses",
    model: "spoofed/not-actual",
    llmProvider: "spoofed-provider"
  });
  assert.equal(follow.code, 200);
  assert.equal(follow.body.ok, true);
  assert.equal(follow.body.testKind, "follow");
  assert.equal(follow.body.sessionVerified, true);
  assert.equal(follow.body.sessionId, "real-session-1");
  assert.equal(follow.body.provider, "magpie-second");
  assert.equal(follow.body.model, "vendor/actual-session-model");
  assert.equal(follow.body.actualModel, "vendor/actual-session-model");
  assert.equal(follow.body.boundModel, "vendor/actual-session-model");
  assert.equal(follow.body.source, "magpie");
  assert.equal(follow.body.routeKind, "magpie-messages");
  assert.equal(follow.body.endpointClass, "magpie-messages");
  assert.equal(follow.body.endpoint, "http://127.0.0.1:41002/v1/messages");
  assert.equal(h.logs.fetch.length, 1);
  assert.equal(h.logs.fetch[0].body.model, "vendor/actual-session-model");
  assert.equal(h.logs.fetch[0].url, "http://127.0.0.1:41002/v1/messages");
  assert.equal(h.logs.withInitiator, 1);
  assert.equal(h.logs.withoutInitiator, 0);
  assert.equal(h.logs.native[0]?.initiator, undefined);

  // A real native-model session binds native Search API under that exact verified agent.
  const nativeSession = h.addAgent("native-provider", "vendor/native-model", "native-session-2");
  const nativeFollow = await h.http("POST", "test", {
    kind: "model-follow-follow",
    sessionId: "native-session-2",
    provider: "magpie-responses",
    model: "spoofed/again"
  });
  assert.equal(nativeFollow.body.ok, true);
  assert.equal(nativeFollow.body.provider, "native-provider");
  assert.equal(nativeFollow.body.model, "vendor/native-model");
  assert.equal(nativeFollow.body.actualModel, null);
  assert.match(nativeFollow.body.line, /路由键 native-provider\/vendor\/native-model，不调用该模型/);
  assert.equal(nativeFollow.body.routeKind, "native-deepseek-search-api");
  assert.equal(h.logs.fetch.length, 1);
  assert.equal(h.logs.native.length, 1);
  assert.equal(h.logs.native[0].initiator, nativeSession.agent);
  assert.equal(h.logs.withInitiator, 2);
});

test("follow test is refused when the configured mode is not model-follow", async (t) => {
  const h = makeHarness(t, { config: { mode: "priority-chain" } });
  const real = h.addAgent("magpie-responses", "vendor/m", "legacy-session");
  const out = await h.http("POST", "test", { kind: "model-follow-follow", sessionId: real.session.id });
  assert.equal(out.body.ok, false);
  assert.equal(out.body.sessionVerified, false);
  assert.match(out.body.error, /不是 model-follow/);
  assert.equal(out.body.source, "unresolved");
  assert.equal(out.body.routeKind, "unresolved");
  assert.match(out.body.line, /^线路未解析：/);
  assert.equal(h.logs.fetch.length + h.logs.native.length, 0);
});

test("multi-query searches under one tool binding each use the same captured provider/model without shared mutable routing", async (t) => {
  const h = makeHarness(t);
  const agent = h.addAgent("magpie-anthropic", "vendor/multi-query-model");
  const listener = h.listeners["tools/execute"];
  const next = () => Promise.all([
    h.registered[0].search({ query: "query one", llmProvider: agent.session.requestContext().provider }),
    h.registered[0].search({ query: "query two", llmProvider: agent.session.requestContext().provider })
  ]);
  const results = await listener({ name: "web_search", agent: agent.agent }, next);
  assert.equal(results.length, 2);
  assert.equal(h.logs.fetch.length, 2);
  assert.deepEqual(h.logs.fetch.map((f) => f.body.model), ["vendor/multi-query-model", "vendor/multi-query-model"]);
  assert.deepEqual(h.logs.fetch.map((f) => f.body.messages[0].content[0].text.match(/query (one|two)/)[0]), ["query one", "query two"]);
  assert.equal(h.logs.fetch[0].headers["x-api-key"], KEY_ANTH);
  assert.equal(h.logs.native.length, 0);
});

test("audit and errors never contain synthetic credentials or Authorization headers across success and failure", async (t) => {
  const h = makeHarness(t, {
    fetchImpl: async (entry) => {
      if (entry.body.model.includes("fail")) return new Response("server echoed " + KEY_RESP, { status: 500 });
      return magpieSuccess("audit");
    }
  });
  await h.callSearch(h.addAgent("magpie-responses", "vendor/ok"), { query: "ok query" });
  await assert.rejects(h.callSearch(h.addAgent("magpie-responses", "vendor/fail"), { query: "fail query" }), (error) => {
    assertNoSecrets(error.message);
    return true;
  });
  const auditText = readFileSync(h.logs.auditPath, "utf8");
  assertNoSecrets(auditText);
  assert.equal(auditText.includes("Bearer"), false);
  assert.equal(auditText.includes("authorization"), false);
});

test("http api router validates mode and forwards only sessionId for follow tests", async () => {
  const seen = { config: [], fixed: [], follow: [] };
  const io = {
    getConfig: async () => ({ mode: "model-follow", priority: ["session"], fallback: "none", routes: {} }),
    persist: async (patch) => { seen.config.push(patch); return { priority: patch.priority ?? ["session"], fallback: patch.fallback ?? "none", ...(patch.mode ? { mode: patch.mode } : {}) }; },
    testRun: async (key) => ({ ok: true, key, total: 1 }),
    testModelFollowFixed: async (input) => { seen.fixed.push(input); return { ok: true, testKind: "fixed-model", ...input }; },
    testModelFollowFollow: async (input) => { seen.follow.push(input); return { ok: true, testKind: "follow", ...input }; }
  };
  const badMode = await handleApiRequest({ method: "POST", subPath: "config", body: { mode: "guess" }, io });
  assert.equal(badMode.code, 400);
  const okMode = await handleApiRequest({ method: "POST", subPath: "config", body: { mode: "model-follow" }, io });
  assert.equal(okMode.code, 200);
  assert.deepEqual(seen.config, [{ mode: "model-follow" }]);
  const missingKey = await handleApiRequest({ method: "POST", subPath: "test", body: {}, io });
  assert.equal(missingKey.code, 400);
  const fixedMissing = await handleApiRequest({ method: "POST", subPath: "test", body: { kind: "model-follow-fixed", provider: "p" }, io });
  assert.equal(fixedMissing.code, 400);
  const fixed = await handleApiRequest({ method: "POST", subPath: "test", body: { kind: "model-follow-fixed", provider: "p", model: "m" }, io });
  assert.equal(fixed.code, 200);
  assert.deepEqual(seen.fixed, [{ provider: "p", model: "m" }]);
  const followNoId = await handleApiRequest({ method: "POST", subPath: "test", body: { kind: "model-follow-follow", model: "spoof" }, io });
  assert.equal(followNoId.code, 400);
  const follow = await handleApiRequest({
    method: "POST",
    subPath: "test",
    body: { kind: "model-follow-follow", sessionId: "real", provider: "spoof", model: "spoof", llmProvider: "spoof" },
    io
  });
  assert.equal(follow.code, 200);
  assert.deepEqual(seen.follow, [{ sessionId: "real" }]);
});

test("redaction removes resolved credentials and generic authorization patterns", () => {
  const raw = `Authorization: Bearer ${KEY_RESP}; x-api-key: ${KEY_RESP}; bearer ${KEY_RESP}; echoed=${KEY_RESP}`;
  const out = redactSensitiveText(raw, [KEY_RESP]);
  assertNoSecrets(out);
  assertNoAuthEcho(out);
  assert.equal(out.includes("[redacted]"), true);
});

test("Magpie upstream 400/401/429/502 keep redacted allowlisted diagnostics, request id, and failure audit", async (t) => {
  for (const status of [400, 401, 429, 502]) {
    const h = makeHarness(t, {
      fetchImpl: async () => new Response(JSON.stringify({
        error: {
          type: `upstream_type_${status}`,
          code: `upstream_code_${status}`,
          message: `model rejected; echoed ${KEY_RESP}; Authorization: Bearer ${KEY_RESP}; x-api-key: ${KEY_RESP}; ${"x".repeat(600)}`
        }
      }), {
        status,
        headers: { "content-type": "application/json", "request-id": `req-${status}-${KEY_RESP}` }
      })
    });
    const model = `vendor/fail-${status}`;
    const query = `fail-query-${status}`;
    await assert.rejects(
      h.callSearch(h.addAgent("magpie-responses", model), { query }),
      (error) => {
        assert.match(error.message, new RegExp(`HTTP ${status}`));
        assert.match(error.message, new RegExp(`type=upstream_type_${status}`));
        assert.match(error.message, new RegExp(`code=upstream_code_${status}`));
        assert.match(error.message, /model rejected; echoed/);
        assert.match(error.message, /requestId=req-/);
        assert.match(error.message, /\[redacted\]/);
        assertNoSecrets(error.message);
        assertNoAuthEcho(error.message);
        return true;
      }
    );
    assert.equal(h.logs.fetch.length, 1);
    assert.equal(h.logs.fetch[0].url, "http://127.0.0.1:41001/v1/messages");
    assert.equal(h.logs.fetch[0].redirect, "error");
    assert.equal(h.logs.fetch[0].body.model, model);
    assert.equal(h.logs.native.length, 0);
    const audit = h.readAudit();
    assert.equal(audit.length, 1);
    const row = audit[0];
    assert.equal(row.status, status);
    assert.equal(row.provider, "magpie-responses");
    assert.equal(row.model, model);
    assert.equal(row.actualModel, model);
    assert.equal(row.source, "magpie");
    assert.equal(row.routeKind, "magpie-messages");
    assert.equal(row.endpointClass, "magpie-messages");
    assert.equal(row.endpoint, "http://127.0.0.1:41001/v1/messages");
    assert.equal(row.protocol, "anthropic-web-search");
    assert.equal(row.extraModelCall, true);
    assert.equal(row.fallback, false);
    assert.equal(row.query, query);
    assert.equal(row.errorType, `upstream_type_${status}`);
    assert.equal(row.errorCode, `upstream_code_${status}`);
    assert.equal(row.errorMessage.length <= 240, true);
    assert.equal(row.errorMessage.includes("[redacted]"), true);
    assert.equal(row.requestId, `req-${status}-[redacted]`);
    assert.equal(typeof row.time, "number");
    assertNoSecrets(JSON.stringify(row));
    assertNoAuthEcho(JSON.stringify(row));
    assertNoSecrets(readFileSync(h.logs.auditPath, "utf8"));
  }
});

test("Magpie non-JSON upstream diagnostics are bounded to 240 chars and redacted", async (t) => {
  const h = makeHarness(t, {
    fetchImpl: async () => new Response(
      `upstream exploded: ${KEY_RESP} Authorization: Bearer ${KEY_RESP} x-api-key: ${KEY_RESP} ${"Z".repeat(1000)}`,
      { status: 502, headers: { "content-type": "text/plain" } }
    )
  });
  await assert.rejects(
    h.callSearch(h.addAgent("magpie-responses", "vendor/non-json"), { query: "plain failure" }),
    (error) => {
      assert.match(error.message, /HTTP 502/);
      assert.match(error.message, /upstream exploded/);
      assert.match(error.message, /\[redacted\]/);
      assertNoSecrets(error.message);
      assertNoAuthEcho(error.message);
      return true;
    }
  );
  const audit = h.readAudit();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].status, 502);
  assert.equal(audit[0].endpoint, "http://127.0.0.1:41001/v1/messages");
  assert.equal(audit[0].errorMessage.length <= 240, true);
  assert.match(audit[0].errorMessage, /upstream exploded/);
  assertNoSecrets(JSON.stringify(audit[0]));
  assertNoAuthEcho(JSON.stringify(audit[0]));
});

test("pi-ai credential semantics use only apiKeyEnv (never a literal apiKey)", async (t) => {
  const entriesRoot = mkdtempSync(join(tmpdir(), "sfs-pi-entries-"));
  const entries = makeEntries(entriesRoot);
  const pi = entries.find((entry) => entry.options.name === "@deepseek-ai/dsh-llm-pi-ai");
  pi.options.config.providers["magpie-both"] = {
    baseURL: "http://127.0.0.1:41001/v1",
    apiKeyEnv: "MAGPIE_RESP_KEY",
    apiKey: "SYNTHETIC_LITERAL_SHOULD_NOT_BE_SENT",
    api: "openai-completions"
  };
  pi.options.config.providers["magpie-literal-only"] = {
    baseURL: "http://127.0.0.1:41001/v1",
    apiKey: "SYNTHETIC_LITERAL_ONLY_SHOULD_NOT_BE_SENT",
    api: "openai-completions"
  };
  const h = makeHarness(t, { entries });
  await h.callSearch(h.addAgent("magpie-both", "vendor/both-model"), { query: "both creds" });
  assert.equal(h.logs.fetch.length, 1);
  assert.equal(h.logs.fetch[0].headers["x-api-key"], KEY_RESP);
  assert.equal(h.logs.fetch[0].headers.authorization, `Bearer ${KEY_RESP}`);
  assert.equal(JSON.stringify(h.logs.fetch).includes("SYNTHETIC_LITERAL"), false);

  await assert.rejects(
    h.callSearch(h.addAgent("magpie-literal-only", "vendor/literal-only-model"), { query: "literal only" }),
    (error) => {
      assert.match(error.message, /缺少可用凭据/);
      assertNoSecrets(error.message);
      assertNoAuthEcho(error.message);
      return true;
    }
  );
  assert.equal(h.logs.fetch.length, 1);
  assert.equal(h.logs.native.length, 0);
  const auditText = readFileSync(h.logs.auditPath, "utf8");
  assert.equal(auditText.includes("SYNTHETIC_LITERAL"), false);
  assertNoSecrets(auditText);
  assertNoAuthEcho(auditText);
});

test("duplicate dsh-magpie-connect provider ids fail closed instead of choosing one source", async (t) => {
  const h = makeHarness(t);
  h.entries.push({
    disabled: false,
    options: {
      name: "dsh-magpie-connect",
      config: { providerId: "dsh-magpie-connect", baseUrl: "http://127.0.0.1:41003/v1", apiKey: KEY_B }
    }
  });
  const discovered = discoverMagpieSources(h.ctx);
  assert.match(discovered.bindings.get("dsh-magpie-connect").invalidError, /同时出现在多个 Magpie 来源配置中/);
  await assert.rejects(
    h.callSearch(h.addAgent("dsh-magpie-connect", "vendor/duplicate"), { query: "duplicate provider" }),
    /同时出现在多个 Magpie 来源配置中.*无法唯一绑定/
  );
  assert.equal(h.logs.fetch.length, 0);
  assert.equal(h.logs.native.length, 0);
});

test("mapResponse rejects non-array result content and web_search_tool_result_error blocks", () => {
  const result = (content) => ({ content: [{ type: "web_search_tool_result", tool_use_id: "t1", content }] });
  assert.throws(() => mapResponse(result("not an array")), /content 不是数组/);
  assert.throws(() => mapResponse({ content: [{ type: "web_search_tool_result", tool_use_id: "t1" }] }), /content 不是数组/);
  assert.throws(() => mapResponse(result({ type: "web_search_tool_result_error", error_code: "too_many_requests" })), /web_search_tool_result_error.*too_many_requests/);
  assert.throws(() => mapResponse(result([{ type: "web_search_tool_result_error", error_code: "unavailable" }])), /web_search_tool_result_error.*unavailable/);
  assert.throws(() => mapResponse({ content: [{ type: "web_search_tool_result_error", error_code: "invalid_input" }] }), /web_search_tool_result_error/);
  assert.throws(() => mapResponse({ content: [{ type: "text", text: "no search used" }] }), /未返回任何 web_search_tool_result 块/);
  assert.deepEqual(mapResponse(result([])), { sources: [], truncated: false });
});

test("fixed/follow tests keep an explicit line on early resolution failures", async (t) => {
  const h = makeHarness(t);
  const originalGet = h.ctx.get;
  h.ctx.get = (id) => (id === "loader" ? undefined : originalGet(id));
  const discoveryFailed = await h.http("POST", "test", {
    kind: "model-follow-fixed",
    provider: "magpie-responses",
    model: "vendor/early-model"
  });
  assert.equal(discoveryFailed.code, 200);
  assert.equal(discoveryFailed.body.ok, false);
  assert.equal(discoveryFailed.body.testKind, "fixed-model");
  assert.equal(discoveryFailed.body.provider, "magpie-responses");
  assert.equal(discoveryFailed.body.model, "vendor/early-model");
  assert.equal(discoveryFailed.body.actualModel, null);
  assert.equal(discoveryFailed.body.source, "unresolved");
  assert.equal(discoveryFailed.body.routeKind, "unresolved");
  assert.equal(discoveryFailed.body.endpointClass, "unresolved");
  assert.equal(discoveryFailed.body.endpoint, null);
  assert.equal(discoveryFailed.body.extraModelCall, null);
  assert.equal(discoveryFailed.body.searchModel, null);
  assert.match(discoveryFailed.body.line, /^线路未解析：.*无法读取 DSH 已加载插件配置/);
  assert.match(discoveryFailed.body.error, /无法读取 DSH 已加载插件配置/);
  assert.equal(h.logs.fetch.length, 0);
  assert.equal(h.logs.native.length, 0);

  const invalidSource = makeHarness(t);
  invalidSource.entries[0].options.config.baseUrl = "ftp://127.0.0.1:41001/v1";
  const invalid = await invalidSource.http("POST", "test", {
    kind: "model-follow-fixed",
    provider: "dsh-magpie-connect",
    model: "vendor/invalid-source"
  });
  assert.equal(invalid.code, 200);
  assert.equal(invalid.body.ok, false);
  assert.equal(invalid.body.source, "unresolved");
  assert.equal(invalid.body.routeKind, "unresolved");
  assert.equal(invalid.body.endpointClass, "unresolved");
  assert.equal(invalid.body.actualModel, null);
  assert.equal(invalid.body.extraModelCall, null);
  assert.match(invalid.body.line, /^线路未解析：.*Magpie 来源 "dsh-magpie-connect" 配置不可用/);
  assert.equal(invalidSource.logs.fetch.length + invalidSource.logs.native.length, 0);
});

test("existing legacy config.json without mode + seed model-follow uses model-follow; saving old fields keeps state", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "sfs-legacy-file-seed-"));
  mkdirSync(join(root, "web-search-session-follow"), { recursive: true });
  writeFileSync(join(root, "web-search-session-follow", "config.json"), JSON.stringify({
    priority: ["magpie-responses"],
    fallback: "official"
  }));
  const h = makeHarness(t, {
    root,
    config: { mode: "model-follow", priority: ["magpie-responses"], fallback: "official", routes: {} }
  });
  const before = await h.http("GET", "config");
  assert.equal(before.body.mode, "model-follow");
  assert.equal(before.body.modeSource, "seed");
  assert.deepEqual(before.body.priority, ["magpie-responses"]);
  assert.equal(before.body.fallback, "official");

  const saved = await h.http("POST", "config", { priority: ["session"], fallback: "none" });
  assert.equal(saved.code, 200);
  assert.equal(saved.body.mode, "model-follow");
  assert.deepEqual(saved.body.priority, ["session"]);
  assert.equal(saved.body.fallback, "none");
  const doc = loadRuntimeConfig(root);
  assert.equal(doc.mode, undefined);
  assert.deepEqual(doc.priority, ["session"]);
  assert.equal(doc.fallback, "none");
  const after = await h.http("GET", "config");
  assert.equal(after.body.mode, "model-follow");
  assert.equal(after.body.modeSource, "seed");
  await h.callSearch(h.addAgent("native-provider", "vendor/native-after-legacy-save"), { query: "still model-follow" });
  assert.equal(h.logs.native.length, 1);
  assert.equal(h.logs.fetch.length, 0);
});

test("settings client sends only main-session identity, guards in-flight responses, and labels native vs Magpie", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.match(client, /mainSessionId = useSessions\(selectMainSessionId\)/);
  assert.match(client, /const requestedSessionId = mainSessionId;/);
  assert.match(client, /kind: "model-follow-follow", sessionId: requestedSessionId/);
  assert.match(client, /kind: "model-follow-fixed", provider, model/);
  assert.match(client, /固定模型测试/);
  assert.match(client, /未找到唯一的当前主会话/);
  assert.match(client, /"实际模型："/);
  assert.match(client, /"模型路由键（不调用模型）："/);
  assert.match(client, /"实际线路："/);
  assert.match(client, /不会填入默认模型|不会填默认模型/);
  // In-flight response generations: session switch/unmount/re-click and fixed input edits.
  assert.match(client, /const followSeq = react\.useRef\(0\);/);
  assert.match(client, /const fixedSeq = react\.useRef\(0\);/);
  assert.match(client, /if \(followSeq\.current !== seq\) return;/);
  assert.match(client, /if \(fixedSeq\.current !== seq\) return;/);
  assert.match(client, /return \(\) => \{ followSeq\.current \+= 1; \};/);
  assert.match(client, /fixedSeq\.current \+= 1; setFixedBusy\(false\); setFixedProvider/);
  assert.match(client, /fixedSeq\.current \+= 1; setFixedBusy\(false\); setFixedModel/);
  assert.match(client, /if \(followSeq\.current === seq\) setFollowBusy\(false\);/);
  assert.match(client, /if \(fixedSeq\.current === seq\) setFixedBusy\(false\);/);
  // Host verifies only the specified active session and its requestContext.
  assert.match(client, /Host 已核验指定的活动会话及其真实 requestContext/);
  assert.doesNotMatch(client, /已由 Host 核验真实活动会话/);
  // Test result sample links: only http/https become anchors; others stay text.
  assert.match(client, /parsed\.protocol === "http:" \|\| parsed\.protocol === "https:"/);
  assert.match(client, /safeUrl\s*\? jsx\("a"/);
  assert.doesNotMatch(client, /jsx\("a", \{ href: s\.url/);
  // Failure cards keep the line metadata.
  assert.match(client, /const meta = resultMetaLines\(t\);/);
  assert.match(client, /children: \[outcome, \.\.\.metaNodes\]/);
});
