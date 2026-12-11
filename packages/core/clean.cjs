const fs = require("node:fs");
const { join, resolve } = require("node:path");
const { homedir } = require("node:os");
function clean(
  args,
  root = join(homedir(), ".claude"),
  days = process.env.TENGUBOX_RETENTION_DAYS ?? "30",
) {
  if (!/^[1-9]\d{0,4}$/.test(days) || args.some((a) => a !== "--apply"))
    throw Error("Use clean [--apply] with retention 1..99999 days");
  const cutoff = Date.now() - Number(days) * 86400000;
  const apply = args.includes("--apply");
  const counts = {};
  function visit(dir, group) {
    const info = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!info?.isDirectory() || info.isSymbolicLink() || fs.realpathSync(dir) !== resolve(dir))
      return;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) visit(path, group);
      if (!item.isFile() || (group === "projects" && !item.name.endsWith(".jsonl"))) continue;
      const stat = fs.lstatSync(path);
      if (stat.isFile() && stat.nlink === 1 && stat.mtimeMs < cutoff) {
        if (apply) fs.unlinkSync(path);
        counts[group] = (counts[group] || 0) + 1;
      }
    }
  }
  if (fs.lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink())
    throw Error("Refusing linked profile");
  const base = fs.existsSync(root) ? fs.realpathSync(root) : resolve(root);
  for (const group of [
    "projects",
    "statsig",
    "shell-snapshots",
    "todos",
    "logs",
    "cache",
    "debug",
    "telemetry",
  ])
    visit(join(base, group), group);
  console.log(JSON.stringify({ days: Number(days), apply, counts }));
  return counts;
}
module.exports = { clean };
