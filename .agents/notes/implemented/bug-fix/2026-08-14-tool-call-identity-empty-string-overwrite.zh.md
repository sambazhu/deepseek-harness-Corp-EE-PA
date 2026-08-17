# Agent Note：工具调用标识在空字符串续传 delta 下存活

Status: implemented

[English](2026-08-14-tool-call-identity-empty-string-overwrite.md) | 中文

## 问题

在一个用户配置的 OpenAI 兼容网关(DashScope `compatible-mode/v1`,经 `llm-deepseek` 设置接入 `deepseek-official` 路由)上，每个会话的每一次工具调用都以 `ToolNotFoundError: unknown tool ""` 失败。会话日志显示每个调用组装出的 `name` 和 `id` 从首个记录块起就是空的，而参数 JSON 完好且与模型所选工具精确匹配——于是模型不断重试同一调用，直到 loop guard 介入。

OpenAI 流式契约规定工具调用的 `id` 和 `function.name` 只出现在首个 delta,后续 delta 省略这两个字段。DashScope 却在每个续传 delta 上以显式空字符串重复它们。`translate` 用 `!== undefined` 判定标识字段，首个 delta 设置了真实值，第二个 delta 的 `""` 就把它们覆盖掉；块以 `CallId("")` 和名字 `""` 关闭，执行器正确地报告不存在该工具。

## 决策

`translate` 只从非空值扩展工具调用块的标识:`if (call.id)` 与 `if (call.function?.name)`。空字符串视为缺省，同时覆盖两种线上行为——按规范省略字段的网关与以空串重复字段的网关。`WireToolCallDelta` 的 JSDoc 记录了该网关偏差，说明真值判断不是疏忽。

`tests/translate.spec.ts` 的回归测试回放捕获到的 DashScope 形态(首 delta 携带真实标识，续传 delta 携带 `id: ""` / `name: ""`),断言标识存活到 `block-end` 的调用里。

## 备选方案

- **严格按规范解析加每网关兼容开关。** 否决：它把一行的容忍度搬进配置面，而开关的默认值反正必须是容忍行为，否则出问题的部署无法工作。没有任何已知网关会合法地传达空的调用 id 或工具名。
- **在下游 `BlockAssembler` 修。** 否决：组装器收到的是 `translate` 产出的内容，而 `translate` 已经按 delta 产出累积后的标识；让组装器忽略空 id 会把决策复制到离它所解释的线上数据更远的一层。

## 影响

面对空串重复型网关，工具调用现在以真实名字和 id 执行。合法宣告名为 `""` 的工具的网关会被丢弃——没有已知提供方这样做，且这样的调用本来就不可执行(`unknown tool ""`)。符合规范的流不受影响：省略的字段根本到不了这个判断。
