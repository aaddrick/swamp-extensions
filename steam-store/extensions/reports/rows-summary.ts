/**
 * `@aaddrick/steam-store/rows-summary` — row count plus histograms over the
 * categorical fields of a `select` run's rows.
 *
 * Generic: a field counts as categorical when every row holds a scalar
 * (boolean, string, number or null) and it has at most `MAX_DISTINCT`
 * distinct values. Lists and free-text fields are skipped automatically.
 *
 * @module
 */

/** Fields with more distinct values than this are not histogrammed. */
export const MAX_DISTINCT = 12;

/** A histogram: value (stringified) → count, most frequent first. */
export type Histogram = Array<{ value: string; count: number }>;

/** Compute histograms for every categorical field of `rows`. */
export function summarize(rows: ReadonlyArray<Record<string, unknown>>): Record<string, Histogram> {
  if (rows.length === 0) return {};
  const out: Record<string, Histogram> = {};
  for (const field of Object.keys(rows[0])) {
    const counts = new Map<string, number>();
    let categorical = true;
    for (const row of rows) {
      const v = row[field];
      if (v !== null && v !== undefined && typeof v === "object") {
        categorical = false;
        break;
      }
      const key = v === null || v === undefined ? "(none)" : String(v);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (counts.size > MAX_DISTINCT) {
        categorical = false;
        break;
      }
    }
    if (!categorical) continue;
    out[field] = [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  }
  return out;
}

/** Render histograms as markdown tables. */
export function toMarkdown(title: string, count: number, hist: Record<string, Histogram>): string {
  const parts = [`# ${title}`, "", `**Rows:** ${count}`, ""];
  for (const [field, h] of Object.entries(hist)) {
    parts.push(`## ${field}`, "", "| value | count |", "|---|---:|");
    for (const { value, count: c } of h) parts.push(`| ${value.replaceAll("|", "\\|")} | ${c} |`);
    parts.push("");
  }
  return parts.join("\n");
}

interface DataHandleLike {
  name: string;
  specName?: string;
  version?: number;
}

interface ReportContextLike {
  modelType: string;
  modelId: string;
  definition: { name: string };
  executionStatus?: string;
  dataHandles?: DataHandleLike[];
  dataRepository: {
    getContent(type: string, modelId: string, dataName: string, version?: number): Promise<Uint8Array | null>;
  };
}

/** Report definition. */
export const report = {
  name: "@aaddrick/steam-store/rows-summary",
  description: "Row count and histograms over the categorical fields of a select run's rows",
  scope: "model" as const,
  labels: ["summary"],
  execute: async (context: ReportContextLike): Promise<{ markdown: string; json: Record<string, unknown> }> => {
    const handle = context.dataHandles?.find((h) => h.specName === "rows");
    if (!handle) {
      return {
        markdown: `# Rows summary\n\nNo rows resource was written by ${context.definition.name}.`,
        json: { count: null, histograms: {} },
      };
    }
    const raw = await context.dataRepository.getContent(
      context.modelType,
      context.modelId,
      handle.name,
      handle.version,
    );
    if (!raw) throw new Error(`rows resource ${handle.name} has no content`);
    const data = JSON.parse(new TextDecoder().decode(raw)) as { rows?: Array<Record<string, unknown>> };
    if (!Array.isArray(data.rows)) throw new Error(`rows resource ${handle.name} has no rows array`);
    const histograms = summarize(data.rows);
    return {
      markdown: toMarkdown(`Rows summary: ${context.definition.name}`, data.rows.length, histograms),
      json: { count: data.rows.length, histograms },
    };
  },
};
