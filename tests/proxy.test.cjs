const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const {
  listen,
  endpoint,
  configure,
  proxyMode,
} = require("../packages/netguard/desktop-proxy.cjs");
test("Desktop preserves upstream proxies by default and requires an explicit override", () => {
  assert.equal(proxyMode({ NO_PROXY: "*" }), "auto");
  for (const key of ["http_proxy", "Https_Proxy", "ALL_PROXY"]) {
    const env = { [key]: "http://proxy.example:8080" };
    assert.equal(proxyMode(env), "inherited");
    assert.equal(proxyMode({ ...env, TENGUBOX_DESKTOP_PROXY: "auto" }), "auto");
    assert.equal(proxyMode({ ...env, TENGUBOX_DESKTOP_PROXY: "off" }), "off");
    const local = "http://127.0.0.1:8081";
    assert.equal(proxyMode({ ...env, TENGUBOX_DESKTOP_PROXY: local }), local);
    assert.throws(() => proxyMode({ ...env, TENGUBOX_DESKTOP_PROXY: "inherited" }));
  }
});
test("proxy accepts loopback only, strips bypass settings and preserves unrelated env", () => {
  const address = endpoint("http://127.0.0.1:8080");
  for (const bad of [
    "http://proxy.example:9090",
    "https://127.0.0.1:9090",
    "http://test@127.0.0.1:8080",
    "http://127.0.0.1:8080/test",
  ]) {
    assert.throws(() => endpoint(bad));
  }
  const env = configure({ NO_PROXY: "*", all_proxy: "test", Unrelated: "local" }, address);
  assert.equal(env.HTTPS_PROXY, address);
  assert.equal(env.Unrelated, "local");
  assert.equal(env.all_proxy, undefined);
  assert.equal(env.no_proxy, "localhost,127.0.0.1,::1");
});
test("real HTTP sink discards payload and rejects CONNECT outside exact host:443", async (t) => {
  const events = [];
  const server = await listen(0, (e) => events.push(e));
  t.after(() => server.close());
  const request = (method, path) =>
    new Promise((resolve, reject) => {
      const req = http.request(server.address, { method, path }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("connect", (res, socket) => {
        socket.destroy();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end(method === "POST" ? "sample" : undefined);
    });
  assert.equal(await request("POST", "http://example.invalid/path?secret=hidden"), 204);
  for (const target of [
    "127.0.0.1:443",
    "claude.ai.evil.invalid:443",
    "claude.ai:80",
    "api.segment.io:443",
    "api.github.com:443",
    "storage.googleapis.com:443",
  ])
    assert.equal(await request("CONNECT", target), 403);
  assert.equal(events[0].bytes, 6);
  assert.equal(events.length, 7);
  assert.ok(!JSON.stringify(events).includes("hidden"));
});
