const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectPolicy, launchPolicy, strict } = require("../packages/netguard/strict.cjs");

test("strict is required when explicitly requested and automatic when registered", () => {
  const calls = [];
  const enabled = (op, path) => {
    calls.push([op, path]);
    return { enabled: true };
  };
  const expected = { strict: true, args: ["--proxy-server=http://127.0.0.1:17843", "--lang=en"] };
  assert.deepEqual(launchPolicy(["--strict", "--lang=en"], "client", enabled), expected);
  assert.deepEqual(launchPolicy(["--lang=en"], "client", enabled), expected);
  assert.deepEqual(calls, [
    ["require", "client"],
    ["launch", "client"],
  ]);
  assert.throws(
    () => launchPolicy(["--strict"], "client", () => ({ enabled: false })),
    /not active/,
  );
});
test("policy lookup errors cannot silently start a normal Desktop", () => {
  for (const flags of [[], ["--strict"]]) {
    assert.throws(
      () =>
        launchPolicy(flags, "client", () => {
          throw Error("changed path");
        }),
      /changed path/,
    );
  }
  assert.throws(() => strict(["enable", "--force"]), /Use tengubox/);
});
test("conflicting proxy switches are rejected only for protected launches", () => {
  for (const arg of [
    "--proxy-server=x",
    "--no-proxy-server",
    "--PROXY-PAC-URL=x",
    "--proxy-bypass-list=*",
  ]) {
    assert.throws(() => launchPolicy([arg], "client", () => ({ enabled: true })), /conflicting/);
    assert.deepEqual(
      launchPolicy([arg], "client", () => ({ enabled: false })),
      { strict: false, args: [arg] },
    );
  }
});
test("ordinary launches and removal stay available off Windows", {
  skip: process.platform === "win32",
}, () => {
  assert.deepEqual(launchPolicy([], "client"), { strict: false, args: [] });
  assert.equal(inspectPolicy("uninstall").enabled, false);
  assert.throws(() => strict(["enable"]), /Windows only/);
  assert.throws(() => launchPolicy(["--strict"], "client"), /Windows only/);
});
