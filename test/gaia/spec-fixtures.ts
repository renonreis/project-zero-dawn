import { EDGE_KEYS } from "../../src/gaia/spec-check.ts";

const ID = "t1";

export const edgeLines = (over: Record<string, string> = {}) =>
  EDGE_KEYS.map((k) => `- **${k}**: ${over[k] ?? "not applicable: nothing here"}`);

export function goodSpec(
  parts: {
    problem?: string[];
    criteria?: string[];
    rules?: string[];
    edge?: string[];
    extra?: string[];
  } = {},
): string {
  return [
    "## Problem",
    ...(parts.problem ?? ["Two sentences."]),
    "",
    "## Out of scope",
    "- nothing",
    "",
    "## Acceptance criteria",
    ...(parts.criteria ?? [`- **AC-${ID}-1**: it works`, "  - Evidence: a test passes"]),
    "",
    "## Must never happen",
    ...(parts.rules ?? [`- **MN-${ID}-1**: data is lost`]),
    "",
    "## Edge cases",
    ...(parts.edge ?? edgeLines()),
    ...(parts.extra ?? []),
    "",
  ].join("\n");
}
