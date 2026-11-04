// Method arguments as swamp validates them: merged with the definition's global
// arguments (defaults included). Observed with swamp 20261025.010734.0 on
// 2026-11-03: the live-smoke workflow's first run failed 7 of 8 steps with
// "Method arguments validation failed: Unrecognized keys: \"language\",
// \"countryCode\"" (media also listed the defaulted, never-set \"cdnBase\"),
// and `swamp behavior run @aaddrick/steam-store/categories sync` reproduced it.
// A scratch behavior confirmed the merge and that swamp routes `--input` keys
// by the method schema's shape. See acceptGlobalArgs in lib/args.ts.
import { assert, assertEquals, assertThrows } from "@std/assert";
import { z } from "npm:zod@4";
import { acceptGlobalArgs, isStrictObject, tolerateGlobalKeys } from "../../lib/args.ts";
import { behavior as catalog } from "./catalog.ts";
import { behavior as categories } from "./categories.ts";
import { behavior as details } from "./details.ts";
import { behavior as items } from "./items.ts";
import { behavior as media } from "./media.ts";
import { behavior as players } from "./players.ts";
import { behavior as select } from "./select.ts";
import { behavior as taglist } from "./taglist.ts";

interface AnyBehavior {
  type: string;
  globalArguments: z.ZodObject;
  methods: Record<string, { arguments: z.ZodObject }>;
}

// [behavior, globals as a definition would hold them, method, minimal valid method args]
const CASES: Array<[AnyBehavior, Record<string, unknown>, string, Record<string, unknown>]> = [
  [catalog, {}, "query", {}],
  [catalog, {}, "scan", {}],
  [taglist, {}, "sync", {}],
  [items, {}, "get", { ids: [{ appid: 1 }] }],
  [media, {}, "download", { ids: [{ appid: 1 }] }],
  [categories, {}, "sync", {}],
  [players, { baseUrl: "https://api.example.test" }, "get", { appid: 1 }],
  [details, {}, "get", { appid: 1 }],
  [select, { catalog: "c", taglist: "t" }, "select", {}],
] as unknown as Array<[AnyBehavior, Record<string, unknown>, string, Record<string, unknown>]>;

for (const [b, rawGlobals, method, args] of CASES) {
  Deno.test(`swamp args: ${b.type}.${method} accepts its globals merged in, still rejects a typo`, () => {
    const globals = b.globalArguments.parse(rawGlobals) as Record<string, unknown>;
    assert(Object.keys(globals).length > 0, "case must carry at least one global key");
    const schema = b.methods[method].arguments;
    // What swamp validates: method args plus every (defaulted) global argument.
    schema.parse({ ...globals, ...args });
    assertThrows(() => schema.parse({ ...globals, ...args, typo: 1 }), z.ZodError, "typo");
    assertThrows(() => schema.parse({ ...args, typo: 1 }), z.ZodError, "typo");
    // Routing: swamp sends `--input` keys in the method shape to the method, so
    // global keys must not appear in it.
    for (const k of Object.keys(b.globalArguments.shape)) {
      assertEquals(k in schema.shape, false, `global key ${k} is in the ${method} shape`);
    }
  });
}

Deno.test("tolerateGlobalKeys: only strict schemas are rewritten", () => {
  const loose = z.object({ a: z.number() });
  assertEquals(tolerateGlobalKeys(loose, ["g"]), loose);
  assertEquals(isStrictObject(loose), false);
  assertEquals(isStrictObject(z.strictObject({ a: z.number() })), true);
  const t = tolerateGlobalKeys(z.strictObject({ a: z.number() }), ["g"]);
  assertEquals(t.parse({ a: 1, g: "x" }), { a: 1, g: "x" });
  assertThrows(() => t.parse({ a: 1, h: "x" }), z.ZodError);
  assertThrows(() => t.parse({ a: "1" }), z.ZodError);
});

Deno.test("acceptGlobalArgs rewrites every method and returns the same object", () => {
  const b = {
    globalArguments: z.object({ g: z.string().default("x") }),
    methods: { m: { arguments: z.strictObject({ a: z.number().optional() }) } },
  };
  const out = acceptGlobalArgs(b);
  assert(out === b);
  b.methods.m.arguments.parse({ g: "x" });
  assertThrows(() => b.methods.m.arguments.parse({ q: 1 }), z.ZodError);
});
