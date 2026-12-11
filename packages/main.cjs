#!/usr/bin/env node
const { version } = require("../package.json");
const { launch, profile } = require("./cli-shim/index.cjs");
async function run(command, args) {
  switch (command) {
    case "--version":
      return console.log(version);
    case "claude":
      return launch(args, __filename);
    case "verify":
      return require("./netguard/verify.cjs").verify(__filename, args);
    case "hosts":
      return require("./netguard/hosts.cjs").manage(args[0]);
    case "proxy":
      return require("./netguard/desktop-proxy.cjs").proxy(args[0]);
    case "sink":
      return require("./netguard/sink.cjs").sink(args[0]);
    case "clean":
      return require("./core/clean.cjs").clean(args);
    case "install":
      return require("./core/install.cjs").install(__filename);
    case "uninstall":
      return require("./core/install.cjs").uninstall();
    case "desktop":
      return require("./desktop/index.cjs").desktop(args, __filename);
    case "strict":
      return require("./netguard/strict.cjs").strict(args);
    case "doctor":
      return require("./core/doctor.cjs").doctor(version, profile);
    default:
      if (command && !["help", "--help", "-h"].includes(command))
        throw Error("Unknown command. Run tengubox --help");
      console.log(
        `TenguBox ${version} | claude [args...] | desktop [--strict] [args...] | strict enable/status/disable (Windows) | install | uninstall | doctor | verify [--online] [--cli] | hosts add/remove | proxy [port] | sink [port] | clean [--apply]`,
      );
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
