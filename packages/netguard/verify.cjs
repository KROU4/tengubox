const { lookup } = require("node:dns").promises;
const tls = require("node:tls");
const { execFileSync } = require("node:child_process");
const { environment } = require("../cli-shim/index.cjs");
const { domains, allowed } = require("./policy.cjs");
const { hasManagedBlock } = require("./hosts.cjs");
async function dnsStatus(host, resolve = lookup, platform = process.platform, hostsPath) {
  try {
    const ips = await resolve(host, { all: true });
    return ips.length &&
      ips.every(({ address: a }) => ["0.0.0.0", "::", "127.0.0.1", "::1"].includes(a))
      ? "blocked"
      : "unclear";
  } catch (e) {
    // WinSock returns ENOENT when both zero-address mappings are active.
    if (platform === "win32" && e.code === "ENOENT" && hasManagedBlock(host, hostsPath))
      return "blocked";
    return "unclear";
  }
}
function handshake(host) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: true });
    const timer = setTimeout(() => done("unclear"), 6000);
    function done(value) {
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    }
    socket.once("secureConnect", () => done(socket.authorized ? "allowed" : "unclear"));
    socket.once("error", () => done("unclear"));
  });
}
// Only ever connect to a loopback socket. The custom resolver maps each test
// hostname to the listener so even a regression cannot transmit a live event.
function probe(file, targets) {
  const script = `
 const http=require('node:http');
 const server=http.createServer((req,res)=>{req.resume();res.end('ok')});
 server.listen(0,'127.0.0.1',async()=>{
  const results=[];
  for(const [hostname,path] of JSON.parse(process.argv[1])){
   results.push(await new Promise(resolve=>{
    try{
     const req=http.get({hostname,path,port:server.address().port,agent:false,family:4,
        lookup:(_,opts,cb)=>cb(null,'127.0.0.1',4)},res=>{res.resume();resolve('allowed')});
     req.on('error',()=>resolve('unclear'));req.setTimeout(1000,()=>req.destroy());
    }catch(e){resolve(e.code==='TENGUBOX_BLOCKED'?'blocked':'unclear')}
   }));
  }
  server.close();console.log(JSON.stringify(results));
 });`;
  return JSON.parse(
    execFileSync(process.execPath, ["-e", script, JSON.stringify(targets)], {
      env: environment(file),
      encoding: "utf8",
      timeout: 15000,
    }),
  );
}
async function verify(file, args) {
  const targets = [
    ...domains.map((d) => [d, "/"]),
    ...["metrics", "traces", "logs"].map((t) => ["collector.invalid", `/v1/${t}`]),
    ...allowed.map((d) => [d, "/"]),
  ];
  const checks = probe(file, targets);
  const online = args.includes("--online");
  const rows = await Promise.all(
    targets.map(async ([host, path], i) => {
      const work = allowed.includes(host);
      const expected = work ? "allowed" : "blocked";
      const node = checks[i];
      if (expected !== node) process.exitCode = 1;
      const system = !online
        ? "unchecked"
        : work
          ? await handshake(host)
          : path === "/"
            ? await dnsStatus(host)
            : "unclear";
      return { target: host + path, node, system };
    }),
  );
  console.table(rows);
  if (args.includes("--cli")) await require("../../scripts/proof.cjs").proof(file);
  console.log(
    "node = loopback replay with preload. system = DNS for intake, TLS for working hosts (--online). Native app traffic: unclear.",
  );
}
module.exports = { verify, probe, dnsStatus };
