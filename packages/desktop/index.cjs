const fs = require("node:fs");
const { join, dirname, basename } = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const { homedir } = require("node:os");
const { hash, atomic, root } = require("../core/files.cjs");
const { environment } = require("../cli-shim/index.cjs");
const rules = require("../../patches/desktop.json");
function findDesktop() {
  let paths = [];
  if (process.platform === "win32") {
    try {
      const msix = execFileSync(
        join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "(Get-AppxPackage -Name Claude | Select-Object -First 1).InstallLocation",
        ],
        { encoding: "utf8", timeout: 12000 },
      ).trim();
      if (msix) paths.push(join(msix, "app", "Claude.exe"));
    } catch {
      /* Older installations may only have the per-user executable. */
    }
    for (const name of ["AnthropicClaude", "Claude"]) {
      const dir = join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), name);
      if (fs.existsSync(dir))
        paths.push(
          ...fs
            .readdirSync(dir)
            .filter((n) => /^app-\d/.test(n))
            .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
            .map((n) => join(dir, n, "Claude.exe")),
        );
      paths.push(join(dir, "Claude.exe"));
    }
  } else if (process.platform === "darwin") {
    paths = ["/Applications", join(homedir(), "Applications")].map((d) =>
      join(d, "Claude.app", "Contents", "MacOS", "Claude"),
    );
  } else
    paths = ["/opt/Claude/claude", "/opt/claude/claude", "/usr/lib/claude-desktop/claude-desktop"];
  if (process.env.TENGUBOX_DESKTOP) paths.unshift(process.env.TENGUBOX_DESKTOP);
  for (const exe of paths) {
    const archive =
      process.platform === "darwin"
        ? join(dirname(exe), "..", "Resources", "app.asar")
        : join(dirname(exe), "resources", "app.asar");
    if (fs.existsSync(exe) && fs.existsSync(archive)) return { exe, archive };
  }
  throw Error("Desktop not found. Set TENGUBOX_DESKTOP to the executable.");
}
function asarVersion(bytes) {
  if (bytes.length < 16) return null;
  try {
    const header = bytes.readUInt32LE(12);
    if (header > bytes.length - 16) return null;
    const entry = JSON.parse(bytes.subarray(16, 16 + header).toString()).files["package.json"];
    const start = 8 + bytes.readUInt32LE(4) + Number(entry.offset);
    const version = JSON.parse(bytes.subarray(start, start + entry.size).toString()).version;
    return /^\d+\.\d+\.\d+$/.test(version) ? version : null;
  } catch {
    return null;
  }
}
function applicable(version, range) {
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  if (range.includes(" || ")) return range.split(" || ").some((part) => applicable(version, part));
  const match = /^>=(\d+\.\d+\.\d+) <(\d+\.\d+\.\d+)$/.exec(range);
  if (!match) return false;
  const cmp = (v) => version.localeCompare(v, "en", { numeric: true });
  return cmp(match[1]) >= 0 && cmp(match[2]) < 0;
}
function plan(bytes, version, entries = rules) {
  const env = {};
  const patches = [];
  for (const rule of entries) {
    let reason;
    if (rule.target !== "process.env" || rule.file !== "app.asar") reason = "unsupported target";
    else if (!applicable(version, rule.appliesTo)) reason = "version mismatch";
    else if (!bytes.includes(rule.find)) reason = "matcher missing";
    else Object.assign(env, rule.replace);
    patches.push({ id: rule.id, status: reason ? "not applied" : "matched", reason });
  }
  return { env, patches };
}
async function inspect(target = findDesktop()) {
  const bytes = fs.readFileSync(target.archive);
  const version = asarVersion(bytes);
  const archiveHash = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
  return { version, archiveHash, exeHash: await hash(target.exe), ...plan(bytes, version) };
}
function record(info, dir = root) {
  const path = join(dir, "state.json");
  const previous = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")) : null;
  const changed =
    previous && (previous.archiveHash !== info.archiveHash || previous.exeHash !== info.exeHash);
  const state = {
    ...info,
    patches: info.patches.map((p) =>
      p.status === "matched" ? { ...p, status: "applied to launch environment" } : p,
    ),
    previousVersion: changed ? previous.version : previous?.previousVersion,
    started: new Date().toISOString(),
  };
  atomic(path, JSON.stringify(state, null, 2));
  return state;
}
async function desktop(args, file) {
  const { withLaunchPolicy, port } = require("../netguard/strict.cjs");
  if (args.includes("--strict") && process.platform !== "win32")
    throw Error("Strict mode is available on Windows only.");
  const target = findDesktop();
  const info = await inspect(target);
  return withLaunchPolicy(args, target.exe, async (launch, checkLock) => {
    for (const p of info.patches) if (p.reason) console.error(p.id, "не применён:", p.reason);
    const env = environment(file);
    for (const rule of rules)
      for (const key of Object.keys(rule.replace)) {
        if (process.env[key] === undefined) delete env[key];
        else env[key] = process.env[key];
      }
    Object.assign(env, info.env);
    const { listen, proxyMode, configure } = require("../netguard/desktop-proxy.cjs");
    const mode = launch.strict ? "auto" : proxyMode(env);
    let tunnels = 0;
    let denied = 0;
    const guard =
      mode === "auto"
        ? await listen(launch.strict ? port : 0, (event) => {
            if (event.action === "tunnel") tunnels++;
            if (event.action === "denied") denied++;
            if (process.env.TENGUBOX_PROXY_LOG === "1") console.log(JSON.stringify(event));
          })
        : null;
    const address = guard?.address ?? (["off", "inherited"].includes(mode) ? null : mode);
    if (mode === "inherited") {
      console.error("Desktop keeps the existing proxy. TenguBox proxy filtering is inactive.");
    }
    if (launch.strict) {
      console.error(
        `Strict Desktop: local proxy ${address}. Direct access restricted for the registered executable.`,
      );
    } else if (address) {
      console.error(
        "Desktop can connect directly despite HTTPS_PROXY. The proxy may block resources and updates.",
      );
    }
    try {
      checkLock?.();
    } catch (error) {
      guard?.close();
      throw error;
    }
    const child = spawn(target.exe, launch.args, {
      env: address ? configure(env, address) : env,
      detached: !guard,
      stdio: "ignore",
      windowsHide: false,
    });
    await new Promise((ok, fail) => {
      child.once("error", (e) => {
        guard?.close();
        fail(e);
      });
      child.once("spawn", ok);
    });
    if (guard) {
      const timer = launch.strict
        ? setTimeout(() => {
            if (!tunnels)
              console.error(
                "No successful proxy tunnel after 20s. Desktop may be offline. Check tengubox strict status.",
              );
          }, 20000)
        : undefined;
      child.once("exit", () => {
        clearTimeout(timer);
        guard.close();
        if (launch.strict)
          console.error(
            `Strict proxy: ${tunnels} tunnels opened, ${denied} denied. Counts include local test clients.`,
          );
      });
    } else child.unref();
    record(info);
    console.log(
      basename(target.exe),
      info.version,
      "pid",
      child.pid,
      "launched. Archive unchanged.",
    );
  });
}
module.exports = { inspect, plan, record, desktop, asarVersion, applicable, findDesktop };
