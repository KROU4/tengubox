# v0.3.0 • Pre-release

- Added optional Windows Firewall restrictions for registered, signed Claude Desktop executables. The launcher checks the current path, firewall state and local proxy port before starting. An update that moves the executable requires registration again.
- Added a [Windows experiment](docs/evidence/strict-windows.md) with direct TCP controls, rollback and a separate TCP and UDP probe. No signed-in account was available.
- Published [Desktop destinations](docs/desktop-connections.en.md) and a [pull request guide](CONTRIBUTING.md) for fixes and sanitized account tests.
- Added a post-release installation check for Windows, Linux and macOS.

# v0.2.0 • Pre-release

- Desktop now starts a loopback proxy unless an upstream proxy is configured. An optional mitmdump addon handles HTTPS sink tests.
- Recorded process-filtered macOS packets and Windows TCP states. Direct connections were observed. Encrypted request bodies and zero telemetry remain unverified.
- Fixed a hosts rollback race that could leave four stale resolver entries on macOS.
- Recorded two consecutive in-place upgrades with signed macOS packages and two hosts install and removal cycles each on Windows and macOS.
- No live login or model response was available. See the [evidence](docs/evidence/README.md) and [platform matrix](docs/platform-matrix.md) before use.

# v0.1.0

- Launch Claude Code and Desktop with privacy settings and inspect matching rules with doctor.
- Verify loopback routing, native CLI OTLP export and MCP behavior. Manage optional hosts entries and preview local retention.
- Install one Node.js bundle on Windows, macOS or Linux. Includes the original Python GUI in the source archive.

Desktop archives remain signed and unchanged. Desktop shell traffic, authenticated operations and arbitrary plugins have incomplete coverage. See [evidence](docs/evidence/README.md).
