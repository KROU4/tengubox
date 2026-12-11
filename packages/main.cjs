#!/usr/bin/env node
const { version } = require("../package.json");
const { launch, profile } = require("./cli-shim/index.cjs");
async function run(command, args) {
  switch (command) {
    case "--version":
      return console.log(version);
    case "claude":
      return launch(args, __filename);
    case "doctor":
      return console.log(JSON.stringify({ version, profile }, null, 2));
    default:
      if (command && !["help", "--help", "-h"].includes(command))
        throw Error("Unknown command. Run tengubox --help");
      console.log(`TenguBox ${version} | claude [args...] | doctor`);
  }
}
if (require.main === module) {
  if (Number(process.versions.node.split(".")[0]) < 20) throw Error("Node.js >=20 required");
  run(process.argv[2], process.argv.slice(3)).catch((e) => {
    console.error(e.message);
    process.exitCode = 2;
  });
} else if (process.env.TENGUBOX_PRELOAD === "1") {
  require("./cli-shim/preload.cjs").enable();
}
