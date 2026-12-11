const fs = require("node:fs");
const { join, dirname } = require("node:path");
const { homedir } = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const root = join(homedir(), ".tengubox");
function atomic(path, data, mode = 0o600) {
  const dir = dirname(path);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (
    fs.lstatSync(dir).isSymbolicLink() ||
    fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()
  )
    throw Error("Refusing linked destination");
  const temp = join(dir, randomUUID());
  try {
    fs.writeFileSync(temp, data, { flag: "wx", mode });
    fs.renameSync(temp, path);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
async function hash(path) {
  const digest = createHash("sha256");
  for await (const b of fs.createReadStream(path)) digest.update(b);
  return digest.digest("hex");
}
module.exports = { hash, atomic, root };
