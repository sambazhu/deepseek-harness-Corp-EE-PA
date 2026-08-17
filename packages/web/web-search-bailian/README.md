# @deepseek-ai/dsh-web-search-bailian

English | [中文](README.zh.md)

An Aliyun Bailian (DashScope)-backed `WebSearchProvider` for the harness [web capability seam](../web/README.md) (`ctx.web`). It calls the DashScope **native text-generation API** (`POST {baseURL}/generation`) with `enable_search` and `search_options` enabled, and maps the structured `search_info.search_results[]` entries the endpoint returns into the seam's normalized `WebSearchResult`.

This is an **implementation** package: it registers a provider into `ctx.web`, resolves its credential for each search through the optional `ctx.credentials` seam, and does not register a model-facing tool. Like the other search providers, it is a function/namespace plugin (`inject: ['web']`). The DashScope wire format is a provider-private detail — it does **not** make this provider depend on `ctx.llm`.

## Why the native text-generation API

DashScope offers web search on three protocols; only the native text-generation API supports **both** the full search-feature set (`search_strategy`, forced search, vertical search, time freshness, source limiting) **and** structured citeable sources (`search_info.search_results[]` carrying `title`/`url`/`site_name`). The OpenAI-compatible Responses API returns structured sources but no strategy controls; Chat Completions accepts the controls but returns no sources at all. The provider therefore speaks the native API and never scrapes URLs out of model prose.

**Strict mode**: if the response carries no `search_info.search_results[]` entry with a URL (native search did not trigger), the provider throws `WebError` `WEB_PROVIDER_ERROR` rather than degrading to prose-scraping.

Billing follows Bailian's web-search rules: the auxiliary model's tokens plus a per-call search-strategy fee (no free quota).

## Config

| Key | Default | Meaning |
|---|---|---|
| `apiKey` | omitted | Literal DashScope API key. Prefer `apiKeyEnv` so no secret enters configuration; a non-empty literal wins. |
| `apiKeyEnv` | `DEEPSEEK_API_KEY` | Credential reference resolved for each search through `ctx.credentials`, or from the process environment when that seam is absent. `DEEPSEEK_API_KEY` (not `DASHSCOPE_API_KEY`) is the default because the harness profile already stores the user's DashScope key under that name for the chat adapter; override when keys live under another name. A missing value fails the call as `WEB_PROVIDER_UNAVAILABLE`. |
| `baseURL` | `https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation` | Native text-generation endpoint base; `/generation` is appended. Falls back to `$BAILIAN_SEARCH_BASE_URL` from any environment layer. An unparseable value makes the provider unavailable. |
| `model` | `deepseek-v4-flash-0731` | Bailian model name that supports native `enable_search` web search. |
| `maxOutputTokens` | `2048` | Positive-integer upper bound on generated tokens for the Generation request. |
| `searchStrategy` | `turbo` | Search strategy: `turbo` (balanced), `max` (recall), or `agent`. |

```yaml
- id: web-search-bailian
  name: '@deepseek-ai/dsh-web-search-bailian'
  config:
    apiKeyEnv: DEEPSEEK_API_KEY
    baseURL: https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation
    searchStrategy: turbo
```

The entry above is the base layer of the `web-search-bailian` Settings section: a user layer over it reaches the NEXT search, because the provider projects the section per call rather than capturing it at registration. The seam's provider selection therefore never flickers when an endpoint or model changes. `apiKey` carries `role('secret')`, so it never rides a `describe()` response in any layer — a configuration surface learns only whether the credentials domain holds a value for the reference `apiKeyEnv` names, never whether a layer carries a literal key.

## Mapping

`sources[]` comes from `search_info.search_results[]` entries: `url` ← `url`, `title` ← `title`, and `snippet` ← `site_name`. Entries are deduplicated by URL (first occurrence wins); entries without a URL are skipped. The provider additionally returns the auxiliary model's answer text as `content` (from `output.choices[0].message.content`, falling back to `output.text`) when one is present — unlike the DeepSeek provider, which trusts no provider-generated prose.

Results may exceed the seam's requested source bound; the seam enforces `maxResults` by truncating `sources[]` and setting `truncated`.

Provider failures become `WEB_PROVIDER_ERROR` (HTTP errors surface the endpoint's `message` when the body carries a string one; 401/403 append a `DASHSCOPE_API_KEY` credential hint); a missing key becomes `WEB_PROVIDER_UNAVAILABLE`; caller cancellation becomes `WEB_ABORTED`. HTTP redirects are rejected with `redirect: 'error'` and surface as `WEB_PROVIDER_ERROR`.

## Model Experience

### Auxiliary Bailian search request

#### What the model sees

A separate Bailian model receives exactly `Perform a web search for the query: <query>` as its user text with `enable_search` enabled. This request is not part of the conversation model's context.

#### Token effect

Separate provider input and output tokens are incurred for each search; `maxOutputTokens` caps generated output, and each call bills the search-strategy fee on top of the model tokens.

#### KV Cache effect

Independent of the conversation request cache. The auxiliary instruction can form a stable prefix, but each changed query or model route prevents reuse from its first difference.

### Conversation tool result, indirectly

#### What the model sees

Through [`dsh-tool-web`](../tool-web/README.md), the conversation model sees the auxiliary model's answer text plus deduplicated URLs, titles, and site-name snippets from the structured search results. This provider's exact failures include the actionable unavailable message, `Bailian search is unavailable: no API key resolved`, `Bailian search aborted`, `Bailian search request failed: <error>`, `Bailian returned no search_info sources; the request may not have triggered native web search`, and `Bailian search response parsing failed: <error>`; HTTP failures preserve the endpoint message. The consumer owns the error wrapper.

#### Token effect

Zero direct conversation tokens from registration. Result tokens scale with the answer text and returned sources, then the seam enforces the requested source bound.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

- **One search costs a full Generation model turn** — latency plus generated tokens plus the per-call search-strategy fee; Bailian exposes no dedicated retrieval endpoint under this protocol's feature set.
- **The answer text is provider-generated** — `content` is the auxiliary model's prose about the search results, not a verbatim extract; it can misdescribe its own retrieval (for example claiming no real-time search while returning fresh sources). Callers that need only citable facts should rely on `sources[]`.
- **Dynamic credential availability resolves inside the operation** — the synchronous `available()` contract can establish that a resolver exists but cannot query an asynchronous credential store. A selected keyless provider therefore fails the search with `WEB_PROVIDER_UNAVAILABLE`; the stable search schema remains registered.
- **Over-returned sources still cost tokens** — the native API exposes no result-count knob, so `maxResults` is enforced only post-hoc by seam truncation.
- **No request logging** — unlike `dsh-web-search-deepseek`, the provider records no auxiliary-request session event; adding one follows the same log-only envelope pattern when a need exists.
