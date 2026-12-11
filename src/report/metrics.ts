// F3.1: metrics from the run logs and from GitHub. `computeMetrics` is pure; the
// reader that fetches the facts is in read.ts. Records of evals are never counted.

import {
  type FinalRecord,
  type IncidentRead,
  isAgentPr,
  laneOf,
  type PrFact,
  parsePrUrl,
  REPORT_LANES,
  type ReportLane,
  toFinal,
} from "./facts.ts";
import { type Suspect, type SuspectRead, suspectsByLane } from "./suspects.ts";

const DAY_MS = 86_400_000;

export type MetricsRow = {
  repo: string;
  lane: ReportLane;
  agentPrsMerged: number;
  runs: number; // final records in the window
  firstPassRate: number | null; // final records with a PR and no retries / final records with a PR
  meanRetries: number | null;
  reverts: number | null; // null: the incidents could not be read
  escapes: number | null;
  outputTokensPerMergedPr: number | null; // all output tokens of the lane / merged agent PRs
  estimatedQuota: { outputTokens: number; usageLimitStops: number };
  // F4.5.3: mean behaviour choices per merged agent PR, over the PRs whose run has a count.
  behaviourChoicesPerPr: number | null;
  choicesPrs: number; // how many merged agent PRs that mean covers
  parkedRuns: number; // final records that ended in `needs_answers`
};

export type Metrics = {
  generatedAt: string;
  days: number;
  since: string;
  rows: MetricsRow[];
  unknownLanePrs: { repo: string; number: number }[];
  escapesLabelled: number | null;
  incidentsError: string | undefined;
  // Open suspect escapes (null: not read). They block promotion and never demote.
  suspects: {
    open: Suspect[];
    openByLane: Record<ReportLane, number>;
    dismissed: number;
    confirmed: number;
    notes: string[];
  } | null;
  suspectsError: string | undefined;
};

const ratio = (num: number, den: number): number | null => (den === 0 ? null : num / den);

export function computeMetrics(
  records: unknown[],
  prs: PrFact[],
  incidents: IncidentRead,
  now: Date,
  days: number,
  options: { repo?: string; suspects?: SuspectRead } = {},
): Metrics {
  const since = new Date(now.getTime() - days * DAY_MS);
  const inWindow = (iso: string | undefined) => {
    const t = Date.parse(iso ?? "");
    return !Number.isNaN(t) && t >= since.getTime() && t <= now.getTime();
  };
  const suspects = options.suspects;
  const defaultRepo = (options.repo ?? "unknown").toLowerCase();

  const byKey = new Map(prs.map((p) => [`${p.repo}#${p.number}`, p]));
  const agent = prs.filter((p) => isAgentPr(p) && inWindow(p.mergedAt));

  type Bucket = {
    prs: number;
    finals: FinalRecord[];
    reverts: number;
    escapes: number;
    behaviour: number; // behaviour choices of the PRs counted in `choicesPrs`
    choicesPrs: number;
  };
  const buckets = new Map<string, Bucket>();
  const bucket = (repo: string, lane: ReportLane): Bucket => {
    const key = `${repo}\0${lane}`;
    let b = buckets.get(key);
    if (!b) {
      b = { prs: 0, finals: [], reverts: 0, escapes: 0, behaviour: 0, choicesPrs: 0 };
      buckets.set(key, b);
    }
    return b;
  };

  for (const pr of agent) bucket(pr.repo, laneOf(pr)).prs++;
  const agentKeys = new Set(agent.map((p) => `${p.repo}#${p.number}`));
  const choiceOf = new Map<string, { key: string; behaviour: number }>();

  for (const raw of records) {
    const record = toFinal(raw);
    if (!record || !inWindow(record.startedAt)) continue;
    const ref = parsePrUrl(record.pr);
    const matched = ref ? byKey.get(`${ref.repo}#${ref.number}`) : undefined;
    const lane: ReportLane = matched
      ? laneOf(matched)
      : record.lane === "green" || record.lane === "yellow" || record.lane === "red"
        ? record.lane
        : "unknown";
    bucket(ref?.repo ?? defaultRepo, lane).finals.push(record);
    // Only GAIA runs have a final record, so a PR opened by hand has no count. The latest run
    // of a PR is the one that counts, and only for a PR that merged as an agent PR in the window.
    if (record.choices && matched && agentKeys.has(`${matched.repo}#${matched.number}`)) {
      choiceOf.set(`${matched.repo}#${matched.number}`, {
        key: `${ref?.repo ?? defaultRepo}\0${lane}`,
        behaviour: record.choices.behaviour,
      });
    }
  }

  for (const c of choiceOf.values()) {
    const b = buckets.get(c.key);
    if (b) {
      b.behaviour += c.behaviour;
      b.choicesPrs++;
    }
  }

  if (incidents.ok) {
    for (const i of incidents.incidents) {
      const b = bucket(defaultRepo, i.lane);
      if (i.kind === "revert") b.reverts++;
      else b.escapes++;
    }
  }

  const rows: MetricsRow[] = [];
  for (const [key, b] of buckets) {
    const [repo = "", lane = "unknown"] = key.split("\0");
    const withPr = b.finals.filter((r) => r.pr !== undefined);
    const retried = b.finals.filter((r) => r.retries !== undefined);
    const outputTokens = b.finals.reduce((sum, r) => sum + r.outputTokens, 0);
    rows.push({
      repo,
      lane: lane as ReportLane,
      agentPrsMerged: b.prs,
      runs: b.finals.length,
      firstPassRate: ratio(withPr.filter((r) => r.retries === 0).length, withPr.length),
      meanRetries: ratio(
        retried.reduce((sum, r) => sum + (r.retries ?? 0), 0),
        retried.length,
      ),
      reverts: incidents.ok ? b.reverts : null,
      escapes: incidents.ok ? b.escapes : null,
      outputTokensPerMergedPr: ratio(outputTokens, b.prs),
      behaviourChoicesPerPr: ratio(b.behaviour, b.choicesPrs),
      choicesPrs: b.choicesPrs,
      parkedRuns: b.finals.filter((r) => r.outcome === "needs_answers").length,
      estimatedQuota: {
        outputTokens,
        usageLimitStops: b.finals.filter((r) => r.outcome === "usage_limit").length,
      },
    });
  }
  rows.sort(
    (a, b) =>
      a.repo.localeCompare(b.repo) || REPORT_LANES.indexOf(a.lane) - REPORT_LANES.indexOf(b.lane),
  );

  return {
    generatedAt: now.toISOString(),
    days,
    since: since.toISOString(),
    rows,
    unknownLanePrs: agent
      .filter((p) => laneOf(p) === "unknown")
      .map((p) => ({ repo: p.repo, number: p.number })),
    escapesLabelled: incidents.ok
      ? incidents.incidents.filter((i) => i.kind === "escape").length
      : null,
    incidentsError: incidents.ok ? undefined : incidents.reasons.join("; "),
    suspects: suspects?.ok
      ? {
          open: suspects.suspects,
          openByLane: suspectsByLane(suspects.suspects),
          dismissed: suspects.dismissed,
          confirmed: suspects.confirmed,
          notes: suspects.notes,
        }
      : null,
    suspectsError: suspects && !suspects.ok ? suspects.reasons.join("; ") : undefined,
  };
}

const cell = (v: number | null, digits = 2) =>
  v === null ? "n/a" : String(Number(v.toFixed(digits)));
const percent = (v: number | null) => (v === null ? "n/a" : `${Math.round(v * 100)}%`);

export function renderMarkdown(m: Metrics): string {
  const lines = [
    `# Metrics, last ${m.days} days`,
    "",
    `Generated ${m.generatedAt}. Window starts ${m.since}.`,
    "",
  ];
  if (m.rows.length === 0) lines.push("No runs or agent PRs in this window.", "");
  else {
    lines.push(
      "| Repo | Lane | Agent PRs merged | Runs | First-pass | Mean retries | Reverts | Escapes | Output tokens per merged PR | Output tokens | Usage-limit stops |",
      "|------|------|------------------|------|------------|--------------|---------|---------|-----------------------------|---------------|-------------------|",
    );
    for (const r of m.rows) {
      lines.push(
        `| ${r.repo} | ${r.lane} | ${r.agentPrsMerged} | ${r.runs} | ${percent(r.firstPassRate)} | ${cell(r.meanRetries)} | ${cell(r.reverts, 0)} | ${cell(r.escapes, 0)} | ${cell(r.outputTokensPerMergedPr, 0)} | ${r.estimatedQuota.outputTokens} | ${r.estimatedQuota.usageLimitStops} |`,
      );
    }
    lines.push("");
  }
  if (m.rows.length > 0) {
    lines.push(
      "| Repo | Lane | Behaviour choices per merged PR | PRs covered | Parked runs |",
      "|------|------|---------------------------------|-------------|-------------|",
    );
    for (const r of m.rows) {
      lines.push(
        `| ${r.repo} | ${r.lane} | ${cell(r.behaviourChoicesPerPr)} | ${r.choicesPrs} | ${r.parkedRuns} |`,
      );
    }
    lines.push(
      "",
      'Behaviour choices are those a GAIA run made that the task did not ask for. Only GAIA runs have a final record, so a PR opened by hand is not counted, and a merged PR whose run has no count is left out of "PRs covered". A parked run ended in `needs_answers`.',
      "",
    );
  }
  lines.push(
    "The quota figure is an estimate: the Pro plan exposes no quota number, so it is the total output tokens plus the count of usage-limit stops.",
    "",
  );
  if (m.unknownLanePrs.length > 0) {
    lines.push(
      `Agent PRs with no SOBECK verdict lane (listed as unknown): ${m.unknownLanePrs.map((p) => `${p.repo}#${p.number}`).join(", ")}.`,
      "",
    );
  }
  if (m.incidentsError !== undefined) {
    lines.push(`Reverts and escapes could not be read: ${m.incidentsError}`, "");
  } else {
    lines.push("Reverts and escapes are those since the last change to `policy/levels.json`.", "");
    if (m.escapesLabelled === 0) {
      lines.push(
        `no escapes labelled in ${m.days} days. This is not proof that nothing escaped.`,
        "",
      );
    }
  }
  if (m.suspectsError !== undefined) {
    lines.push(`Suspect escapes could not be read: ${m.suspectsError}`, "");
  } else if (m.suspects !== null) {
    const { open, openByLane } = m.suspects;
    lines.push(
      `Open suspect escapes: ${open.length} (green ${openByLane.green}, yellow ${openByLane.yellow}, red ${openByLane.red}, unknown ${openByLane.unknown}). A suspect blocks promotion of its lane until a code owner labels the PR \`not-escape\` or \`escaped-bug\`. Dismissed: ${m.suspects.dismissed}, confirmed: ${m.suspects.confirmed}.`,
      "",
    );
    for (const s of open) lines.push(`- #${s.pr} (${s.lane}, ${s.kind}): ${s.detail}`);
    for (const note of m.suspects.notes) lines.push(`- note: ${note}`);
    if (open.length > 0 || m.suspects.notes.length > 0) lines.push("");
  }
  return lines.join("\n");
}
