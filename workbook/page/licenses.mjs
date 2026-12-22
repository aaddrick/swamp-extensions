// Collects the licences of the packages the built page contains into THIRD-PARTY-LICENSES.txt.
// Run in this folder after `bun install`: bun licenses.mjs
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
const seen = new Map();
const visit = (name) => {
  const dir = `node_modules/${name}`;
  if (seen.has(name) || name.startsWith("@types/") || !existsSync(dir)) return;
  const pkg = JSON.parse(readFileSync(`${dir}/package.json`, "utf8"));
  const file = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  seen.set(name, `${name} ${pkg.version} (${pkg.license})\n\n${file ? readFileSync(`${dir}/${file}`, "utf8").trim() : `No licence file; author: ${JSON.stringify(pkg.author ?? "")}`}`);
  Object.keys(pkg.dependencies ?? {}).forEach(visit);
};
Object.keys(JSON.parse(readFileSync("package.json", "utf8")).dependencies).forEach(visit);
writeFileSync("THIRD-PARTY-LICENSES.txt", ["The built page (dist/) contains code from these packages.", ...[...seen.keys()].sort().map((n) => seen.get(n))].join(`\n\n${"-".repeat(72)}\n\n`) + "\n");
console.log(seen.size, "packages;", [...seen.values()].filter((t) => t.includes("No licence file")).map((t) => t.split("\n")[0]).join(", ") || "all with a licence file");
