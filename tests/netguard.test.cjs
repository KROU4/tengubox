const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const { render, manage } = require("../packages/netguard/hosts.cjs");
const { probe } = require("../packages/netguard/verify.cjs");
const { sink } = require("../packages/netguard/sink.cjs");
const { domains, allowed, blocked } = require("../packages/netguard/policy.cjs");
const { clean } = require("../packages/core/clean.cjs");
function temp(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), "tengu-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("hosts preserve arbitrary bytes, BOM, newline style and refuse malformed blocks", (t) => {
  for (const original of ["", "\xef\xbb\xbf# data\r\n127.0.0.1 localhost", "# data\n", "a\xffb"]) {
    const path = join(temp(t), "hosts");
    fs.writeFileSync(path, original, "latin1");
    assert.ok(manage("add", path));
    assert.ok(!manage("add", path));
    assert.ok(manage("remove", path));
    assert.ok(!manage("remove", path));
    assert.equal(fs.readFileSync(path, "latin1"), original);
  }
  for (const bad of [
    "# tengubox end",
    "# tengubox begin\ncustom\n# tengubox end",
    "x\n# tengubox begin",
  ])
    assert.throws(() => render(bad, false));
});
test("a hosts reader between rollback write and truncate sees no residual domains", (t) => {
  const path = join(temp(t), "hosts");
  const original = "127.0.0.1 localhost\n#".padEnd(358, "x");
  fs.writeFileSync(path, original);
  manage("add", path);
  const truncate = fs.ftruncateSync;
  let intermediate;
  t.mock.method(fs, "ftruncateSync", (fd, length) => {
    intermediate = fs.readFileSync(path, "latin1");
    return truncate(fd, length);
  });
  manage("remove", path);
  assert.equal(intermediate.trimEnd(), original);
  for (const host of domains) assert.ok(!intermediate.includes(host));
  assert.equal(fs.readFileSync(path, "latin1"), original);
});
test("all policy routes use actual local HTTP, unrelated suffixes pass", () => {
  const rows = [...domains, ...allowed, "api.segment.io.example"];
  assert.deepEqual(
    probe(
      resolve("dist/tengubox.cjs"),
      rows.map((d) => [d, "/"]),
    ),
    rows.map((d) => (domains.includes(d) ? "blocked" : "allowed")),
  );
  assert.equal(blocked(new URL("https://api.anthropic.com/v1/logs")), false);
});
test("sink discards POST body on loopback", async (t) => {
  const server = sink("0");
  t.after(() => server.close());
  await require("node:events").once(server, "listening");
  const response = await fetch(`http://127.0.0.1:${server.address().port}/v1/logs`, {
    method: "POST",
    body: "example",
  });
  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
});
test("retention previews first, ignores links, other project files and fresh data", (t) => {
  const dir = temp(t);
  const external = temp(t);
  fs.mkdirSync(join(dir, "projects"));
  fs.symlinkSync(external, join(dir, "logs"), process.platform === "win32" ? "junction" : "dir");
  for (const path of [
    join(dir, "projects", "a.jsonl"),
    join(dir, "projects", "keep"),
    join(external, "other"),
  ]) {
    fs.writeFileSync(path, "");
    fs.utimesSync(path, 1, 1);
  }
  fs.writeFileSync(join(dir, "projects", "fresh.jsonl"), "");
  assert.throws(() => clean(["--apply"], dir, "0"));
  assert.deepEqual(clean([], dir, "1"), { projects: 1 });
  assert.deepEqual(clean(["--apply"], dir, "1"), { projects: 1 });
  assert.ok(fs.existsSync(join(external, "other")));
  assert.equal(fs.readdirSync(join(dir, "projects")).length, 2);
});
test("Windows lookup refusal needs an observed ENOENT and the complete managed block", async (t) => {
  const { dnsStatus } = require("../packages/netguard/verify.cjs");
  const path = join(temp(t), "hosts");
  const probe = async () => {
    throw Object.assign(Error("lookup"), { code: "ENOENT" });
  };
  fs.writeFileSync(path, "127.0.0.1 localhost");
  assert.equal(await dnsStatus(domains[0], probe, "win32", path), "unclear");
  manage("add", path);
  assert.equal(await dnsStatus(domains[0], probe, "win32", path), "blocked");
  assert.equal(await dnsStatus(domains[0], probe, "darwin", path), "unclear");
  assert.equal(await dnsStatus("other.invalid", probe, "win32", path), "unclear");
  assert.equal(
    await dnsStatus(domains[0], async () => [{ address: "192.0.2.1" }], "win32", path),
    "unclear",
  );
  fs.writeFileSync(path, "# tengubox begin\n");
  assert.equal(await dnsStatus(domains[0], probe, "win32", path), "unclear");
});
