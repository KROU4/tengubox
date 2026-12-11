![TenguBox, a red tengu mask emerging from a black box](docs/assets/tengubox.webp)

<p align="center">
  <a href="https://github.com/KROU4/tengubox/actions/workflows/test.yml"><img alt="CI" src="https://github.com/KROU4/tengubox/actions/workflows/test.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/KROU4/tengubox/releases/tag/v0.3.0"><img alt="v0.3.0 pre-release" src="https://img.shields.io/badge/v0.3.0-pre--release-b73d28"></a>
  <a href="package.json"><img alt="Node.js 20+" src="https://img.shields.io/badge/Node.js-20%2B-294958"></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-294958"></a>
</p>

<p align="center">
  <a href="README.md">Русский</a> · <b>English</b> · <a href="#install">Install</a> · <a href="docs/evidence/README.md">Evidence</a> · <a href="docs/platform-matrix.md">Platforms</a> · <a href="CHANGELOG.md">Changelog</a>
</p>

**TenguBox** launches Claude Code and Claude Desktop with privacy settings, filters selected telemetry in compatible Node.js children and lets you test local routing. It leaves signed Desktop archives intact. This is an independent project with no affiliation to Anthropic.

> [!IMPORTANT]
> **In default mode Desktop has connected directly even with a running proxy.** Encrypted request bodies, OAuth and live model responses remain unverified.

[Observed Desktop connections](docs/desktop-connections.en.md) · [Windows observations](docs/evidence/strict-windows.md) · [Open to pull requests](docs/desktop-connections.en.md#test-with-your-account)

**We welcome code changes and test reports.** If you have a Claude account, please share a sanitized sign-in result and the number of replies across 3–5 turns. Keep credentials, sign-in links, raw logs and chat text private.

## Observations

| Scenario | Result |
|---|---|
| [Local CLI test](docs/evidence/README.md#проверка-v010) | Each of two versions sent 4 OTLP exports before wrapping and 0 after. A local server simulated model responses |
| [Windows strict · v0.3.0](docs/evidence/strict-windows.md) | Across three short launches of Desktop 19.9903.1 the proxy opened 6 tunnels to claude.ai and denied 74 requests to four other hosts. No direct external TCP connections appeared in the samples |
| [Signed-out Desktop · v0.2.0](docs/evidence/desktop-traffic.md) | Both Windows versions established 15 external TCP connections in the first 90 seconds with and without TenguBox |
| [macOS upgrades](docs/evidence/desktop-update.md) | State persisted through two successive signed package replacements. Both versions opened a window |
| [System hosts](docs/evidence/platform-hosts.md) | Two cycles on Windows and macOS returned the file to its original SHA-256 |

## Install

Requires Node.js 20+ and a separately installed client. Review the [PowerShell](scripts/install.ps1) or [shell](scripts/install.sh) installer before running remote code. It checks the bundle against the release SHA-256 manifest and installs under ~/.tengubox/bin.

**Windows PowerShell**

```powershell
Invoke-Expression (Invoke-RestMethod https://raw.githubusercontent.com/KROU4/tengubox/v0.3.0/scripts/install.ps1)
```

**macOS zsh and Linux bash**

```sh
curl -fsSL https://raw.githubusercontent.com/KROU4/tengubox/v0.3.0/scripts/install.sh | sh && export PATH="$HOME/.tengubox/bin:$PATH"
```

PATH changes last for this terminal only. In future shells use the full path or add ~/.tengubox/bin to PATH. On Windows run `$env:Path = "$HOME\.tengubox\bin;$env:Path"`.

## Use

```text
tengubox --version
tengubox doctor
tengubox verify
tengubox claude --version
tengubox claude
tengubox desktop
tengubox verify --cli --online
```

Quit Desktop completely before launching it. Set TENGUBOX_DESKTOP to the executable if needed. Linux requires a compatible installation. The regular updater remains available. Run `tengubox claude update` or update through the official client, then relaunch. Reinstall using the new tag to upgrade TenguBox itself.

- `doctor` shows hashes, detected settings, rule matches and the last launch. Versioned rules target the launch environment. The signed app archive stays intact. Unsupported versions skip unmatched rules.
- `verify` replays requests over loopback. `--online` adds DNS checks for intake and TLS handshakes for working hosts. An unclear result does not prove blocking. Exit code 0 covers the local routing assertions only.
- `--cli` starts the actual CLI twice with a temporary local configuration and simulated Messages responses. The baseline intentionally enables local OTLP. CLI 2.1.328 and 2.1.346 each sent four exports plus one MCP test event before wrapping and zero after. File reads and MCP calls worked in all four runs. Account login and live inference were not verified.
- `sink 4318` starts a loopback HTTP receiver returning 204. Point test clients at it explicitly. Stop with Ctrl+C.
- `clean` previews files older than TENGUBOX_RETENTION_DAYS (default 30) under ~/.claude. **clean --apply permanently deletes matching files, including session history.** Back up wanted sessions and quit clients first.
- Node preload covers inherited fetch, HTTP(S) and selected CommonJS SDK calls. Native transports, custom DNS, redirects and remote MCP servers can bypass it. Feature flag opt-out can disable Remote Control. Shared API hosts are kept accessible.

## Experimental strict mode for Windows

Disabled by default. Run `tengubox strict status` first. All Windows Firewall profiles must be enabled and allow local rules. Close Desktop including its tray process. Read the [Windows observations](docs/evidence/strict-windows.md) before enabling. **The firewall rules affect every user of this computer. Only the launched process and its children inherit the proxy settings. Desktop may lose connectivity.**

From an elevated PowerShell under the same account, run `& "$HOME\.tengubox\bin\tengubox.cmd" strict enable`. Launch `tengubox desktop --strict` from a regular terminal and leave the terminal open. Ordinary `tengubox desktop` also respects an existing registration. Repeat enable after a path change. Direct launches outside TenguBox skip the launch checks. The rules only cover registered executable paths.

To roll back, quit Desktop and run `& "$HOME\.tengubox\bin\tengubox.cmd" strict disable` in the same elevated shell. Verify that `tengubox strict status` reports `enabled: false`.

## Default Desktop proxy and verification limits

`tengubox desktop` starts a loopback proxy and stays in the foreground. If a proxy is already set in the environment, the launcher keeps it and warns that its own filter is inactive. An explicit `TENGUBOX_DESKTOP_PROXY=auto` overrides the inherited proxy. Its HTTP_PROXY and HTTPS_PROXY values apply to the child process. Set `TENGUBOX_DESKTOP_PROXY=off` to retain inherited proxy settings or use `http://127.0.0.1:8080` with `tengubox proxy 8080`. Set `TENGUBOX_PROXY_LOG=1` for built-in proxy events. The standalone command logs hostnames and byte counts.

HTTP receives a local 204. HTTPS CONNECT is limited to api.anthropic.com, claude.ai and console.anthropic.com on port 443. Other tunnels receive 403 before TLS. The proxy cannot limit claude.ai to OAuth paths. Resources and updates can fail. The optional [mitmdump addon](packages/netguard/desktop_sink.py) returned 204 in an isolated HTTPS test. The installer leaves system settings and trusted certificates unchanged.

**Zero telemetry remains unverified.** [Desktop observations](docs/evidence/desktop-traffic.md) include direct traffic. Encrypted bodies and device fields remain unknown. Windows observations cover TCP socket states only. The macOS runs use process-filtered tcpdump. No signed-in account was available for [OAuth, live responses](docs/evidence/cli-traffic.md), projects or tools. [Two in-place upgrades](docs/evidence/desktop-update.md) used official macOS packages. Neither the built-in downloader nor a Windows MSIX upgrade was exercised. See the [platform matrix](docs/platform-matrix.md).

## System filter and uninstall

Optional `tengubox hosts add` applies exact hostnames system-wide and may affect other applications. Use an elevated Windows terminal or the following commands on macOS and Linux. The second command removes the marked block.

```sh
sudo "$(command -v node)" "$HOME/.tengubox/bin/tengubox.cjs" hosts add
sudo "$(command -v node)" "$HOME/.tengubox/bin/tengubox.cjs" hosts remove
```

Run `tengubox uninstall` as the installing user after removing any privileged block. Restart clients to clear inherited settings. The legacy Windows GUI has separate rollback via `python tengubox.py restore`. To build and test from source use `npm ci` and `npm run check` with Python 3.12 installed. The release only needs Node.

[Contributing](CONTRIBUTING.md) · [Report an issue](https://github.com/KROU4/tengubox/issues/new/choose) · [MIT](LICENSE)
