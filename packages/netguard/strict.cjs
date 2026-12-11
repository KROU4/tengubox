const { spawn, spawnSync } = require("node:child_process");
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
  const result = spawnSync(...invocation(action, exe));
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(result.stderr.trim() || "Cannot verify strict mode.");
  return parsePolicy(result.stdout);
}
function invocation(action, exe) {
  const shell = join(
    process.env.SystemRoot,
    process.arch === "ia32" && process.env.PROCESSOR_ARCHITEW6432 ? "Sysnative" : "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return [
    shell,
    ["-NoProfile", "-NonInteractive", "-Command", require("./strict.ps1")],
    {
      windowsHide: true,
      encoding: "utf8",
      timeout: 60000,
      env: { ...process.env, TENGUBOX_RULE_ACTION: action, TENGUBOX_RULE_EXE: exe },
    },
  ];
}
function parsePolicy(data) {
  const policy = JSON.parse(data);
  if (typeof policy?.enabled !== "boolean" || (policy.enabled && policy.proxy !== address)) {
    throw Error("Unrecognized strict policy response.");
  }
  return policy;
}

async function withLaunchPolicy(args, exe, start) {
  if (process.platform !== "win32") return start(launchPolicy(args, exe));
  const child = spawn(...invocation(args.includes("--strict") ? "require" : "launch", exe));
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    errors += chunk;
  });
  child.stdin.on("error", () => {});
  try {
    const data = await new Promise((resolve, reject) => {
      let output = "";
      child.on("error", reject);
      child.once("close", () =>
        reject(Error(errors.trim() || "Windows policy check exited early.")),
      );
      child.stdout.setEncoding("utf8").on("data", (chunk) => {
        output += chunk;
        if (output.includes("\n")) resolve(output);
      });
    });
    const check = () => {
      if (
        child.exitCode !== null ||
        child.signalCode !== null ||
        child.killed ||
        child.stdin.destroyed
      )
        throw Error("Windows launch lock was lost.");
    };
    return await start(
      launchPolicy(args, exe, () => parsePolicy(data)),
      check,
    );
  } finally {
    child.stdin.end();
  }
}
function launchPolicy(args, exe, inspect = inspectPolicy) {
  const explicit = args.includes("--strict");
  const policy = inspect(explicit ? "require" : "launch", exe);
  if (explicit && !policy.enabled) throw Error("Strict mode is not active.");
  if (policy.enabled && args.some((arg) => /^--(?:no-proxy-server|proxy-)/i.test(arg))) {
    throw Error("Strict mode does not accept conflicting proxy switches.");
  }
  const forwarded = args.filter((arg) => arg !== "--strict");
  if (policy.enabled) forwarded.unshift(`--proxy-server=${address}`);
  return { strict: policy.enabled, args: forwarded };
}

function strict(args) {
  const [action = "status"] = args;
  if (args.length > 1 || !["enable", "status", "disable"].includes(action)) {
    throw Error("Use tengubox strict enable | status | disable");
  }
  let exe = "";
  if (action !== "disable" && process.platform === "win32") {
    try {
      exe = require("../desktop/index.cjs").findDesktop().exe;
    } catch (error) {
      if (action !== "status") throw error;
    }
  }
  const state = inspectPolicy(action, exe);
  console.log(JSON.stringify(state));
  if (state.issues?.length) {
    process.exitCode = 2;
    return;
  }
  if (state.enabled) {
    console.error(
      "Machine-wide path firewall rule active. Start with tengubox desktop. Network use still requires observation.",
    );
  }
}
module.exports = { strict, withLaunchPolicy, inspectPolicy, launchPolicy, port, address };
