const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
test("the release executable reports the package version", () => {
  assert.equal(
    execFileSync(process.execPath, ["dist/tengubox.cjs", "--version"], { encoding: "utf8" }).trim(),
    require("../package.json").version,
  );
});
