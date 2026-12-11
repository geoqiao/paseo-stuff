import { execFileSync } from "node:child_process";

const [tarball, name, version] = process.argv.slice(2);
const files = new Set(execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" }).trimEnd().split("\n"));
const required = [
  "package.json", "paseo-plugin.json", "index.server.ts",
  "README.md", "OVERVIEW.md", "OVERVIEW.zh-CN.md", "npm-shrinkwrap.json",
];
if (name === "paseo-math-renderer") required.push("index.client.tsx");

for (const file of required) {
  if (!files.has(`package/${file}`)) throw new Error(`Missing required file in npm tarball: ${file}`);
}
for (const file of files) {
  if (/(^|\/)(\.env(?:\.[^/]*)?|\.npmrc|\.git|\.DS_Store|\.pack-state|node_modules)(\/|$)/i.test(file)) {
    throw new Error(`Unexpected file in npm tarball: ${file}`);
  }
}

const readJSON = file => JSON.parse(execFileSync("tar", ["-xOzf", tarball, `package/${file}`], { encoding: "utf8" }));
const manifest = readJSON("package.json");
if (manifest.name !== name || manifest.version !== version) {
  throw new Error(`Expected ${name}@${version} in npm tarball, found ${manifest.name}@${manifest.version}`);
}

const lock = readJSON("npm-shrinkwrap.json");
if (lock.name !== name || lock.version !== version || !lock.packages?.[""] ||
    lock.packages[""].devDependencies || Object.values(lock.packages).some(entry => entry.dev)) {
  throw new Error("Expected a production npm-shrinkwrap.json for the packed package");
}
