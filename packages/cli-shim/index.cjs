const { spawn } = require("node:child_process");
const { join, delimiter, isAbsolute } = require("node:path");
const fs = require("node:fs");
const { homedir } = require("node:os");
const profile = Object.freeze({
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_BUG_COMMAND: "1",
  DISABLE_FEEDBACK_COMMAND: "1",
  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1",
  CLAUDE_CODE_DISABLE_FEATURE_FLAGS: "1",
  DISABLE_GROWTHBOOK: "1",
  DO_NOT_TRACK: "1",
  CLAUDE_CODE_ENABLE_TELEMETRY: "0",
  OTEL_SDK_DISABLED: "true",
  OTEL_LOGS_EXPORTER: "none",
  OTEL_TRACES_EXPORTER: "none",
  OTEL_METRICS_EXPORTER: "none",
});
function environment(file, env = process.env) {
  if (!isAbsolute(file) || /["\r\n]/.test(file)) throw Error("Invalid preload path");
  const flag = `--require="${file.replaceAll("\\", "/")}"`;
  const opts = env.NODE_OPTIONS || "";
  return {
    ...env,
    ...profile,
    TENGUBOX_PRELOAD: "1",
    NODE_OPTIONS: opts.includes(flag) ? opts : [opts, flag].filter(Boolean).join(" "),
  };
}
function locate() {
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  const dirs = [...(process.env.PATH || "").split(delimiter), join(homedir(), ".local", "bin")];
  for (const dir of dirs.filter(isAbsolute)) {
    const path = join(dir, name);
    try {
      fs.accessSync(path, fs.constants.X_OK);
      if (fs.statSync(path).isFile()) return path;
    } catch (e) {
      if (!["ENOENT", "EACCES", "ENOTDIR"].includes(e.code)) throw e;
    }
  }
  throw Error("Claude executable not found on PATH or in ~/.local/bin");
}
function forward(file, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: "inherit", env });
    const relay = (signal) => {
      if (!child.killed) child.kill(signal);
    };
    const term = () => relay("SIGTERM");
    const interrupt = () => relay("SIGINT");
    process.on("SIGTERM", term);
    process.on("SIGINT", interrupt);
    child.once("error", reject);
    child.once("close", (code, signal) => {
      process.off("SIGTERM", term);
      process.off("SIGINT", interrupt);
      process.exitCode = code ?? (signal === "SIGINT" ? 130 : 143);
      resolve();
    });
  });
}
function launch(args, file) {
  return forward(locate(), args, environment(file));
}
module.exports = { profile, environment, locate, launch, forward };
