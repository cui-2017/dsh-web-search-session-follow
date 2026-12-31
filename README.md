# dsh-web-search-session-follow · v0.3.0

> DeepSeek Harness `web_search` 插件：**本次聊天实际用哪个模型，搜索就按它所属的线路走**。
> 属于 Magpie 来源的模型 → 由该来源自己的本地 Magpie `/messages` 端点处理搜索；其他来源 → DSH 原生内置直连 Search API（不额外调用模型）。
> 旧版 `priority-chain` 优先级链/回退语义原样保留，升级不会静默改变旧部署的行为。

- 运行环境：DSH `0.4.0-rc.2`（已在 0.4.0-rc.2 上实测；其他版本未验）
- 运行时依赖：无（仅 Node 内置模块）
- 测试：`npm test`，77 例全部通过（旧 46 + 新 31；测试位于 `test/`）；全部使用 mock fetch / 合成凭据，不发起真实网络搜索

---

## 1. 两种路由模式

| 模式 | 行为 | 何时生效 |
|---|---|---|
| `model-follow` | 按本次 `web_search` 所属模型调用的实际 `{provider, model}` 硬分流（见下） | 推荐；本包 `cordis.patch.yml` 新安装种子已设为该模式 |
| `priority-chain` | 保留 v0.1/v0.2 的优先级链、回退与 `routes` 语义（旧行为，未改） | 旧配置未写 `mode` 时默认保持此模式 |

**模式解析顺序：** 运行时 `config.json` 的显式 `mode` ＞ `cordis.patch.yml` 种子 `mode` ＞ 默认 `priority-chain`。
- 未写 `mode` 的旧 `config.json` / 旧 cordis 配置**不会**被悄悄解释为 `model-follow`。
- 在设置页切换并保存后，运行时 `config.json` 优先，立即对下一次搜索生效（无需重启）。
- ⚠️ **已安装的 profile 注意事项：** 现有 profile 的 `web-search-session-follow` 条目自带 `config`（旧 `priority/fallback/routes`，无 `mode`），会覆盖包内新种子。部署后需要在 profile 该条目中显式加 `mode: model-follow`，或在「设置 → Web 搜索」保存一次（写入运行时 `mode`），否则仍走旧 `priority-chain` 兼容行为。

运行时配置保存位置：`<DSH_HOME>/web-search-session-follow/config.json`（`DSH_HOME` 未设置时为 `~/.dsh`）。

---

## 2. `model-follow` 的工作原理

### 2.1 绑定「当次模型请求」，不读下拉框

1. DSH `0.4.0-rc.2` 在工具执行前派发公开瀑布事件 `tools/execute`。插件注册一个全局（未加标签）监听器，仅拦截 `exec.name === "web_search"`。
2. 在 `next()` 之前，对 `exec.agent.session.requestContext()` 做一次不可变快照，取其中最近一次真实构造/发出的模型请求上下文 `{provider, model}`。
3. 快照经 `AsyncLocalStorage` 只传给本次工具执行异步链上的搜索调用（`src/model-binding.js`）。
4. 之后在 `ctx.web.registerSearchProvider({ id: "session-follow" })` 的 `search()` 中使用这份快照。

因此：
- 同一会话的并发多查询、中途切换模型、页面正在改下拉框，都不会让已发出的调用漂移；下一次工具调用才使用新选择。
- 没有「全局最后模型」「页面当前值」「历史第一条消息」之类的兜底。
- 若没有该绑定、Agent/会话缺失、`requestContext()` 缺失或 `llmProvider` 与绑定不一致 → **拒绝发送**，不猜线路。

> 无需修改已安装的 DSH 核心：原生 `web_search` 目前只向 `ctx.web.search` 传 `llmProvider`，本插件用公开的 `tools/execute` 瀑布补上完整 `{provider, model}` 的当次绑定。

### 2.2 Magpie 来源 → 该来源自己的消息端点

来源发现（`src/model-follow.js` 的 `discoverMagpieSources`）在每次搜索时读取**当前 Loader 条目**：

1. 所有启用的 `dsh-magpie-connect` 条目：以其 `providerId`（默认 `dsh-magpie-connect`）和生效的 `baseUrl` 建立 Magpie 来源，并记录其网关 origin。
2. 所有启用的 `@deepseek-ai/dsh-llm-pi-ai` 条目 `config.providers` 中的自定义 provider：**仅当其自身 `baseURL` 的 origin 与已知 Magpie 网关 origin 完全一致时**才绑定为 Magpie 来源，并保留它自己的 `baseURL`、协议、`apiKeyEnv`。按真实 pi-ai 语义，**只通过 `apiKeyEnv` 经 credentials 服务/环境变量解析凭据，不使用 profile 里的字面 `apiKey`**（字面 `apiKey` 不会覆盖 `apiKeyEnv`，只有 `apiKey` 无 `apiKeyEnv` 时该来源会因缺凭据失败）。
3. 不按模型名、是否含 `/`、内置列表或旧 `routes` 猜测。同名模型在不同 provider 下会按各自来源分流。
4. **重复来源冲突 fail-closed：** 同一 provider id 出现在多个 `dsh-magpie-connect` 条目或多个 Magpie 来源配置中时，不挑选其中之一，而是把该来源标记为无效并拒绝发送。参考部署的 profile 没有重复来源。
5. **已知范围限制（P2-3）：** 通过 `ctx.piAiProviders.register()` 由其他插件行注册的 pi-ai provider 不在当前发现范围内（参考部署的 profile 无此形态；未识别的 provider 会按非 Magpie 走原生直连，不会被当作 Magpie）。实际 pi-ai 运行时路由可能包含独立行与 `providers` 字典的组合，本版本只读取 Loader 条目的 `config.providers`，未做 provider-row 全量合并；部署后若新增该形态，应先在真实 Loader 下核验或扩展发现逻辑。

**端点（不交换 host/port，不重新解释 Magpie 选路）：**

| 来源 | 计算方式 |
|---|---|
| `dsh-magpie-connect` | `{生效 baseUrl}/messages`（默认 `http://127.0.0.1:3425/v1/messages`；与 Magpie 自己的 `searchViaMagpieModel` 一致） |
| pi-ai `anthropic-messages` | `{baseURL}/v1/messages`（与 Anthropic SDK 的拼接行为一致；参考部署的 profile 的 `magpie-anthropic` `baseURL` 为 `http://127.0.0.1:3425`，得 `.../v1/messages`） |
| 其他 pi-ai 协议（`openai-responses` / `openai-completions`） | `{baseURL}/messages`（参考部署的 profile 为 `.../v1/messages`） |

**Magpie 页设置覆盖（仅 `dsh-magpie-connect` 来源）：** 与 Magpie 设置存放在同一位置按字段合并：`<DSH_HOME>/storages/magpie-connect/settings.json`（若该插件条目显式配置 `dataDir`，则为 `<dataDir>/settings.json`；仅在默认目录且新文件不存在时兼容读取旧 `~/.dsh-magpie-connect/settings.json`）。`baseUrl` / `apiKey` 字段优先于 patch 配置。文件存在但不可读、非 JSON 或字段无效 → 该来源直接失败，不回退旧地址或换线路。pi-ai provider 的配置不读取此 `settings.json`。

**请求：**
- `POST` 该来源的消息端点；`redirect: "error"`（不跟随重定向）。
- 头：`authorization: Bearer <key>`、`x-api-key: <key>`、`anthropic-version: 2023-06-01`、`content-type: application/json`、`accept: application/json`、`user-agent`。
- 体：`{model: 本次实际 model 原值（含斜杠/大小写，不 trim 成别的值）, max_tokens: 4096, messages: [...本次 query...], tools: [{type: "web_search_20250305", name: "web_search", max_uses: 5}], thinking: {type: "disabled"}}`。
- 凭据解析：`dsh-magpie-connect` 使用 Magpie 页设置/patch 的字面 `apiKey`；pi-ai provider 只解析 `apiKeyEnv`（经 DSH credentials 服务 → 环境变量，沿用既有 `resolveKey`），字面 `apiKey` 不参与。
- 该线路会**额外调用模型**（由 Magpie 消息端点完成服务端搜索并生成响应）；设置页的「固定模型测试」会如实显示 `extraModelCall: true`。

### 2.3 非 Magpie 来源 → DSH 原生内置直连 Search API

所有非 Magpie 来源（内置 DeepSeek 模型、其他自定义 provider 等）统一委派给 DSH 已注册的原生搜索 provider **`deepseek-search-api`**（`@deepseek-ai/dsh-web-deepseek-api`）：

- 通过 `ctx.web.searchProviders.get("deepseek-search-api")` 直接取已注册实现并调用其 `search({query, maxResults?, llmProvider}, signal)`，**不经过 `ctx.web.search`**，因此不会回到本插件造成递归。**私有耦合提示：** `ctx.web.searchProviders` 是 DSH `0.4.0-rc.2` 的运行时字段（Map），不是稳定的公开搜索 API；若该字段缺失或原生 provider 未注册，本插件 fail-closed 报错，不尝试其他线路。DSH 升级后需重新核验此耦合。
- 这是直连 `/v1/tools/search` 的 Search API：**不额外调用模型**，按 DSH 既定凭据/账号与计费规则工作（跟随真实工具执行时的 initiating Agent；`ctx.deepseekAuth` 决定用账号授权还是 API Key）。不可用或缺少授权时直接失败，不换线路。
- **为什么不使用内置 `deepseek-official`（Anthropic Messages + `web_search_20250305`）作为非 Magpie 搜索线路：**
  1. 该线路会**额外调用模型**，且依赖当前会话发起者授权；
  2. 参考部署的 profile 已把 `web-search-deepseek` 指向本地 Magpie 网关（`baseURL: http://127.0.0.1:3425/v1`、`model: minimax-code/DeepSeek-Flash`），不能用来证明「非 Magpie 不误发 Magpie」；
  3. 直连 Search API 没有上述问题，是 DSH 真实注册的内置 provider，原生能力边界可直接复用。
- 该选择适用于当前版本的全部非 Magpie provider（不区分是不是 `deepseek-official`）。若未来需要「非 Magpie 但走内置官方模型版搜索」，需另行设计并重新验收。

### 2.4 失败、取消、回退

- **无自动回退、无重试、无换线路。** `priority` / `fallback` / 旧 `routes`（包括其中的 Magpie 条目）在 `model-follow` 下不参与线路选择或失败回退。
- Magpie 失败：不跟随重定向，不复制整段上游响应体。非 2xx 时保留 HTTP 状态、provider/model/endpoint，以及**有界且脱敏的短诊断**：响应为 JSON 时只取 `error.type` / `error.code` / `error.message` 或顶层 `error` 字符串 / `type` / `code` / `message` 的短文本；非 JSON 时取清洗截断后的短文本（≤240 字符）。所有诊断字段先经已解析 `apiKey`（含去空白/URL 编码变体）及通用 `Authorization` / `Bearer` / `x-api-key` 模式脱敏，控制字符被清除；响应头 `request-id` / `requestId` / `x-request-id` 会脱敏截断后保留为 `requestId` 便于排查。**不尝试原生搜索或旧路由。**
- **失败审计：** Magpie 的 HTTP 非 2xx、网络失败、响应解析失败、缺凭据都会先写一条失败审计（与成功相同的安全路由元数据 + `fallback: false` + `status`（若有）+ `errorType` / `errorCode` / `errorMessage`（脱敏、≤240 字符）+ `requestId`（若有）+ `query`；测试另带 `test: true`），再抛出脱敏错误；成功仍写原有审计。早期来源解析失败没有可解析线路，按测试结果返回 `线路未解析` 占位。
- 原生失败：不带 `fallback` 地抛错，不尝试 Magpie 或旧路由。
- 取消：只把本次调用收到的 `signal` 透传给该次 fetch/原生 search（固定与跟随测试另有 30 秒超时），不影响其他并发调用。
- `request.llmProvider`（若提供）必须等于绑定的 provider，否则拒绝发送。

---

## 3. 旧 `priority-chain` 模式兼容

- 完全保留 v0.1/v0.2 的优先级链、回退、三方言（`anthropic-web-search` / `openrouter-online` / `zai-web-search`）、DeepSeek 账号授权、审计与固定路由测试行为；原有 46 项测试仍全部通过。
- `priority` / `fallback` / `routes` 仅在 `priority-chain` 模式或「固定路由测试」中生效。
- 保存旧字段不会丢掉已显式选择的 `mode`；旧格式 `config.json` 读入后不含 `mode`。
- 设置页/接口继续显示兼容字段，并明确标注「仅 priority-chain 模式使用」。

---

## 4. 设置页与 HTTP API

客户端 `client/client.js`（设置 → Web 搜索）：
- 模式选择（`model-follow` / `priority-chain`）与当前生效来源说明；保存后重新加载完整配置视图。
- 旧优先级链编辑与逐路由「固定路由测试」（保持旧功能）。
- **固定模型测试**：手填 `provider` 与完整 `model`，按 `model-follow` 规则真实执行一次搜索，独立于任何会话/页面选择/旧优先级；明确显示 `provider`、`model`、`actualModel`、来源（`magpie`/`native`）、`routeKind`、`endpointClass`、`endpoint`、是否额外调用模型。
  - 原生 Search API 不把路由键当作实际调用模型：`model` 字段保留为路由键兼容，`actualModel: null`、`extraModelCall: false`，`line` 明写「原生 Search API；路由键 X/Y，不调用该模型」；客户端对 native 显示「模型路由键（不调用模型）」，对 Magpie 显示「实际模型」。
  - 早期解析失败（缺 provider/model、来源发现失败、来源配置无效等）也返回明确的 `line: "线路未解析：…"`、`source: "unresolved"`、`routeKind: "unresolved"` 等占位字段，失败卡同样显示线路。
  - 固定测试不借用当前聊天会话：若可用，会经 `agents.withoutInitiator()` 清除继承的发起者。原生 Search API 在无发起者时按 DSH 自身规则解析凭据；若只配置了账号授权，可能报缺少授权——这是如实结果，不换线路。
- **跟随测试（指定活动会话）**：仅在浏览器能通过 `useSessions` 看到**唯一** `retainedBy.mainView > 0` 的主会话时启用；只把该 `sessionId` 发给 Host。**边界：客户端选择唯一 `mainView` 是客户端约定；Host 只承诺核验“指定的这个活动会话”及其真实 `requestContext()`，不证明它就是客户端当前主会话。**
  - Host 经 `ctx.agents.get(sessionId)` 查找活动 Agent 并读取其真实 `session.requestContext()`；客户端提交的 `provider`/`model`/`llmProvider` 被忽略。
  - 找不到会话、会话尚无已发送的模型请求上下文、当前模式不是 `model-follow` → 明确失败，**不填默认模型、不借用其他会话**。
  - 真实会话测试会在 `agents.withInitiator(agent, …)` 中执行，以跟随该会话的原生授权；结果标记 `sessionVerified: true`、`sessionId`、`boundProvider`、`boundModel`。
  - 该测试读取的是该会话**最近一次真实模型请求**的上下文；切换主会话时清空测试结果并使在途请求失效，旧响应被丢弃，不沿用旧会话的验证结果。
- **在途竞态保护：** 客户端为跟随测试与固定模型测试分别维护递增请求代际（`useRef` 序号）。切换 `mainSessionId`、卸载组件、重新点击测试、修改固定模型输入/provider 或切换来源填充按钮时递增代际并清空旧结果/忙碌状态；旧响应返回时若代际不匹配则丢弃，不能落在新会话横幅下或覆盖新结果。
- **测试结果链接：** 仅 `http://` 与 `https://` 样本 URL 生成可点击 `<a>`；其他协议（如 `javascript:`、`file:`、`data:`）或不可解析 URL 以纯文本显示。

HTTP 路由（`webServer` 存在时注册在 `/web-search` 前缀下）：

| 方法与路径 | 作用 |
|---|---|
| `GET /web-search/config` | 完整视图：`mode`、`modeSource`、`priority`、`fallback`、`routes`、`modes`、`modelFollow`（来源、错误、原生线路、说明、测试方式） |
| `POST /web-search/config` | 保存 `mode`、`priority`、`fallback`（任意子集；旧字段兼容） |
| `POST /web-search/test` | 见下 |

`POST /web-search/test` 的请求体：

| 请求体 | 行为 |
|---|---|
| `{"key":"<路由 key>"}`（旧格式） | 旧固定路由测试；路由模型固定取 `route.model`（zai 缺省为 `glm-5.3-flash`，anthropic 缺省为 `deepseek-v4-flash`；openrouter 必须配置 `route.model`）。不再借用当前会话模型。`key: "session"` 明确拒绝。 |
| `{"kind":"model-follow-fixed","provider":"…","model":"…"}` | 固定模型测试，返回 `testKind: "fixed-model"`。两者必填，不填默认值。 |
| `{"kind":"model-follow-follow","sessionId":"…"}` | 跟随测试，返回 `testKind: "follow"`；只接受 `sessionId`，其他 provider/model 字段不转发。 |

成功/失败结果统一带 `ok`、`testKind`、`provider`、`model`、`actualModel`、`source`、`routeKind`、`endpointClass`、`endpoint`、`line`、`extraModelCall`、`searchModel`、`sessionContext` 等字段（失败时尽量保留已知的分类信息；早期解析失败带 `线路未解析` 占位）。

---

## 5. 审计、安全与隐私

- 成功搜索与测试、以及 Magpie 失败路径向 `<DSH_HOME>/web-search-session-follow/audit.jsonl` 追加 JSON 行。
- `model-follow` 成功写入：`provider`、`model`、`actualModel`、`source`、`routeKind`、`endpointClass`、`endpoint`、`protocol`、`extraModelCall`、`fallback: false`、`query` 等；测试另带 `test: true`。**不写** `apiKey`、`Authorization`/`x-api-key`、请求头或上游响应体。
- Magpie 失败审计在相同安全路由元数据上增加 `status`（若有）、`errorType`/`errorCode`/`errorMessage`（若上游提供且经 allowlist/清洗/脱敏，消息≤240 字符）、`requestId`（若有）与 `query`。错误文本只含状态、安全字段与脱敏短诊断；不复制上游正文。UI 的来源列表只显示端点与 `hasCredential` 布尔值，不返回凭据值。旧路由诊断仍会提取错误详情并用已知 `apiKey` 脱敏。
- 含用户名/密码的网关 URL、非 `http(s)` URL 被拒绝；查询串/片段不进入端点。
- 与旧版相同：**不向会话日志写入任何事件**（本地文件审计）。

---

## 6. 安装与配置

本仓库是一个 DSH 插件包（`name: dsh-web-search-session-follow`），同时包含运行代码、设置页客户端与测试：

| 路径 | 说明 |
|---|---|
| `src/` | 服务端插件：模型绑定、硬分流、协议与响应映射、运行时配置、HTTP API、DeepSeek 账号授权 |
| `client/client.js` | 设置页「Web 搜索」分区（模式、来源列表、固定模型测试、跟随会话测试） |
| `cordis.patch.yml` | 插件包种子配置（新安装默认 `mode: model-follow`） |
| `test/` | 77 项 mock 测试（`npm test`） |
| `assets/` | 设置页截图 |

### 6.1 安装

- 用 DSH 插件管理器把包根目录安装为 profile 的插件包（或 `npm pack` 为 tgz 后安装）。安装后 profile 的依赖与 `dsh.profile.bundles` 应包含 `dsh-web-search-session-follow`。
- `package.json` 无 `dependencies`，不需要额外的 npm 包。
- 确认 profile 的 `web` 条目为 `searchProvider: session-follow`。

### 6.2 启用 `model-follow`

- **新安装：** 包内 `cordis.patch.yml` 的种子默认 `mode: model-follow`。
- **已安装旧版 profile：** 若 profile 的 `web-search-session-follow` 条目自带 `config`（旧的 `priority/fallback/routes`，没有 `mode`），该条目会覆盖包内新种子。需要在该条目显式加 `mode: model-follow`，或在「设置 → Web 搜索」切换模式并保存一次（写入运行时 `config.json` 的 `mode`，优先级高于种子）。没有 `mode` 的旧配置继续按 `priority-chain` 运行，不会被静默改变。
- 重载/重启 DSH 使新代码生效；模式保存到 `config.json` 后，下次切换保存无需重启。

### 6.3 运行测试

```bash
npm test
# 等价于 node --test --test-isolation=none
```

所有测试均使用 mock fetch 与合成凭据，不发起真实网络搜索。部分受限沙箱中 Node 需要 `--test-isolation=none`；常规环境也可用 `node --test`。

---

## 7. 验证状态

### 已通过

- **单元/模拟测试：** `npm test` → **77 例全部通过**（旧 46 + 新 31）。覆盖：当次 `requestContext()` 绑定（含同会话并发、中途切换、取消）、缺绑定与伪会话拒绝、Magpie 多来源发现与按来源凭据绑定、完整 model 原值、非 Magpie 零 Magpie fetch 的直连原生路径、Magpie/原生失败互不回退不重试、Magpie 400/401/429/502 与纯文本上游诊断的脱敏/截断/requestId/失败审计、pi-ai 仅用 `apiKeyEnv`、重复来源 fail-closed、响应块校验、旧配置兼容与 mode 优先级、固定/跟随测试早期失败线路占位、客户端请求代际与 http/https 链接白名单断言等。
- **实机验收（2027-01-01，Windows，DSH 0.4.0-rc.2，Magpie 网关插件 0.10.0）：**
  - 正常会话 `web_search`（当前模型 `magpie-anthropic / minimax-code/DeepSeek-Flash`）返回 6 条真实来源；审计显示 `routeKind=magpie-messages`、端点 `http://127.0.0.1:3425/v1/messages`、`fallback=false`、`extraModelCall=true`。
  - 设置页（设置 → Web 搜索）显示 `当前生效：model-follow`，并识别出 4 个 Magpie 来源：`dsh-magpie-connect`、`magpie-responses`、`magpie-anthropic`、`magpie`。
  - 「固定模型测试」对 `magpie-anthropic / minimax-code/DeepSeek-Flash` 返回 6 条结果，显示实际模型与 `/messages` 线路，并注明不使用任何会话。
  - 「跟随会话测试」绑定唯一 `mainView` 主会话，Host 核验该活动会话的真实 `requestContext`；实际模型与当前聊天一致，返回 6 条结果。
  - 验收共使用 3 次合成查询（1 次正常会话 + 2 次设置页测试），未切换模型、未运行收费扫描。

### 未实机验证（仅代码与模拟覆盖，或超出本次验收范围）

- 切换到其他 Magpie 模型的真实搜索；切换到非 Magpie 模型后走 DSH 原生 `deepseek-search-api` 的真实搜索、授权与计费（会产生真实调用/费用，未执行）。
- 其他 3 个 Magpie 来源（`dsh-magpie-connect`、`magpie-responses`、`magpie`）的真实搜索（本次只确认了界面识别与端点）。
- 真实上游失败不跨线路回退、错误诊断脱敏与失败审计、取消/并发、无唯一主会话时禁止跟随测试等实机场景（仅 mock 与静态覆盖）。
- 真实 Loader 条目形态差异；通过 `ctx.piAiProviders.register()` 由其他插件注册的 pi-ai provider-row；以及 `ctx.web.searchProviders` 这一 DSH 0.4.0-rc.2 私有运行时字段在升级后的兼容性（升级 DSH 后需复核）。

---

## 8. 许可与来源

- 本项目以 **MIT License** 开源，原版权声明见 [`LICENSE`](LICENSE)（Copyright (c) 2026 jasper）。
- 本项目基于 [NattoCB/dsh-web-search-session-follow](https://github.com/NattoCB/dsh-web-search-session-follow)（公开 MIT 项目）继续开发；`v0.3.0` 新增按当次工具调用模型绑定的 `model-follow` 硬分流、设置页固定/跟随测试及对应测试。本仓库是 `cui-2017` 的公开 fork。
