// Keep SDK types and local context helpers intact. Suppress optional exporters only.
const cache = new WeakMap();
function localSdk(name, api) {
  if (!["@sentry/node", "@sentry/electron/main", "@opentelemetry/sdk-node"].includes(name))
    return api;
  if (cache.has(api)) return cache.get(api);
  const local = { ...api };
  if (name === "@opentelemetry/sdk-node") {
    if (api.NodeSDK)
      local.NodeSDK = class extends api.NodeSDK {
        start() {}
        async shutdown() {}
      };
  } else {
    local.init = () => undefined;
    for (const method of ["captureException", "captureMessage", "captureEvent"])
      local[method] = () => "";
    local.flush = local.close = async () => true;
  }
  cache.set(api, local);
  return local;
}
module.exports = { localSdk };
