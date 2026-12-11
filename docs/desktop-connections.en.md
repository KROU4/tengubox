# Claude Desktop connections

[Русский](desktop-connections.md) · English

In v0.2.0 Claude Desktop connected directly to external addresses while a local proxy was running. The v0.3.0 experiment covers Windows strict mode separately. The purpose of the encrypted traffic is unknown, so the captures cannot establish whether telemetry was sent. [Methods and observations](evidence/desktop-traffic.md)

## Windows strict · v0.3.0

In three signed-out launches of Desktop 19.9903.1 the client connected to the local proxy. Direct external TCP connections appeared in samples before installation and after removal. None appeared in the three protected runs. The table totals CONNECT requests across these three runs.

| Host | CONNECT | Result |
|---|---:|---|
| `assets-proxy.anthropic.com:443` | 59 | Denied |
| `browser-intake-us5-datadoghq.com:443` | 9 | Denied |
| `claude.ai:443` | 6 | Tunnel opened |
| `js.hcaptcha.com:443` | 3 | Denied |
| `s-cdn.anthropic.com:443` | 3 | Denied |

These samples do not cover Desktop UDP traffic or TLS contents. Blocking resources may break sign-in. [Measurements and limits](evidence/strict-windows.md)

## Windows 11 x64 · v0.2.0

In the 90 seconds after launching Claude Desktop 6.28899.6 through TenguBox v0.2.0, the socket monitor recorded 15 unique external TCP connections in the `ESTABLISHED` state. The monitor recorded no connections to the local proxy port, and the proxy log recorded no events.

| External address | Connections |
|---|---:|
| `104.18.12.205:443` | 6 |
| `104.19.230.21:443` | 1 |
| `160.79.104.10:443` | 7 |
| `34.54.194.141:443` | 1 |

In a separate series on an interim TenguBox build, both Desktop versions, 6.28899.6 and 19.9903.1, also showed 15 external TCP connections in the first 90 seconds of each direct and launcher run. [Windows series](evidence/desktop-traffic.md#windows-11-x64)

## macOS arm64

The capture showed direct TCP and UDP packets to external port 443 from Claude Desktop 19.9903.0 and 19.9903.1 when launched through TenguBox v0.2.0. Both versions used TCP for `104.18.12.205` and `104.18.13.205`, and both TCP and UDP for `160.79.104.10` and `34.54.194.141`. Version 19.9903.0 also used UDP for `104.19.230.21`, and both TCP and UDP for `35.190.46.17`. Version 19.9903.1 also used UDP for `104.19.229.21`. [Addresses and counts](evidence/desktop/summary.json)

The DNS capture for both launcher runs showed queries for `claude.ai`, `api.anthropic.com`, `assets-proxy.anthropic.com`, `s-cdn.anthropic.com`, `js.hcaptcha.com`, `api.hcaptcha.com`, `newassets.hcaptcha.com` and subdomains grouped as `*.w.hcaptcha.com`. These observations cannot link the names to specific connections or reveal request contents.

## Test with your account

If you have a Claude account, you can help by opening a pull request with a sanitized test report. Launch Desktop through TenguBox, sign in through Claude’s usual flow and try 3–5 turns in one chat using generic prompts. The published captures did not test sign-in or model responses.

Report your OS, both versions, launch mode, whether sign-in worked, how many turns returned a response out of those attempted, and where any error occurred. Keep credentials, sign-in links or codes, tokens, cookies, account or device IDs, raw logs or captures, and chat contents out of the PR. [Contribution guide](../CONTRIBUTING.md#проверить-desktop-с-аккаунтом)
