// Run from the repository root with node --test .github/ci/publish-npm.test.mjs.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const versionStatus = fileURLToPath(new URL("./npm-version-status.mjs", import.meta.url));
const verifyTarball = fileURLToPath(new URL("./verify-npm-tarball.mjs", import.meta.url));
const plugins = fileURLToPath(new URL("../../plugins/", import.meta.url));

function temporaryDirectory(t) {
  const dir = mkdtempSync(join(tmpdir(), "paseo-release-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("npm view skips existing releases, permits only explicit 404s and blocks other failures", t => {
  const dir = temporaryDirectory(t);
  writeFileSync(join(dir, "npm"), `#!/bin/sh
printf '%s\\n' "$NPM_VIEW_JSON"
printf '%s\\n' "$NPM_VIEW_STDERR" >&2
exit "$NPM_VIEW_STATUS"
`, { mode: 0o755 });

  const probe = (status, response, stderr = "") => spawnSync(process.execPath,
    [versionStatus, "paseo-deepseek-harness", "1.2.3"], {
      encoding: "utf8",
      env: { ...process.env, PATH: dir + delimiter + process.env.PATH,
        NPM_VIEW_STATUS: String(status), NPM_VIEW_JSON: JSON.stringify(response) ?? "", NPM_VIEW_STDERR: stderr },
    });

  for (const [status, response, expected] of [
    [0, "1.2.3", "published"],
    [1, { error: { code: "E404" } }, "missing"],
    [1, { error: { code: 404 } }, "missing"],
  ]) {
    const result = probe(status, response);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  }
  for (const code of ["ENOTFOUND", "ETIMEDOUT", "E429", "E401", "E403"]) {
    const result = probe(1, { error: { code } }, "request failed (debug note: 404)");
    assert.equal(result.status, 1, code);
    assert.equal(result.stdout, "", code);
    assert.match(result.stderr, new RegExp(`Could not verify.*\\(${code}\\)`));
  }
  for (const response of ["1.2.4", undefined]) {
    const result = probe(0, response);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Could not verify/);
  }
});

for (const plugin of ["deepseek-harness", "math-renderer"]) {
  test(`verifies real npm pack output for ${plugin} and rejects altered packages`, t => {
    const dir = temporaryDirectory(t);
    const source = join(dir, plugin);
    cpSync(join(plugins, plugin), source, {
      recursive: true,
      filter: path => !/(^|\/)(node_modules|\.pack-state)(\/|$)/.test(path),
    });
    const { name, version } = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
    if (plugin === "math-renderer") {
      execFileSync("npm", ["ci", "--ignore-scripts", "--legacy-peer-deps", "--no-audit", "--no-fund"],
        { cwd: source, stdio: "pipe" });
    }
    execFileSync("npm", ["pack", "--pack-destination", dir], { cwd: source, stdio: "pipe" });
    const good = join(dir, `${name}-${version}.tgz`);
    const verify = file => spawnSync(process.execPath, [verifyTarball, file, name, version], { encoding: "utf8" });
    const result = verify(good);
    assert.equal(result.status, 0, result.stderr);

    execFileSync("tar", ["-xzf", good, "-C", dir]);
    const bad = join(dir, "bad.tgz");
    const rejectPack = pattern => {
      execFileSync("tar", ["-czf", bad, "-C", dir, "package"]);
      const result = verify(bad);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, pattern);
    };
    const entry = plugin === "math-renderer" ? "index.client.tsx" : "index.server.ts";
    renameSync(join(dir, "package", entry), join(dir, entry));
    rejectPack(/Missing required file.*index\.(client|server)/);
    renameSync(join(dir, entry), join(dir, "package", entry));

    const envFile = join(dir, "package", ".env");
    writeFileSync(envFile, "DUMMY=fixture\n");
    rejectPack(/Unexpected file.*package\/\.env/);
    rmSync(envFile);

    const manifest = join(dir, "package", "package.json");
    const original = readFileSync(manifest, "utf8");
    const pkg = JSON.parse(original);
    writeFileSync(manifest, JSON.stringify({ ...pkg, name: "wrong-package" }));
    rejectPack(/found wrong-package@/);
    writeFileSync(manifest, JSON.stringify({ ...pkg, version: "0.0.0-wrong" }));
    rejectPack(/found .*@0\.0\.0-wrong/);
    writeFileSync(manifest, original);

    const shrinkwrap = join(dir, "package", "npm-shrinkwrap.json");
    const lock = JSON.parse(readFileSync(shrinkwrap, "utf8"));
    rmSync(shrinkwrap);
    rejectPack(/Missing required file.*npm-shrinkwrap\.json/);
    lock.packages["node_modules/dev-fixture"] = { dev: true };
    writeFileSync(shrinkwrap, JSON.stringify(lock));
    rejectPack(/Expected a production npm-shrinkwrap/);
  });
}
