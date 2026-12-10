import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyStats, finalText, foldEvent } from "../../src/gaia/stream.ts";

const block = (id: string, content: object[], out = 10) =>
  JSON.stringify({ type: "assistant", message: { id, content, usage: { output_tokens: out } } });

test("stream: blocks of one message count as one turn and one usage", () => {
  let s = emptyStats();
  for (const line of [
    block("m1", [{ type: "text", text: "thinking" }]),
    block("m1", [{ type: "tool_use" }]),
    block("m2", [{ type: "tool_use" }]),
  ]) {
    s = foldEvent(s, line);
  }
  assert.equal(s.turns, 2);
  assert.equal(s.toolCalls, 2);
  assert.equal(s.usage.output, 20);
});

test("stream: the stage answer is found even when a Stop nudge ends the session", () => {
  let s = emptyStats();
  s = foldEvent(s, block("m1", [{ type: "text", text: '{"summary": "spec written"}' }]));
  s = foldEvent(s, block("m2", [{ type: "text", text: "No response requested." }]));
  s = foldEvent(s, JSON.stringify({ type: "result", result: "No response requested." }));
  assert.equal(finalText(s), '{"summary": "spec written"}');
});

test("stream: the result text wins when it holds the answer", () => {
  let s = emptyStats();
  s = foldEvent(s, block("m1", [{ type: "text", text: '{"summary": "old"}' }]));
  s = foldEvent(s, JSON.stringify({ type: "result", result: '{"summary": "new"}' }));
  assert.equal(finalText(s), '{"summary": "new"}');
});
