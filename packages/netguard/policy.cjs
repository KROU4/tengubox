const domains = [
  "o1158394.ingest.us.sentry.io",
  "api.segment.io",
  "api.statsig.com",
  "statsig.anthropic.com",
  "http-intake.logs.us5.datadoghq.com",
  ...["", "ap1-", "ap2-", "us3-", "us5-"].map((region) => `browser-intake-${region}datadoghq.com`),
];
const allowed = [
  "api.anthropic.com",
  "claude.ai",
  "console.anthropic.com",
  "api.github.com",
  "storage.googleapis.com",
];
function blocked(url) {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (allowed.includes(host)) return false;
  return (
    domains.includes(host) ||
    /^(?:[a-z0-9-]+\.)*ingest(?:\.[a-z0-9-]+)?\.sentry\.io$/.test(host) ||
    /^browser-intake-[a-z0-9-]+\.datadoghq\.com$/.test(host) ||
    /^\/v1\/(logs|metrics|traces)\/?$/.test(url.pathname)
  );
}
module.exports = { blocked, domains, allowed };
