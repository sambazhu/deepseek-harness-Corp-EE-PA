# @deepseek-ai/dsh-web-search-bailian

[English](README.md) | 中文

面向 harness [web 能力缝](../web/README.md)（`ctx.web`）的、阿里云百炼（DashScope）支撑的 `WebSearchProvider`。它调用 DashScope **原生 text-generation API**（`POST {baseURL}/generation`）并启用 `enable_search` 与 `search_options`，把端点返回的结构化 `search_info.search_results[]` 条目映射为该缝的规范化 `WebSearchResult`。

这是一个**实现**包：向 `ctx.web` 注册 provider，每次搜索经由可选的 `ctx.credentials` 缝解析凭据，不注册面向模型的工具。与其他搜索 provider 相同，它是函数/命名空间插件（`inject: ['web']`）。DashScope 线上格式是 provider 私有细节——它**不会**让本 provider 依赖 `ctx.llm`。

## 为什么用原生 text-generation API

DashScope 在三种协议上提供联网搜索；只有原生 text-generation API 同时支持**完整搜索特性集**（`search_strategy`、强制搜索、垂直搜索、时间新鲜度、来源限定）**与**结构化可引用来源（携带 `title`/`url`/`site_name` 的 `search_info.search_results[]`）。OpenAI 兼容的 Responses API 返回结构化来源但不支持策略控制；Chat Completions 接受策略控制但不返回任何来源。因此本 provider 使用原生 API，绝不从模型散文中抓取 URL。

**严格模式**：若响应中没有携带 URL 的 `search_info.search_results[]` 条目（原生搜索未触发），provider 抛出 `WebError` `WEB_PROVIDER_ERROR`，而不是降级为散文抓取。

计费遵循百炼联网搜索规则：辅助模型的 token 费用加上按次的搜索策略费（无免费额度）。

## 配置

| 键 | 默认值 | 含义 |
|---|---|---|
| `apiKey` | 省略 | 字面 DashScope API key。优先使用 `apiKeyEnv`，避免密钥进入配置；非空字面值优先。 |
| `apiKeyEnv` | `DEEPSEEK_API_KEY` | 每次搜索经 `ctx.credentials` 解析的凭据引用；该缝缺席时取进程环境。默认 `DEEPSEEK_API_KEY`（而非 `DASHSCOPE_API_KEY`），因为 harness profile 已把用户的 DashScope key 以该名称供聊天适配器使用；密钥另存他名时改此项。取不到值时调用以 `WEB_PROVIDER_UNAVAILABLE` 失败。 |
| `baseURL` | `https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation` | 原生 text-generation 端点基址；追加 `/generation`。回退到任意环境层的 `$BAILIAN_SEARCH_BASE_URL`。不可解析的值使 provider 不可用。 |
| `model` | `deepseek-v4-flash-0731` | 支持原生 `enable_search` 联网搜索的百炼模型名。 |
| `maxOutputTokens` | `2048` | 正整数，Generation 请求生成 token 的上限。 |
| `searchStrategy` | `turbo` | 搜索策略：`turbo`（均衡）、`max`（召回）或 `agent`。 |

```yaml
- id: web-search-bailian
  name: '@deepseek-ai/dsh-web-search-bailian'
  config:
    apiKeyEnv: DEEPSEEK_API_KEY
    baseURL: https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation
    searchStrategy: turbo
```

上面的条目是 `web-search-bailian` Settings 节的基线层：其上的用户层在**下一次**搜索生效，因为 provider 按调用投影该节，而非在注册时固化。端点或模型变更因此不会让该缝的 provider 选择闪烁。`apiKey` 带 `role('secret')`，任何层中都不随 `describe()` 响应外发——配置面只能得知凭据域是否为 `apiKeyEnv` 所指的引用存有值，永远无法得知某层是否携带字面 key。

## 映射

`sources[]` 来自 `search_info.search_results[]` 条目：`url` ← `url`，`title` ← `title`，`snippet` ← `site_name`。条目按 URL 去重（首次出现优先）；无 URL 的条目跳过。与其他 provider 不同，本 provider 在辅助模型生成了应答文本时（取 `output.choices[0].message.content`，回退 `output.text`），将其作为 `content` 一并返回——DeepSeek provider 不信任任何 provider 生成的散文。

结果可能超出该缝请求的来源上限；该缝通过截断 `sources[]` 并置 `truncated` 来执行 `maxResults`。

Provider 故障成为 `WEB_PROVIDER_ERROR`（HTTP 错误在响应体携带字符串 `message` 时透传该消息；401/403 追加 `DASHSCOPE_API_KEY` 凭据提示）；缺失 key 成为 `WEB_PROVIDER_UNAVAILABLE`；调用方取消成为 `WEB_ABORTED`。HTTP 重定向以 `redirect: 'error'` 拒绝，表现为 `WEB_PROVIDER_ERROR`。

## 模型体验

### 辅助百炼搜索请求

#### 模型看到什么

一个独立的百炼模型收到的用户文本恰为 `Perform a web search for the query: <query>`，并启用 `enable_search`。该请求不属于会话模型的上下文。

#### Token 影响

每次搜索产生独立的 provider 输入与输出 token；`maxOutputTokens` 限制生成输出，每次调用在模型 token 之外按搜索策略计费。

#### KV Cache 影响

独立于会话请求缓存。辅助指令可构成稳定前缀，但查询或模型路由一旦变化，复用从首个差异处中断。

### 会话工具结果（间接）

#### 模型看到什么

经由 [`dsh-tool-web`](../tool-web/README.md)，会话模型看到辅助模型的应答文本，以及来自结构化搜索结果的去重 URL、标题与站点名摘要。本 provider 的确切故障包括可行动的不可用消息 `Bailian search is unavailable: no API key resolved`、`Bailian search aborted`、`Bailian search request failed: <error>`、`Bailian returned no search_info sources; the request may not have triggered native web search`、`Bailian search response parsing failed: <error>`；HTTP 故障保留端点消息。错误包装由消费方负责。

#### Token 影响

注册不产生直接会话 token。结果 token 随应答文本与返回来源数量增长，随后由该缝执行请求的来源上限。

#### KV Cache 影响

只追加；新可见内容位于可复用请求前缀之后，不会使既有 KV-cache 条目失效。

## 已知限制与后续工作

- **一次搜索花费一整轮 Generation 模型调用**——延迟、生成 token 加上按次搜索策略费；该协议特性集下百炼不提供专用检索端点。
- **应答文本由 provider 侧模型生成**——`content` 是辅助模型对搜索结果的散文描述，不是逐字摘录；它可能误述自身检索（例如在返回新鲜来源的同时声称无法实时搜索）。只需要可引用事实的调用方应以 `sources[]` 为准。
- **动态凭据可用性在操作内解析**——同步的 `available()` 契约能确认解析器存在，但无法查询异步凭据存储。被选中而无 key 的 provider 因此以 `WEB_PROVIDER_UNAVAILABLE` 使搜索失败；稳定的搜索 schema 保持注册。
- **超量返回的来源仍消耗 token**——原生 API 无结果数量旋钮，`maxResults` 仅由该缝事后截断执行。
- **无请求日志**——与 `dsh-web-search-deepseek` 不同，本 provider 不记录辅助请求会话事件；有需要时按同样的 log-only 信封模式补充。
