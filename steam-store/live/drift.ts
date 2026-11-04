/**
 * Structural drift between a captured fixture and a live response.
 *
 * Compares shapes, not values: every JSON path (array elements collapse to
 * `[]`) with the set of JSON types seen there. Steam omits default values
 * (false, 0, "", []), so a field can vanish because its value changed, not
 * because the API changed; a missing path therefore fails only when the
 * caller lists it as `required`. A path whose live type is not among the
 * captured types fails when it is `required` or `typed`; anywhere else it is
 * a warning, as are paths that exist only in the live response.
 *
 * @module
 */

/** JSON type names used in shapes. */
export type JsonType = "string" | "number" | "boolean" | "null" | "object" | "array";

/** Path → JSON types seen at that path. */
export type Shape = Map<string, Set<JsonType>>;

function typeOf(v: unknown): JsonType {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  const t = typeof v;
  if (t === "string" || t === "number" || t === "boolean" || t === "object") return t;
  throw new Error(`not a JSON value: ${t}`);
}

/** Collect the shape of a JSON value. Paths are dotted; array elements append `[]`. */
export function shapeOf(value: unknown, path = "", out: Shape = new Map()): Shape {
  const t = typeOf(value);
  const key = path === "" ? "$" : path;
  if (!out.has(key)) out.set(key, new Set());
  out.get(key)!.add(t);
  if (t === "array") {
    for (const el of value as unknown[]) shapeOf(el, `${path}[]`, out);
  } else if (t === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      shapeOf(v, path === "" ? k : `${path}.${k}`, out);
    }
  }
  return out;
}

/** Which paths the production code depends on. */
export interface DriftRules {
  /** Must exist in the live response with a captured type. */
  required?: readonly string[];
  /** If present live, must have a captured type. Absence is only a warning (Steam omits defaults). */
  typed?: readonly string[];
}

/** The result of a comparison. `failures` must be empty for the live response to be acceptable. */
export interface DriftReport {
  failures: string[];
  warnings: string[];
}

const fmt = (s: Set<JsonType> | undefined) => (s ? [...s].sort().join("|") : "absent");

/** Compare a captured value's shape with a live value's shape. */
export function compareShapes(captured: unknown, live: unknown, rules: DriftRules = {}): DriftReport {
  const want = shapeOf(captured);
  const got = shapeOf(live);
  const required = new Set(rules.required ?? []);
  const typed = new Set([...(rules.typed ?? []), ...required]);
  const failures: string[] = [];
  const warnings: string[] = [];

  for (const path of required) {
    // A required path the capture does not have is a mistake in the rules, not drift.
    if (!want.has(path)) throw new Error(`drift rule error: required field ${path} is not in the captured fixture`);
    if (!got.has(path)) failures.push(`missing required field ${path} (captured: ${fmt(want.get(path))})`);
  }
  for (const [path, types] of want) {
    const liveTypes = got.get(path);
    if (!liveTypes) {
      if (!required.has(path)) warnings.push(`captured field ${path} absent live`);
      continue;
    }
    const newTypes = [...liveTypes].filter((t) => !types.has(t));
    if (newTypes.length === 0) continue;
    const msg = `type of ${path} changed: captured ${fmt(types)}, live ${fmt(liveTypes)}`;
    (typed.has(path) ? failures : warnings).push(msg);
  }
  for (const path of got.keys()) {
    if (!want.has(path) && !required.has(path)) warnings.push(`new field ${path} (${fmt(got.get(path))})`);
  }
  return { failures, warnings };
}

/** Render a report as readable lines, failures first. */
export function formatDrift(label: string, report: DriftReport): string {
  const lines = [`drift ${label}: ${report.failures.length} failure(s), ${report.warnings.length} warning(s)`];
  for (const f of report.failures) lines.push(`  FAIL ${f}`);
  for (const w of report.warnings) lines.push(`  warn ${w}`);
  return lines.join("\n");
}
