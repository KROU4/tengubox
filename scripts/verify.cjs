const { spawnSync } = require("node:child_process");
const { resolve } = require("node:path");
const child = spawnSync(
  process.execPath,
  [resolve(__dirname, "../dist/tengubox.cjs"), "verify", ...process.argv.slice(2)],
  { stdio: "inherit" },
);
process.exitCode = child.status ?? 1;
