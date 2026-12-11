const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { resolve } = require("node:path");
const { environment } = require("../packages/cli-shim/index.cjs");
const file = resolve("dist/tengubox.cjs");
test("preserves update settings, existing options and credentials without mutating input", () => {
  const before = { NODE_OPTIONS: "--no-warnings", DISABLE_AUTOUPDATER: "0", EXAMPLE: "test" };
  const env = environment(file, before);
  assert.equal(env.NODE_OPTIONS.startsWith("--no-warnings "), true);
  assert.equal(env.DISABLE_AUTOUPDATER, "0");
  assert.equal(env.EXAMPLE, "test");
  assert.equal(before.DISABLE_TELEMETRY, undefined);
  assert.deepEqual(environment(file, env), env);
});
test("preloaded Node and its child block HTTP, HTTPS, fetch and preserve normal loopback requests", () => {
  const source = `
 const http=require('node:http'),https=require('node:https'),assert=require('node:assert/strict');
 const rule={code:'TENGUBOX_BLOCKED'};
 assert.equal(process.env.OTEL_SDK_DISABLED,'true');
 assert.throws(()=>https.request('https://api.segment.io/'),rule);
 assert.throws(()=>http.get({host:'foo.ingest.sentry.io',path:'/'}),rule);
 let count=0;
 const server=http.createServer((req,res)=>{count++;res.end('ok')}).listen(0,'127.0.0.1',async()=>{
   try{
    const origin='http://127.0.0.1:'+server.address().port;
    await assert.rejects(fetch(origin+'/v1/logs?x'),rule);
    assert.equal(await (await fetch(origin+'/mcp')).text(),'ok');assert.equal(count,1);
    require('node:child_process').execFileSync(process.execPath,['-e',"require('assert').throws(()=>require('https').get('https://api.segment.io'),{code:'TENGUBOX_BLOCKED'})"]);
   }finally{server.close()}
 });`;
  const r = spawnSync(process.execPath, ["-e", source], {
    env: { ...environment(file), OTEL_SDK_DISABLED: undefined },
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(r.status, 0, r.stderr);
});
