const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { inspect, record, applicable, plan } = require("../packages/desktop/index.cjs");
const { settings } = require("../packages/core/doctor.cjs");
function archive(version) {
  const pkg = JSON.stringify({ version });
  const header = JSON.stringify({ files: { "package.json": { offset: "0", size: pkg.length } } });
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(8 + header.length, 4);
  prefix.writeUInt32LE(header.length, 12);
  return Buffer.concat([
    prefix,
    Buffer.from(`${header + pkg}DISABLE_TELEMETRY DISABLE_GROWTHBOOK`),
  ]);
}
test("hash change re-evaluates patch matchers, never writes the archive", async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "tengu-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = { exe: process.execPath, archive: join(dir, "app.asar") };
  for (const version of ["6.1.0", "6.2.0", "7.0.0", "18.57950.2", "19.9903.0", "19.9903.1"]) {
    const bytes = archive(version);
    fs.writeFileSync(target.archive, bytes);
    const info = await inspect(target);
    assert.equal(info.version, version);
    const state = record(info, dir);
    if (version === "6.2.0") assert.equal(state.previousVersion, "6.1.0");
    if (version === "19.9903.0") assert.equal(state.previousVersion, "18.57950.2");
    if (version === "19.9903.1") assert.equal(state.previousVersion, "19.9903.0");
    if (version === "7.0.0") assert.equal(state.patches[0].reason, "version mismatch");
    else assert.equal(info.env.DISABLE_TELEMETRY, "1");
    assert.deepEqual(fs.readFileSync(target.archive), bytes);
  }
  assert.equal(plan(Buffer.alloc(0), "6.1.0").patches[0].reason, "matcher missing");
  assert.equal(applicable("2.10.0", ">=2.9.0 <3.0.0"), true);
  assert.equal(JSON.stringify(settings(join(dir, "state.json"), {})).includes("Hash"), false);
});
