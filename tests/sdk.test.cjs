const assert = require("node:assert/strict");
const test = require("node:test");
const { localSdk } = require("../packages/cli-shim/sdk.cjs");
test("SDK adapters leave unrelated modules and original exports untouched", async () => {
  const api = { init: () => 42, other: true };
  const sdk = localSdk("@sentry/node", api);
  assert.equal(sdk.init(), undefined);
  assert.equal(api.init(), 42);
  assert.equal(sdk.other, true);
  assert.equal(await sdk.flush(), true);
  assert.equal(sdk.captureMessage("sample"), "");
  assert.equal(localSdk("other", api), api);
  class NodeSDK {
    start() {
      throw Error("exported");
    }
  }
  const local = localSdk("@opentelemetry/sdk-node", { NodeSDK });
  const instance = new local.NodeSDK();
  instance.start();
  await instance.shutdown();
});
