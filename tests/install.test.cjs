const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join, resolve } = require("node:path");
const { execFileSync } = require("node:child_process");
const { tmpdir } = require("node:os");
test("real installer and wrapper work from a home with spaces, uninstall twice", (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), "tengu home "));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const options = { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } };
  const win = process.platform === "win32";
  const bin = join(home, ".tengubox", "bin");
  const bundle = resolve("dist", "tengubox.cjs");
  const run = (cmd, args) => execFileSync(cmd, args, options);
  for (let i = 0; i < 2; i++) {
    if (win)
      run("powershell.exe", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        "scripts/install.ps1",
      ]);
    else run("sh", ["scripts/install.sh", bundle]);
  }
  if (win) {
    fs.writeFileSync(join(home, "node.cmd"), "@exit /b 92\r\n");
    options.cwd = home;
  }
  const output = win
    ? run("powershell.exe", [
        "-NoProfile",
        "-Command",
        '& "$env:USERPROFILE\\.tengubox\\bin\\tengubox.cmd" --version',
      ])
    : run(join(bin, "tengubox"), ["--version"]);
  assert.equal(output.trim(), require("../package.json").version);
  assert.deepEqual(fs.readFileSync(join(bin, "tengubox.cjs")), fs.readFileSync(bundle));
  fs.writeFileSync(join(home, ".tengubox", "unrelated"), "keep");
  const sandbox = join(home, "hosts-fixture.cjs");
  const hosts = join(home, "hosts");
  fs.writeFileSync(hosts, "127.0.0.1 localhost");
  fs.writeFileSync(
    sandbox,
    `
    const fs=require("node:fs");
    const cp=require("node:child_process");
    cp.spawnSync=(file,args,opts)=>{
      if(opts?.env?.TENGUBOX_RULE_ACTION!=="uninstall")throw Error("Unexpected process in uninstall test");
      fs.appendFileSync(require("node:path").join(__dirname,"rollback"),"x");
      return {status:0,stdout:'{"enabled":false}'};
    };
    const {join}=require("node:path");
    const system=process.platform==="win32"?join(process.env.SystemRoot,"System32","drivers","etc","hosts"):"/etc/hosts";
    for(const key of ["readFileSync","lstatSync","statSync","openSync"]){
     const orig=fs[key];
     fs[key]=(file,...args)=>orig(file===system?join(__dirname,"hosts"):file,...args);
    }`,
  );
  options.env.NODE_OPTIONS = `--require="${sandbox.replaceAll("\\", "/")}"`;
  if (win)
    run("powershell.exe", [
      "-NoProfile",
      "-Command",
      '& "$env:USERPROFILE\\.tengubox\\bin\\tengubox.cmd" uninstall; exit $LASTEXITCODE',
    ]);
  else run(join(bin, "tengubox"), ["uninstall"]);
  run(process.execPath, [bundle, "uninstall"]);
  if (win) assert.equal(fs.readFileSync(join(home, "rollback"), "utf8"), "xx");
  assert.equal(fs.existsSync(bin), false);
  assert.equal(fs.readFileSync(join(home, ".tengubox", "unrelated"), "utf8"), "keep");
});
