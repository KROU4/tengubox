#!/usr/bin/env node
const { version } = require("../package.json");
if (require.main === module) {
  console.log(process.argv[2] === "--version" ? version : "TenguBox " + version);
}
