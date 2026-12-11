// An opt-in integration check against a real local CLI and synthetic Messages responses.
const fs = require("node:fs");
const { join } = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { homedir } = require("node:os");
const { locate } = require("../packages/cli-shim/index.cjs");
const assert = require("node:assert/strict");
async function proof(bundle) {
  fs.mkdirSync(join(homedir(), ".tengubox"), { recursive: true });
  const work = fs.mkdtempSync(join(homedir(), ".tengubox", "proof-"));
  const file = join(work, "example.txt");
  fs.writeFileSync(file, "TB_FILE_OK");
  const helper = join(work, "proof-mcp.cjs");
  fs.writeFileSync(helper, require("./proof-mcp.fixture"));
  const mcp = (port) =>
    JSON.stringify({
      mcpServers: {
        proof: {
          command: process.execPath,
          args: [helper, String(port)],
        },
      },
    });
  function reply(res, block, model) {
    const tool = block.type === "tool_use";
    const start = { ...block };
    if (tool) start.input = {};
    else start.text = "";
    const delta = tool
      ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
      : { type: "text_delta", text: block.text };
    const events = [
      {
        type: "message_start",
        message: {
          id: "msg_proof",
          type: "message",
          role: "assistant",
          content: [],
          model,
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      },
      { type: "content_block_start", index: 0, content_block: start },
      { type: "content_block_delta", index: 0, delta },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null },
        usage: { output_tokens: 5 },
      },
      { type: "message_stop" },
    ];
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of events)
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  }
  async function run(wrapped) {
    let nativeExports = 0,
      mcpExports = 0,
      calls = 0,
      read = false,
      tool = false,
      profile = false;
    const server = http.createServer(async (req, res) => {
      if (
        req.url.startsWith("/v1/metrics") ||
        req.url.startsWith("/v1/logs") ||
        req.url.startsWith("/v1/traces")
      ) {
        if (req.headers["x-tengu-proof"] === "mcp") mcpExports++;
        else nativeExports++;
        req.resume();
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      let data = "";
      for await (const chunk of req) data += chunk;
      if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
        res.writeHead(404);
        res.end();
        return;
      }
      let body;
      try {
        body = JSON.parse(data);
      } catch {
        res.writeHead(400);
        res.end();
        return;
      }
      const history = JSON.stringify(body.messages);
      read = read || history.includes("TB_FILE_OK");
      tool = tool || /TB_MCP_(DEFAULT|PROFILE)/.test(history);
      profile = profile || history.includes("TB_MCP_PROFILE");
      calls++;
      if (calls === 1)
        return reply(
          res,
          { type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: file } },
          body.model,
        );
      if (calls === 2)
        return reply(
          res,
          { type: "tool_use", id: "toolu_ping", name: "mcp__proof__ping", input: {} },
          body.model,
        );
      reply(res, { type: "text", text: "TB_RESPONSE_OK" }, body.model);
    });
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    try {
      const env = {};
      for (const k of [
        "PATH",
        "SystemRoot",
        "USERPROFILE",
        "HOME",
        "TEMP",
        "TMP",
        "APPDATA",
        "LOCALAPPDATA",
        "LANG",
        "COMSPEC",
        "PATHEXT",
      ])
        if (process.env[k]) env[k] = process.env[k];
      Object.assign(env, {
        CLAUDE_CONFIG_DIR: join(work, "config"),
        CLAUDE_CODE_ENABLE_TELEMETRY: "1",
        OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
        OTEL_METRICS_EXPORTER: "otlp",
        OTEL_LOGS_EXPORTER: "otlp",
        OTEL_METRIC_EXPORT_INTERVAL: "500",
        OTEL_LOGS_EXPORT_INTERVAL: "500",
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${server.address().port}`,
        ANTHROPIC_API_KEY: "local-test-only",
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
        DISABLE_AUTOUPDATER: "1",
        NO_PROXY: "127.0.0.1",
      });
      const args = [
        "--bare",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--mcp-config",
        mcp(server.address().port),
        "--tools",
        "Read",
        "--allowedTools",
        "Read,mcp__proof__ping",
        "--model",
        "sonnet",
        "-p",
        "Run the local read and ping checks.",
      ];
      const child = spawn(
        wrapped ? process.execPath : locate(),
        wrapped ? [bundle, "claude", ...args] : args,
        { cwd: work, env, timeout: 35000, stdio: ["ignore", "pipe", "pipe"] },
      );
      let output = "";
      child.stdout.on("data", (d) => {
        output += d;
      });
      child.stderr.resume();
      const code = await new Promise((ok, fail) => {
        child.on("close", ok);
        child.on("error", fail);
      });
      const result = {
        wrapped,
        code,
        calls,
        read,
        tool,
        profile,
        nativeExports,
        mcpExports,
        response: output.includes("TB_RESPONSE_OK"),
      };
      console.log(JSON.stringify(result));
      assert.equal(code, 0);
      assert.ok(result.response && read && tool);
      assert.equal(profile, wrapped);
      assert.equal(mcpExports, wrapped ? 0 : 1);
      if (wrapped) assert.equal(nativeExports, 0);
      else assert.ok(nativeExports > 0);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
  try {
    await run(false);
    await run(true);
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
}
module.exports = { proof };
