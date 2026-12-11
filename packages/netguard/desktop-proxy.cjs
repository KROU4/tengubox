const http = require("node:http");
const net = require("node:net");
const { once } = require("node:events");
const hosts = require("./desktop-hosts.json");
const allowed = new Set(hosts);
function proxyMode(env) {
  const requested = env.TENGUBOX_DESKTOP_PROXY;
  if (requested === "auto" || requested === "off") return requested;
  if (requested) return endpoint(requested);
  const upstream = Object.keys(env).some(
    (key) => /^(https?|all)_proxy$/i.test(key) && env[key]?.trim(),
  );
  return upstream ? "inherited" : "auto";
}
function endpoint(value) {
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw Error("Expected http://127.0.0.1:PORT");
  return url.origin;
}
function configure(env, address) {
  const result = { ...env };
  for (const name of Object.keys(result)) {
    if (/^(https?_proxy|all_proxy|no_proxy)$/i.test(name)) delete result[name];
  }
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"])
    result[name] = address;
  result.NO_PROXY = result.no_proxy = "localhost,127.0.0.1,::1";
  return result;
}
async function listen(port = 0, observe = () => {}) {
  const sockets = new Set();
  const server = http.createServer({ headersTimeout: 5000, requestTimeout: 30000 }, (req, res) => {
    let host;
    try {
      host = new URL(req.url).hostname;
    } catch {
      host = "invalid";
    }
    let bytes = 0;
    req.on("data", (b) => {
      bytes += b.length;
    });
    req.on("end", () => observe({ host, method: req.method, action: "sink", bytes }));
    res.writeHead(204, { "Cache-Control": "no-store" });
    res.end();
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
    s.on("error", () => s.destroy());
  });
  server.on("connect", (req, socket, head) => {
    const match = /^([a-z0-9.-]+):443$/i.exec(req.url);
    const host = match?.[1].toLowerCase() ?? "invalid";
    if (!allowed.has(host)) {
      observe({ host, method: "CONNECT", action: "denied", bytes: 0 });
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const peer = net.connect({ host, port: 443 });
    const deadline = setTimeout(() => peer.destroy(Error("Connection timeout")), 12000);
    socket.once("close", () => peer.destroy());
    peer.once("close", () => {
      clearTimeout(deadline);
      socket.destroy();
    });
    peer.once("error", () => {
      observe({ host, method: "CONNECT", action: "error", bytes: peer.bytesWritten });
      socket.destroy();
    });
    peer.once("connect", () => {
      clearTimeout(deadline);
      observe({ host, method: "CONNECT", action: "tunnel" });
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) peer.write(head);
      socket.pipe(peer).pipe(socket);
      peer.once("close", () =>
        observe({ host, method: "CONNECT", action: "closed", bytes: peer.bytesWritten }),
      );
    });
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return {
    address: `http://127.0.0.1:${server.address().port}`,
    close() {
      server.close();
      for (const s of sockets) s.destroy();
    },
  };
}
async function proxy(port = "8080") {
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw Error("Invalid port");
  const server = await listen(Number(port), (event) => console.log(JSON.stringify(event)));
  console.log(server.address);
}
module.exports = { configure, listen, endpoint, proxyMode, proxy };
