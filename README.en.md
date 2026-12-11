# TenguBox

[Русский](README.md) · [Release](https://github.com/KROU4/tengubox/releases/tag/v0.1.0) · [Evidence](docs/evidence/README.md) · [MIT](LICENSE)

An independent privacy launcher for Claude Code and Claude Desktop. It applies opt-out settings at launch and filters selected telemetry in Node children. It does not guarantee silence across Electron, native code, external plugins or remote servers. It is not affiliated with Anthropic.

## Install

Requires Node.js 20+ and a separately installed client. Review the [PowerShell](scripts/install.ps1) or [shell](scripts/install.sh) installer before running remote code. It checks the bundle against the release SHA-256 manifest and installs under ~/.tengubox/bin.

**Windows PowerShell**

```powershell
Invoke-Expression (Invoke-RestMethod https://raw.githubusercontent.com/KROU4/tengubox/v0.1.0/scripts/install.ps1)
```

**macOS zsh and Linux bash**

```sh
curl -fsSL https://raw.githubusercontent.com/KROU4/tengubox/v0.1.0/scripts/install.sh | sh && export PATH="$HOME/.tengubox/bin:$PATH"
```

PATH changes last for this terminal only. In future shells use the full path or add ~/.tengubox/bin to PATH. On Windows run `$env:Path = "$HOME\.tengubox\bin;$env:Path"`.

## Use

```text
tengubox claude --version
tengubox claude
tengubox desktop
tengubox doctor
tengubox verify --cli --online
```

Quit Desktop completely before launching it. Set TENGUBOX_DESKTOP to the executable if needed. Linux requires a compatible installation. The regular updater remains available. Run `tengubox claude update` or update through the official client, then relaunch. Reinstall using the new tag to upgrade TenguBox itself.

- `doctor` shows hashes, detected settings, rule matches and the last launch. Versioned rules target the launch environment. The signed app archive stays intact. Unsupported versions skip unmatched rules.
- `verify` replays requests over loopback. `--online` adds DNS checks for intake and TLS handshakes for working hosts. An unclear result does not prove blocking. Exit code 0 covers the local routing assertions only.
- `--cli` starts the actual CLI twice with a temporary local configuration and simulated Messages responses. The baseline intentionally enables local OTLP. CLI 2.1.328 and 2.1.346 each sent four exports plus one MCP test event before wrapping and zero after. File reads and MCP calls worked in all four runs. Account login and live inference were not verified.
- `sink 4318` starts a loopback HTTP receiver returning 204. Point test clients at it explicitly. Stop with Ctrl+C.
- `clean` previews files older than TENGUBOX_RETENTION_DAYS (default 30) under ~/.claude. **clean --apply permanently deletes matching files, including session history.** Back up wanted sessions and quit clients first.
- Node preload covers inherited fetch, HTTP(S) and selected CommonJS SDK calls. Native transports, custom DNS, redirects and remote MCP servers can bypass it. Feature flag opt-out can disable Remote Control. Shared API hosts are kept accessible.

## System filter and uninstall

Optional `tengubox hosts add` applies exact hostnames system-wide and may affect other applications. Use an elevated Windows terminal or the following commands on macOS and Linux. The second command removes the marked block.

```sh
sudo "$(command -v node)" "$HOME/.tengubox/bin/tengubox.cjs" hosts add
sudo "$(command -v node)" "$HOME/.tengubox/bin/tengubox.cjs" hosts remove
```

Run `tengubox uninstall` as the installing user after removing any privileged block. Restart clients to clear inherited settings. The legacy Windows GUI has separate rollback via `python tengubox.py restore`. To build and test from source use `npm ci` and `npm run check` with Python 3.12 installed. The release only needs Node.
