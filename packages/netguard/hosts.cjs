const fs = require("node:fs");
const { join } = require("node:path");
const { domains } = require("./policy.cjs");
const hosts =
  process.platform === "win32"
    ? join(process.env.SystemRoot, "System32", "drivers", "etc", "hosts")
    : "/etc/hosts";
const begin = "# tengubox begin",
  end = "# tengubox end";
function render(raw, add) {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.replace(/^\xef\xbb\xbf/, "").split(/\r?\n/);
  const markers = lines.filter((l) => l.trim() === begin || l.trim() === end);
  let base = raw;
  if (markers.length) {
    const start = raw.indexOf(begin),
      stop = raw.indexOf(end);
    const inner = raw
      .slice(start + begin.length, stop)
      .trim()
      .split(/\r?\n/);
    if (
      markers.length !== 2 ||
      raw.lastIndexOf(begin) !== start ||
      raw.lastIndexOf(end) !== stop ||
      stop <= start ||
      !lines.includes(begin) ||
      !lines.includes(end) ||
      inner.some(
        (line) =>
          !(/^(?:0\.0\.0\.0|::) [a-z0-9.-]+$/.test(line) && domains.includes(line.split(" ")[1])),
      )
    ) {
      throw Error("Unexpected hosts block. No changes written.");
    }
    base = raw.slice(0, start) + raw.slice(stop + end.length).replace(/^\r?\n/, "");
  }
  if (!add) return base;
  const block = [begin, ...domains.flatMap((d) => [`0.0.0.0 ${d}`, `:: ${d}`]), end, ""].join(eol);
  // Insert before existing text, preserving missing final newline and any UTF-8 BOM.
  const offset = base.startsWith("\xef\xbb\xbf") ? 3 : 0;
  return base.slice(0, offset) + block + base.slice(offset);
}
function manage(action, path = hosts) {
  if (!["add", "remove"].includes(action)) throw Error("Use hosts add or hosts remove");
  if (fs.lstatSync(path).isSymbolicLink() || !fs.statSync(path).isFile())
    throw Error("Expected regular hosts file");
  const raw = fs.readFileSync(path, "latin1");
  if (raw.includes("\0")) throw Error("Unsupported hosts encoding");
  const next = render(raw, action === "add");
  if (raw === next) return false;
  const fd = fs.openSync(path, "r+");
  try {
    if (fs.readFileSync(path, "latin1") !== raw) throw Error("Concurrent hosts edit");
    try {
      // macOS may reload hosts between write and truncate. Overwrite every
      // byte of the old tail in the same write so no stale names are visible.
      fs.writeFileSync(fd, next.padEnd(raw.length, " "), "latin1");
      fs.ftruncateSync(fd, next.length);
      fs.fsyncSync(fd);
    } catch (e) {
      fs.writeSync(fd, raw.padEnd(next.length, " "), 0, "latin1");
      fs.ftruncateSync(fd, raw.length);
      throw e;
    }
  } finally {
    fs.closeSync(fd);
  }
  return true;
}
function hasManagedBlock(host, path = hosts) {
  if (!domains.includes(host)) return false;
  try {
    const raw = fs.readFileSync(path, "latin1");
    return render(raw, true) === raw;
  } catch {
    return false;
  }
}
module.exports = { render, manage, hasManagedBlock };
