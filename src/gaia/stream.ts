// Reads `claude -p --output-format stream-json --verbose` output, one JSON event per line.

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };
export type StreamStats = {
  turns: number;
  toolCalls: number;
  usage: Usage;
  usageSource: "result" | "estimate";
  result?: { isError: boolean; subtype?: string; text?: string };
  // Ids of the assistant messages seen. stream-json can send one event per content
  // block of the same message, so a turn is a distinct message id, not an event.
  messageIds: string[];
  // The last few assistant text blocks, newest last.
  texts: string[];
};

export const emptyStats = (): StreamStats => ({
  turns: 0,
  toolCalls: 0,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  usageSource: "estimate",
  messageIds: [],
  texts: [],
});

function usageOf(raw: unknown): Usage {
  const u = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const n = (k: string) => (typeof u[k] === "number" ? (u[k] as number) : 0);
  return {
    input: n("input_tokens"),
    output: n("output_tokens"),
    cacheRead: n("cache_read_input_tokens"),
    cacheWrite: n("cache_creation_input_tokens"),
  };
}

// Folds one line into the stats. Unknown or broken lines are ignored.
export function foldEvent(stats: StreamStats, line: string): StreamStats {
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(line);
  } catch {
    return stats;
  }
  if (event.type === "assistant") {
    const message = (event.message ?? {}) as Record<string, unknown>;
    const content = Array.isArray(message.content) ? message.content : [];
    const tools = content.filter((c) => (c as Record<string, unknown>)?.type === "tool_use").length;
    const texts = content
      .map((c) => c as Record<string, unknown>)
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .map((c) => c.text as string);
    const id = typeof message.id === "string" ? message.id : undefined;
    const seen = id !== undefined && stats.messageIds.includes(id);
    const u = usageOf(message.usage);
    const next: StreamStats = {
      ...stats,
      turns: seen ? stats.turns : stats.turns + 1,
      toolCalls: stats.toolCalls + tools,
      messageIds: id === undefined || seen ? stats.messageIds : [...stats.messageIds, id],
      texts: [...stats.texts, ...texts].slice(-5),
    };
    if (stats.usageSource === "estimate" && !seen) {
      next.usage = {
        input: stats.usage.input + u.input,
        output: stats.usage.output + u.output,
        cacheRead: stats.usage.cacheRead + u.cacheRead,
        cacheWrite: stats.usage.cacheWrite + u.cacheWrite,
      };
    }
    return next;
  }
  if (event.type === "result") {
    return {
      ...stats,
      usage: usageOf(event.usage),
      usageSource: "result",
      result: {
        isError: event.is_error === true,
        subtype: typeof event.subtype === "string" ? event.subtype : undefined,
        text: typeof event.result === "string" ? event.result : undefined,
      },
    };
  }
  return stats;
}

const USAGE_LIMIT = /usage limit|rate limit|limit reached|hit your .{0,20}limit|resets? (at|on) /i;

export function isUsageLimit(stats: StreamStats, stderr: string): boolean {
  const text = `${stats.result?.isError ? (stats.result.text ?? "") : ""}\n${stderr}`;
  return USAGE_LIMIT.test(text);
}

// The text that should hold a stage's JSON answer: the result text when it has an
// object, else the newest assistant text that has one. A Stop-hook nudge can make the
// result text something like "No response requested." after the real answer.
export function finalText(stats: StreamStats): string {
  const result = stats.result?.text ?? "";
  if (result.includes("{")) return result;
  for (let i = stats.texts.length - 1; i >= 0; i--) {
    const t = stats.texts[i] ?? "";
    if (t.includes("{")) return t;
  }
  return result;
}
