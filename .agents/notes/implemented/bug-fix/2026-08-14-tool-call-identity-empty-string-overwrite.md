# Agent Note: Tool-call identity survives empty-string continuation deltas

Status: implemented

English | [中文](2026-08-14-tool-call-identity-empty-string-overwrite.zh.md)

## Problem

Every tool call in every session against a user-configured OpenAI-compatible gateway (DashScope `compatible-mode/v1`, wired into the `deepseek-official` route through `llm-deepseek` settings) failed with `ToolNotFoundError: unknown tool ""`. The session log showed each call's assembled `name` and `id` empty from the first logged chunk onward, while the argument JSON was intact and correct for the tool the model had chosen — so the model kept retrying the same call until the loop guard intervened.

The OpenAI streaming contract says a tool call's `id` and `function.name` appear on the first delta only and are omitted afterwards. DashScope instead repeats both fields as explicit empty strings on every continuation delta. `translate` guarded the identity fields with `!== undefined`, so the first delta set the real values and the second delta's `""` overwrote them; the block closed with `CallId("")` and name `""`, and the executor correctly reported no such tool.

## Decision

`translate` extends a tool-call block's identity only from a non-empty value: `if (call.id)` and `if (call.function?.name)`. An empty string is treated as absent, matching both wire behaviors — spec-conformant gateways that omit the fields and gateways that repeat them empty. `WireToolCallDelta`'s JSDoc records the gateway deviation so the type documents why the truthiness guard is not sloppiness.

The regression test in `tests/translate.spec.ts` replays the captured DashScope shape (first delta with real identity, continuation deltas with `id: ""` / `name: ""`) and asserts the identity survives into the `block-end` call.

## Alternatives considered

- **Strict spec parsing plus a per-gateway compat flag.** Rejected: it moves a one-line tolerance into configuration surface, and the flag's default would have to be the tolerant behavior anyway to keep the failing deployment working. Nothing legitimate conveys an empty call id or tool name on any known gateway.
- **Fixing downstream in `BlockAssembler`.** Rejected: the assembler receives what `translate` yields, and `translate` already yields the accumulated identity per delta; teaching the assembler to ignore empty ids would duplicate the decision one layer from the wire data it interprets.

## Consequences

Tool calls against empty-string-repeating gateways now execute with their real names and ids. A gateway that legitimately announced a tool named `""` would be dropped — no known provider does, and such a call was already unexecutable (`unknown tool ""`). Spec-conformant streams are unaffected: omitted fields never reach the guard.
