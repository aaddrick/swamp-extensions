// Type/version drift between manifest.yaml and the behavior modules.
//
// manifest.yaml lists behaviors by file path only (`steam-store/<file>.ts`,
// relative to extensions/behaviors/); it records no per-behavior type or
// version. So these tests pin what can be checked against it: the set of
// exported types matches the listed files (type = `<manifest name>/<file>`),
// every behavior file in this folder is listed, and every exported version is
// swamp's CalVer `YYYY.MM.DD.MICRO`.
//
// Each behavior writes `type` and `version` twice, inside its private
// `definition` and in the exported object. The export spreads `definition` and
// then sets both again, so the inner values are not reachable from outside the
// module; only the exported values are checked here.
import { assert, assertEquals, assertMatch } from "@std/assert";
import { parse } from "@std/yaml";

interface Manifest {
  name: string;
  behaviors: string[];
}

interface ExportedBehavior {
  type: string;
  version: string;
}

const MANIFEST = parse(await Deno.readTextFile(new URL("../../../manifest.yaml", import.meta.url))) as Manifest;
const BEHAVIORS_ROOT = new URL("../", import.meta.url);

async function load(entry: string): Promise<ExportedBehavior> {
  const mod = await import(new URL(entry, BEHAVIORS_ROOT).href);
  assert(mod.behavior, `${entry} exports no \`behavior\``);
  return mod.behavior as ExportedBehavior;
}

Deno.test("manifest: every behavior file in steam-store/ is listed, and nothing else", async () => {
  const onDisk: string[] = [];
  for await (const e of Deno.readDir(new URL("./", import.meta.url))) {
    if (e.isFile && e.name.endsWith(".ts") && !e.name.endsWith("_test.ts")) onDisk.push(`steam-store/${e.name}`);
  }
  assertEquals([...MANIFEST.behaviors].sort(), onDisk.sort());
  assertEquals(MANIFEST.behaviors.length, 8);
});

Deno.test("manifest: every listed behavior exports type <manifest name>/<file name>", async () => {
  const types: string[] = [];
  for (const entry of MANIFEST.behaviors) {
    const file = entry.slice(entry.lastIndexOf("/") + 1).replace(/\.ts$/, "");
    const b = await load(entry);
    assertEquals(b.type, `${MANIFEST.name}/${file}`, entry);
    types.push(b.type);
  }
  assertEquals(new Set(types).size, types.length, "types are unique");
});

Deno.test("manifest: every listed behavior's version is CalVer YYYY.MM.DD.MICRO", async () => {
  for (const entry of MANIFEST.behaviors) {
    const { version } = await load(entry);
    assertMatch(version, /^\d{4}\.\d{2}\.\d{2}\.\d+$/, entry);
    const [y, m, d] = version.split(".").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    assertEquals(
      [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()],
      [y, m, d],
      `${entry}: ${version} is not a real date`,
    );
  }
});
