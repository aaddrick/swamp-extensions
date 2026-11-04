/**
 * Pure selection helpers over flattened rows: tag groups, selector
 * application, multi-key sort, column projection and CSV serialisation.
 *
 * Nothing here knows about any particular use case. Criteria arrive as data
 * (a CEL predicate, tag-ID groups, sort keys, a column list).
 *
 * @module
 */
import type { Row, TagNames } from "./rows.ts";
import { tagNamesFor } from "./rows.ts";

/** Named groups of tag IDs. Each group adds a boolean row field and a `<name>Tags` list of matching names. */
export type TagGroups = Readonly<Record<string, readonly number[]>>;

/** A sort key: field name and direction. */
export type SortKey = readonly [field: string, direction: "asc" | "desc"];

/** A CSV column: a row field name, or a field with a header override and a list separator. */
export type Column = string | { field: string; header?: string; join?: string };

/** What to do when a selector fails to evaluate for a row (e.g. `null < 2000`). */
export type OnError = "throw" | "exclude" | "include";

/** Add one boolean field per tag group plus `<group>Tags` (matching names, in the row's tag order). */
export function applyTagGroups(row: Row, groups: TagGroups, tagNames: TagNames): Row {
  const out: Row = { ...row };
  for (const [group, ids] of Object.entries(groups)) {
    const namesField = `${group}Tags`;
    if (group in row || namesField in row) {
      throw new Error(`Tag group "${group}" collides with existing row field "${group in row ? group : namesField}"`);
    }
    const wanted = new Set(ids);
    const matched = row.tagids.filter((id) => wanted.has(id));
    out[group] = matched.length > 0;
    out[namesField] = tagNamesFor(matched, tagNames);
  }
  return out;
}

/** Result of applying a selector. */
export interface Selection {
  /** Rows the selector kept, in input order. */
  kept: Row[];
  /** Rows whose evaluation failed, with the error message. */
  errors: Array<{ appid: unknown; id: unknown; message: string }>;
}

/**
 * Keep rows for which `predicate(row)` is exactly `true`. A non-boolean result
 * is an evaluation error, handled per `onError`.
 */
export function selectRows(
  rows: readonly Row[],
  predicate: ((row: Row) => unknown) | null,
  onError: OnError = "throw",
): Selection {
  if (!predicate) return { kept: [...rows], errors: [] };
  const kept: Row[] = [];
  const errors: Selection["errors"] = [];
  for (const row of rows) {
    let result: unknown;
    let message: string | null = null;
    try {
      result = predicate(row);
      if (typeof result !== "boolean") message = `selector returned ${typeof result}, expected bool`;
    } catch (err) {
      message = err instanceof Error ? err.message.split("\n")[0] : String(err);
    }
    if (message === null) {
      if (result === true) kept.push(row);
      continue;
    }
    if (onError === "throw") {
      throw new Error(`Selector failed for appid ${row.appid ?? "?"} (id ${row.id ?? "?"}): ${message}`);
    }
    errors.push({ appid: row.appid, id: row.id, message });
    if (onError === "include") kept.push(row);
  }
  return { kept, errors };
}

function compareValues(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const sa = Array.isArray(a) ? a.join(", ") : String(a);
  const sb = Array.isArray(b) ? b.join(", ") : String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/**
 * Stable multi-key sort. `null`/`undefined` sort last whatever the direction.
 * Unknown fields throw so a typo cannot silently leave rows unsorted.
 */
export function sortRows(rows: readonly Row[], keys: readonly SortKey[]): Row[] {
  if (rows.length > 0) {
    for (const [field] of keys) {
      if (!(field in rows[0])) throw new Error(`sortBy field "${field}" is not a row field`);
    }
  }
  return rows
    .map((row, index) => ({ row, index }))
    .sort((x, y) => {
      for (const [field, dir] of keys) {
        const a = x.row[field];
        const b = y.row[field];
        const aNull = a === null || a === undefined;
        const bNull = b === null || b === undefined;
        if (aNull || bNull) {
          if (aNull && bNull) continue;
          return aNull ? 1 : -1;
        }
        const c = compareValues(a, b);
        if (c !== 0) return dir === "desc" ? -c : c;
      }
      return x.index - y.index;
    })
    .map((e) => e.row);
}

/** Formatting options for CSV cells. */
export interface CellFormat {
  /** Strings written for `true` / `false`. Default `["true", "false"]`. */
  booleans?: readonly [string, string];
  /** Default list separator. Default `", "`. */
  join?: string;
}

/**
 * Neutralise a string cell a spreadsheet would run as a formula (CSV / formula
 * injection, OWASP): one that starts with `=`, `+`, `-`, `@`, tab or CR gets a
 * leading `'`. Game, developer and tag names are third-party text.
 */
export function neutraliseFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/**
 * Render one value as a CSV cell string. A string, or a list joined into one,
 * is passed through {@link neutraliseFormula}; a number is not, so a negative
 * number such as `-5` stays `-5`. Only the start of the cell matters, so list
 * elements after the first are left as they are.
 */
export function formatCell(value: unknown, join: string, booleans: readonly [string, string]): string {
  const text = renderCell(value, join, booleans);
  return typeof value === "string" || Array.isArray(value) ? neutraliseFormula(text) : text;
}

function renderCell(value: unknown, join: string, booleans: readonly [string, string]): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? booleans[0] : booleans[1];
  if (Array.isArray(value)) return value.map((v) => renderCell(v, join, booleans)).join(join);
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Project rows to a header and string records. Default columns: every field of the first row. */
export function project(
  rows: readonly Row[],
  columns: readonly Column[] | undefined,
  format: CellFormat = {},
): { header: string[]; records: string[][] } {
  const booleans = format.booleans ?? ["true", "false"];
  const defaultJoin = format.join ?? ", ";
  const specs = (columns ?? (rows[0] ? Object.keys(rows[0]) : []))
    .map((c) =>
      typeof c === "string" ? { field: c, header: c, join: defaultJoin } : {
        field: c.field,
        header: c.header ?? c.field,
        join: c.join ?? defaultJoin,
      }
    );
  if (rows.length > 0) {
    for (const s of specs) {
      if (!(s.field in rows[0])) throw new Error(`Column field "${s.field}" is not a row field`);
    }
  }
  return {
    header: specs.map((s) => s.header),
    records: rows.map((row) => specs.map((s) => formatCell(row[s.field], s.join, booleans))),
  };
}

/** Quote a CSV field when it contains a delimiter, quote or line break (RFC 4180). */
export function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Serialise a header and records as CSV with CRLF line endings. */
export function toCsv(header: readonly string[], records: readonly (readonly string[])[]): string {
  const lines = [header, ...records].map((r) => r.map(csvField).join(","));
  return lines.join("\r\n") + "\r\n";
}
