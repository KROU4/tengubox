const { spawnSync } = require("node:child_process");
const { join } = require("node:path");

const port = 17843;
const address = `http://127.0.0.1:${port}`;

function inspectPolicy(action, exe = "") {
  if (process.platform !== "win32") {
    if (["launch", "uninstall"].includes(action)) return { enabled: false };
    throw Error("Strict mode is available on Windows only.");
  }
  if (!["launch", "require", "status", "enable", "disable", "uninstall"].includes(action)) {
    throw Error("Unknown strict action.");
  }
  const shell = join(
    process.env.SystemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const result = spawnSync(
    shell,
    ["-NoProfile", "-NonInteractive", "-Command", require("./strict.ps1")],
    {
      windowsHide: true,
      encoding: "utf8",
      timeout: 60000,
      env: { ...process.env, TENGUBOX_RULE_ACTION: action, TENGUBOX_RULE_EXE: exe },
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(result.stderr.trim() || "Cannot verify strict mode.");
  const policy = JSON.parse(result.stdout);
  if (typeof policy?.enabled !== "boolean" || (policy.enabled && policy.proxy !== address)) {
    throw Error("Unrecognized strict policy response.");
  }
  return policy;
}

function launchPolicy(args, exe, inspect = inspectPolicy) {
  const explicit = args.includes("--strict");
  const policy = inspect(explicit ? "require" : "launch", exe);
  if (explicit && !policy.enabled) throw Error("Strict mode is not active.");
  if (policy.enabled && args.some((arg) => /^--(?:no-proxy-server|proxy-)/i.test(arg))) {
    throw Error("Strict mode does not accept conflicting proxy switches.");
  }
  return { strict: policy.enabled, args: args.filter((arg) => arg !== "--strict") };
}

function strict(args) {
  const [action = "status"] = args;
  if (args.length > 1 || !["enable", "status", "disable"].includes(action)) {
    throw Error("Use tengubox strict enable | status | disable");
  }
  const exe =
    action === "disable" || process.platform !== "win32"
      ? ""
      : require("../desktop/index.cjs").findDesktop().exe;
  const state = inspectPolicy(action, exe);
  console.log(JSON.stringify(state));
  if (state.enabled) {
    console.error(
      "Machine-wide Claude policy active. Start with tengubox desktop. Network use still requires observation.",
    );
  }
}
module.exports = { strict, inspectPolicy, launchPolicy, port, address };
