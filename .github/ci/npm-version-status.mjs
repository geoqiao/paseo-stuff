import { spawnSync } from "node:child_process";

const [name, version] = process.argv.slice(2);
const spec = `${name}@${version}`;
const result = spawnSync("npm", [
  "view", spec, "version", "--json", "--prefer-online", "--fetch-retries=0",
  "--fetch-timeout=15000", "--registry=https://registry.npmjs.org",
], { encoding: "utf8", timeout: 20000 });
if (result.error) throw result.error;

let response;
try {
  response = JSON.parse(result.stdout);
} catch {
  // An empty or non-JSON response cannot prove the version is missing.
}

const code = response?.error?.code;
if (result.status === 0 && response === version) {
  console.log("published");
} else if (result.status > 0 && (code === "E404" || code === "404" || code === 404)) {
  console.log("missing");
} else {
  if (result.stderr) process.stderr.write(result.stderr);
  throw new Error(`Could not verify ${spec} on npm (${code ?? `exit ${result.status ?? result.signal}`}).`);
}
