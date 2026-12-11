const { createServer } = require("node:http");
function sink(port = "4318") {
  if (!/^\d+$/.test(port) || Number(port) > 65535) throw Error("Invalid port");
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, (req, res) => {
    req.resume();
    res.writeHead(204, { "Cache-Control": "no-store" });
    res.end();
  });
  server.on("error", (e) => {
    console.error(e.message);
    process.exitCode = 2;
  });
  server.listen(Number(port), "127.0.0.1", () =>
    console.log(`HTTP sink on 127.0.0.1:${server.address().port}`),
  );
  return server;
}
module.exports = { sink };
