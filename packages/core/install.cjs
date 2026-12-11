const fs = require("node:fs");
const { join } = require("node:path");
const { root, atomic } = require("./files.cjs");
const { manage } = require("../netguard/hosts.cjs");
const bin = join(root, "bin");
const bundle = join(bin, "tengubox.cjs");
const windows = process.platform === "win32";
const command = join(bin, windows ? "tengubox.cmd" : "tengubox");
const manifest = join(root, "installation.json");
function check() {
  for (const dir of [root, bin, manifest, bundle, command]) {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error("Refusing symlink in installation");
  }
  if (fs.existsSync(manifest)) {
    if (JSON.parse(fs.readFileSync(manifest, "utf8")).owner !== "TenguBox")
      throw Error("Unrecognized installation");
    return true;
  }
  if (fs.existsSync(command) || fs.existsSync(bundle))
    throw Error("Unmanaged files in ~/.tengubox/bin");
  return false;
}
function install(source) {
  check();
  const data = fs.readFileSync(source);
  atomic(manifest, JSON.stringify({ owner: "TenguBox", format: 1 }));
  atomic(bundle, data, 0o700);
  // End the batch context before Node removes the active .cmd on uninstall.
  const wrapper = windows
    ? `@(goto) 2>nul & "${process.execPath.replaceAll("%", "%%")}" "%~dp0tengubox.cjs" %*\r\n`
    : '#!/bin/sh\nexec node "$(dirname "$0")/tengubox.cjs" "$@"\n';
  atomic(command, wrapper, 0o700);
  console.log("Installed in ~/.tengubox/bin. Add that directory to PATH for your session.");
}
function uninstall() {
  const installed = check();
  if (installed) require("../netguard/strict.cjs").inspectPolicy("uninstall");
  manage("remove");
  if (installed) for (const path of [command, bundle, manifest]) fs.rmSync(path, { force: true });
  const state = join(root, "state.json");
  if (fs.existsSync(state) && !fs.lstatSync(state).isSymbolicLink()) {
    const data = JSON.parse(fs.readFileSync(state, "utf8"));
    if (data.archiveHash && data.exeHash && Array.isArray(data.patches)) fs.unlinkSync(state);
  }
  for (const dir of [bin, root]) {
    if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
  }
  console.log("TenguBox uninstalled. Restart launched clients to clear inherited settings.");
}
module.exports = { install, uninstall };
