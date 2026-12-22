// Puts the workbook's page and skill into a swamp repo; run it there, and again after
// the page was rebuilt. The page is copied because swamp's app menu shows only the
// title and name in app.yaml, and because each repo decides which files it may read.
//   deno run -A <this folder>/install.ts --title "Acme shop: tasks, flowchart, decisions"
//   (--files none for a page that reads no files)
//     [--name acme-shop] [--files "docs/**/*.md,README.md"] [--server ws://127.0.0.1:9090] [--behavior workbook]
import { parseArgs } from "jsr:@std/cli@1.0.24/parse-args";
import { basename } from "jsr:@std/path@1.1.3";

const from = import.meta.dirname!;
const names = ["title", "name", "files", "server", "behavior"];
const args = parseArgs(Deno.args, { string: names, unknown: (a) => fail(`unknown argument ${a}`) });
function fail(why: string): never {
  console.error(why);
  Deno.exit(1);
}
const exists = (p: string) => Deno.stat(p).then(() => true, () => false);

if (!await exists(".swamp.yaml")) fail("run this in the root of a swamp repo");
if (!await exists(`${from}/page/dist/index.html`)) fail("the page isn't built: see README.md");
const name = args.name ?? basename(Deno.cwd()).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) fail(`${name} can't be a name: use lowercase words joined by hyphens`);
const folder = `extensions/apps/${name}-workbook`;

// What an earlier install chose stays, unless it is given again.
const had = await Deno.readTextFile(`${folder}/app.yaml`).catch(() => "");
const old = (key: string) => {
  const m = had.match(new RegExp(`^\\s*(?:- )?${key}: (.+)$`, "m"));
  return m ? JSON.parse(m[1]) : undefined;
};
const title: string = args.title ?? old("title") ?? fail("--title is needed: it is all the app menu shows, so name the project and what is in it");
if (title.length > 100) fail(`the title has ${title.length} characters; swamp allows 100`);
const files: string[] = (args.files === "none" ? "" : args.files)?.split(",").map((f) => f.trim()).filter(Boolean) ?? old("files") ??
  ["docs/**/*.md", "CLAUDE.md", "AGENTS.md", "README.md"];
const behavior: string = args.behavior ?? old("behavior") ?? "workbook";
const skill = ".claude/skills/workbook/SKILL.md";
const server: string = args.server ?? (await Deno.readTextFile(skill).catch(() => "")).match(/--server (\S+?)[ "]/)?.[1] ?? "";

const lines = `# Written by ${"`"}install.ts${"`"} of @aaddrick/workbook: run that again instead of editing this.
name: ${JSON.stringify(`@aaddrick/${name}-workbook`)}
title: ${JSON.stringify(title)}
entry: dist/index.html
bridge: 1
platform: "1.14"
capabilities: [${files.length ? "data:read, files:read" : "data:read"}]
files: ${JSON.stringify(files)}
run: []
methods:
  - behavior: ${JSON.stringify(behavior)}
    type: "@aaddrick/workbook"
    methods: [add, edit, move, done, reopen, handover, box, view]
`;
await Deno.remove(`${folder}/dist`, { recursive: true }).catch(() => {});
await Deno.mkdir(`${folder}/dist/assets`, { recursive: true });
await Deno.writeTextFile(`${folder}/app.yaml`, lines);
const dist = `${from}/page/dist`;
await Deno.copyFile(`${dist}/index.html`, `${folder}/dist/index.html`);
for await (const f of Deno.readDir(`${dist}/assets`)) await Deno.copyFile(`${dist}/assets/${f.name}`, `${folder}/dist/assets/${f.name}`);

const web = server.replace(/^ws/, "http").replace(/\/$/, "") || "<serve's address>";
await Deno.mkdir(".claude/skills/workbook", { recursive: true });
await Deno.writeTextFile(skill, (await Deno.readTextFile(`${from}/skill/SKILL.md`))
  .replaceAll("{{server}}", server && `--server ${server} `).replaceAll("{{behavior}}", behavior)
  .replaceAll("{{page}}", `${web}/apps/@aaddrick/${name}-workbook`));
console.log(`Written: ${folder} and ${skill}\nThe owner enables the page once: swamp app approve @aaddrick/${name}-workbook${server && ` --server ${server}`}`);
