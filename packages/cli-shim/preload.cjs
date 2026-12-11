const { blocked } = require("../netguard/policy.cjs");
const Module = require("node:module");
const http = require("node:http");
const https = require("node:https");
function check(url) {
  if (blocked(url))
    throw Object.assign(Error("TenguBox: telemetry request blocked"), { code: "TENGUBOX_BLOCKED" });
}
function target(input, options, protocol) {
  const base = typeof input === "string" || input instanceof URL ? new URL(input) : null;
  const opts = base ? options : input;
  const host = opts?.hostname || opts?.host || base?.hostname || "localhost";
  const url = new URL(
    protocol +
      "//" +
      (host.includes(":") && !host.startsWith("[") && host.split(":").length > 2
        ? `[${host}]`
        : host),
  );
  url.pathname = (opts?.path || base?.pathname || "/").split("?")[0];
  return url;
}
function wrapFetch(fetch) {
  return async function (input, ...rest) {
    check(new URL(input?.url ?? input));
    return fetch.call(this, input, ...rest);
  };
}
function enable() {
  // Native Claude strips OTEL_* from the environment of local MCP servers.
  Object.assign(process.env, require("./index.cjs").profile);
  for (const [client, protocol] of [
    [http, "http:"],
    [https, "https:"],
  ]) {
    for (const name of ["request", "get"]) {
      const original = client[name];
      client[name] = function (...args) {
        check(target(args[0], args[1], protocol));
        return original.apply(this, args);
      };
    }
  }
  Module.syncBuiltinESMExports();
  globalThis.fetch = wrapFetch(globalThis.fetch);
  const load = Module._load;
  const seen = new WeakSet();
  Module._load = function (name, ...args) {
    const api = load.call(this, name, ...args);
    if (name === "undici" && !seen.has(api)) {
      seen.add(api);
      if (api.fetch) api.fetch = wrapFetch(api.fetch);
      const request = api.request;
      if (request)
        api.request = function (input, ...rest) {
          try {
            check(new URL(input));
          } catch (e) {
            if (e.code === "TENGUBOX_BLOCKED") {
              const cb = rest.at(-1);
              if (typeof cb === "function") return queueMicrotask(() => cb(e));
              return Promise.reject(e);
            }
          }
          return request.call(this, input, ...rest);
        };
    }
    return require("./sdk.cjs").localSdk(name, api);
  };
}
module.exports = { enable };
