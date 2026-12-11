const { join } = require("node:path");
const { homedir } = require("node:os");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const { hash, root } = require("./files.cjs");
const { locate } = require("../cli-shim/index.cjs");
const { inspect } = require("../desktop/index.cjs");
function settings(path, profile) {
  if (!fs.existsSync(path)) return "absent";
  try {
    const obj = JSON.parse(fs.readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    const present = [
      "metrics",
      "hooks",
      "statusLine",
      "cleanupPeriodDays",
      "autoUpdates",
      "autoUpdatesChannel",
    ].filter((k) => Object.hasOwn(obj, k));
    const env = {};
    for (const [k, v] of Object.entries(obj.env || {})) {
      if (Object.hasOwn(profile, k)) env[k] = v === profile[k] ? "matches" : "different";
      else if (
        /^OTEL_|^(NODE_OPTIONS|DISABLE_AUTOUPDATER|CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC)$/.test(
          k,
        )
      )
        env[k] = "present";
    }
    return { present, env };
  } catch {
    return "unreadable or invalid JSON";
  }
}
async function doctor(version, profile) {
  const report = { version, launchProfile: profile };
  try {
    const path = locate();
    const output = execFileSync(path, ["--version"], {
      timeout: 10000,
      encoding: "utf8",
      env: { ...process.env, ...profile },
    });
    report.cli = {
      version: output.match(/\d+\.\d+\.\d+/)?.[0],
      sha256: await hash(path),
      preload: "Node processes only",
    };
  } catch {
    report.cli = "unavailable";
  }
  try {
    const { version, exeHash, archiveHash, patches } = await inspect();
    const statePath = join(root, "state.json");
    const last = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : null;
    const current = last?.exeHash === exeHash && last.archiveHash === archiveHash;
    report.desktop = {
      version,
      exeHash,
      archiveHash,
      patches,
      lastLaunch: current ? last.patches : last ? "client changed" : "none",
      archive: "unmodified",
      shellTraffic: "unclear",
    };
  } catch {
    report.desktop = "not found or unreadable";
  }
  const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  report.settings = {
    user: settings(join(config, "settings.json"), profile),
    global: settings(join(homedir(), ".claude.json"), profile),
    project: settings(join(".claude", "settings.json"), profile),
    local: settings(join(".claude", "settings.local.json"), profile),
  };
  console.log(JSON.stringify(report, null, 2));
}
module.exports = { doctor, settings };
