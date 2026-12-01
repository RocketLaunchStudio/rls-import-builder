// Reads how a library builds its Storybook, from its own files only (nothing of it runs here), and prints the answers
// as GitHub step outputs: pm, node, script, out. Refuses anything it cannot name safely.
import fs from "node:fs";
import path from "node:path";

const src = process.argv[2];
const read = f => { try { return fs.readFileSync(path.join(src, f), "utf8"); } catch { return null; } };
const fail = msg => { console.error(`::error::${msg}`); process.exit(1); };

const pkg = JSON.parse(read("package.json") || fail("no package.json at the repo root"));

// The package manager: its own packageManager field, else the lock file it keeps.
let pm = String(pkg.packageManager || "").split("@")[0];
if (!pm) pm = read("pnpm-lock.yaml") ? "pnpm" : read("yarn.lock") ? "yarn" : "npm";
if (!["pnpm", "yarn", "npm"].includes(pm)) fail(`unknown package manager ${pm}`);

// Node: .nvmrc, .node-version, then engines.node; a major version only.
const want = (read(".nvmrc") || read(".node-version") || String((pkg.engines || {}).node || "") || "22").trim();
const node = (want.match(/\d{2}/) || ["22"])[0];

// The Storybook build script, by its usual names.
const names = ["build-storybook", "build:storybook", "storybook:build", "storybook-build"];
const script = names.find(n => pkg.scripts && typeof pkg.scripts[n] === "string");
if (!script) fail(`no Storybook build script (${names.join(", ")}) in the root package.json`);
const cmd = pkg.scripts[script];

// Where it writes: -o or --output-dir in the script, else Storybook's default.
const m = cmd.match(/(?:^|\s)(?:-o|--output-dir)[\s=]+["']?([A-Za-z0-9._/-]+)/);
const out = m ? m[1].replace(/^\.\//, "").replace(/\/$/, "") : "storybook-static";
if (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(out) || out.split("/").includes("..")) fail(`unsafe output folder ${out}`);

for (const [k, v] of Object.entries({pm, node, script, out})) console.log(`${k}=${v}`);
console.error(`detect: ${pm}, Node ${node}, \`${pm} run ${script}\` (${cmd}), output ${out}`);
