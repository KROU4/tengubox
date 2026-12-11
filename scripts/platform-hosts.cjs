const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const { execFileSync } = require("node:child_process");
const { lookup } = require("node:dns").promises;
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const { join } = require("node:path");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { domains } = require("../packages/netguard/policy.cjs");

const win = process.platform === "win32";
if (
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  !["win32", "darwin"].includes(process.platform) ||
  process.env.GITHUB_WORKFLOW !== "Hosts acceptance"
) {
  throw Error("Run only on disposable GitHub-hosted Windows or macOS runners.");
}
const hosts = win
  ? join(process.env.SystemRoot, "System32", "drivers", "etc", "hosts")
  : "/etc/hosts";
const root = join(os.homedir(), ".tengubox");
const installed = join(root, "bin", "tengubox.cjs");
const wrapper = join(root, "bin", win ? "tengubox.cmd" : "tengubox");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const baseline = fs.readFileSync(hosts);
const bundle = sha(fs.readFileSync("dist/tengubox.cjs"));
assert.ok(!fs.existsSync(root) && !baseline.includes("# tengubox begin"), "Runner is not clean");
const report = (row) => console.log(`TENGUBOX_OBSERVATION ${JSON.stringify(row)}`);
const run = (exe, args) => execFileSync(exe, args, { stdio: "inherit", timeout: 90000 });
function system(action) {
  if (win)
    run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `& "$HOME\\.tengubox\\bin\\tengubox.cmd" hosts ${action}; exit $LASTEXITCODE`,
    ]);
  else run("sudo", ["-n", process.execPath, installed, "hosts", action]);
}
function script(name, ...args) {
  if (win)
    run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-File",
      `scripts/${name}.ps1`,
      ...args,
    ]);
  else run("/bin/zsh", [`scripts/${name}.sh`, ...args]);
}
function state(phase, hasFiles, hasBlock) {
  const read = fs.readFileSync(hosts);
  const binary = fs.existsSync(installed) ? sha(fs.readFileSync(installed)) : null;
  const shim = fs.existsSync(wrapper);
  const text = read.toString("utf8").replace(/^\uFEFF/, "");
  const block = text.match(/^# tengubox begin\r?\n([\s\S]*?)# tengubox end\r?\n/);
  const records = block ? block[1].trim().split(/\r?\n/) : [];
  report({
    phase,
    hostsSha256: sha(read),
    hostsBytes: read.length,
    records: records.length,
    binary,
    shim,
  });
  assert.equal(binary, hasFiles ? bundle : null);
  assert.equal(shim, hasFiles);
  if (!hasBlock) {
    assert.ok(read.equals(baseline), "hosts did not match the baseline");
    return;
  }
  assert.deepEqual(records.sort(), domains.flatMap((d) => [`0.0.0.0 ${d}`, `:: ${d}`]).sort());
  assert.equal(text.slice(block[0].length), baseline.toString("utf8").replace(/^\uFEFF/, ""));
}
async function resolveDomains(phase, active) {
  const started = Date.now();
  let first;
  let observations;
  // macOS may keep individual entries in its local resolver after rollback.
  // Record both observations and wait for natural expiry without flushing it.
  const deadline = started + (win ? 15000 : 90000);
  for (;;) {
    observations = Object.fromEntries(
      await Promise.all(
        domains.map(async (host) => {
          try {
            const results = await lookup(host, { all: true });
            return [
              host,
              results.map(({ address }) =>
                ["0.0.0.0", "::"].includes(address) ? address : "other",
              ),
            ];
          } catch (e) {
            return [host, [e.code]];
          }
        }),
      ),
    );
    first ??= observations;
    if (Object.values(observations).every((v) => isBlocked(v) === active) || Date.now() >= deadline)
      break;
    await delay(1000);
  }
  report({
    phase,
    resolver: observations,
    elapsedMs: Date.now() - started,
    first: first === observations ? undefined : first,
  });
  assert.ok(
    Object.values(observations).every((v) => isBlocked(v) === active),
    "Unexpected resolver result",
  );
}
function isBlocked(list) {
  // Windows can return ENOENT for a hosts mapping to unspecified addresses.
  // Require its absence before the edit and after both rollbacks. ENOTFOUND
  // by itself (including a nonexistent domain) never qualifies as blocking.
  return (
    (win && list.length === 1 && list[0] === "ENOENT") ||
    (list.length > 0 && list.every((addr) => ["0.0.0.0", "::"].includes(addr)))
  );
}
// Receive only a synthetic marker. Never connect to a real telemetry endpoint,
// even if DNS caches are stale or the system hosts implementation regresses.
async function observeSockets(phase) {
  let received = 0;
  const server = net.createServer((socket) => {
    socket.on("data", (chunk) => {
      received += chunk.length;
    });
    socket.on("end", () => socket.end());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const observations = {};
    for (const host of ["127.0.0.1", ...domains]) {
      const before = received;
      const socket = net.connect({
        host,
        port: server.address().port,
        family: 4,
        lookup(name, opts, done) {
          lookup(name, opts).then(({ address, family }) => {
            if (address !== "0.0.0.0") return done(Error("Non-local destination refused"));
            done(null, address, family);
          }, done);
        },
      });
      const result = await new Promise((resolve) => {
        socket.setTimeout(3000, () => socket.destroy(Error("Timeout")));
        socket.once("connect", () => socket.end("TENGUBOX-LOCAL"));
        socket.once("error", (err) => resolve(err.code || err.message));
        socket.once("close", () => resolve("local"));
      });
      observations[host] = { result, received: received - before };
    }
    report({ phase, localTcp: observations });
    assert.equal(observations["127.0.0.1"].received, 14);
    for (const host of domains) {
      const { result, received } = observations[host];
      assert.ok(
        (result === "local" && received === 14) ||
          (win && result === "ENOENT" && received === 0) ||
          (["EADDRNOTAVAIL", "ECONNREFUSED", "EINVAL", "ENETUNREACH"].includes(result) &&
            received === 0),
        `${host} ${result}`,
      );
    }
  } finally {
    server.close();
  }
}
async function main() {
  report({
    phase: "runner",
    sha: process.env.GITHUB_SHA,
    run: process.env.GITHUB_RUN_ID,
    os: os.version(),
    arch: os.arch(),
    node: process.version,
  });
  state("baseline", false, false);
  await resolveDomains("baseline", false);
  for (const cycle of [1, 2]) {
    const phase = (action) => `${cycle}-${action}`;
    script("install", ...(win ? [] : ["dist/tengubox.cjs"]));
    state(phase("install"), true, false);
    try {
      system("add");
      state(phase("hosts"), true, true);
      await resolveDomains(phase("hosts"), true);
      await observeSockets(phase("hosts"));
      script("verify", "--online");
      report({ phase: phase("verify"), exit: 0 });
    } finally {
      if (!win) system("remove");
      script("uninstall");
      state(phase("uninstall"), false, false);
      await resolveDomains(phase("uninstall"), false);
    }
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
