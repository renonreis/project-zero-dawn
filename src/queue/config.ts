// ~/.zero-dawn/config.json (the engineer's file, outside the repo): the night loop's caps.

export type NightConfig = {
  maxHours: number;
  maxRuns: number;
  maxOutputTokens: number;
  maxConsecutiveFailures: number;
  // How long to keep waiting when the only blockers are open green PRs, which SOBECK
  // usually merges within minutes. 0 turns the wait off.
  maxIdleMinutes: number;
};

export const NIGHT_DEFAULTS: NightConfig = {
  maxHours: 5,
  maxRuns: 6,
  maxOutputTokens: 400_000,
  maxConsecutiveFailures: 2,
  maxIdleMinutes: 15,
};

export type ConfigResult = { ok: true; night: NightConfig } | { ok: false; errors: string[] };

// `text` is the file's text, or undefined when the file is missing (the defaults apply).
// A file that is not valid refuses to run: nothing falls back to a default silently.
export function parseConfig(text: string | undefined): ConfigResult {
  if (text === undefined) return { ok: true, night: { ...NIGHT_DEFAULTS } };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, errors: ["config.json is not valid JSON"] };
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, errors: ["config.json must be a JSON object"] };
  }
  const raw = (data as Record<string, unknown>).night;
  if (raw === undefined) return { ok: true, night: { ...NIGHT_DEFAULTS } };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["night: must be an object"] };
  }
  const errors: string[] = [];
  const night: NightConfig = { ...NIGHT_DEFAULTS };
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(NIGHT_DEFAULTS, key)) {
      errors.push(`night.${key}: unknown key`);
    } else if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0 ||
      (value === 0 && key !== "maxIdleMinutes")
    ) {
      errors.push(`night.${key}: a positive number`);
    } else if (key !== "maxHours" && !Number.isInteger(value)) {
      errors.push(`night.${key}: a positive whole number`);
    } else {
      night[key as keyof NightConfig] = value;
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, night };
}
