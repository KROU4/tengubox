$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or
    $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:GITHUB_WORKFLOW -cne 'Windows strict acceptance' -or $env:GITHUB_JOB -cne 'strict' -or
    -not $env:RUNNER_TEMP) {
    throw 'Run this script only in the Windows strict acceptance job on a GitHub-hosted VM.'
}

$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'The Windows strict acceptance job requires an elevated PowerShell process.'
}

$results = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP 'strict-windows-results')
$work = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString()))
$bundle = (Resolve-Path (Join-Path $PSScriptRoot '../dist/tengubox.cjs')).Path
$node = (Get-Command node.exe).Source
$installation = Join-Path (& $node -p "require('node:os').homedir()") '.tengubox'
$hostsFile = Join-Path $env:SystemRoot 'System32/drivers/etc/hosts'
$policyKey = 'HKLM:\SOFTWARE\Policies\Claude'
$markerKey = 'HKLM:\SOFTWARE\TenguBox'
$proxyPort = 17843
$proxy = "http://127.0.0.1:$proxyPort"
$allowedDesktopHosts = @(Get-Content -Raw (Join-Path $PSScriptRoot '../packages/netguard/desktop-hosts.json') | ConvertFrom-Json)
$env:TENGUBOX_PROXY_LOG = '1'
$report = [ordered]@{
    source = 'https://downloads.claude.ai/releases/win32/x64/19.9903.1/Claude-f254c3e77c997354f53c20415f7be138de1bcb8e.msix'
    windowSession = [Diagnostics.Process]::GetCurrentProcess().SessionId
    userInteractive = [Environment]::UserInteractive
    phase = [ordered]@{}
}

function Save-Report {
    $report | ConvertTo-Json -Depth 12 | Set-Content (Join-Path $results.FullName 'observations.json')
}

function Invoke-TenguBox {
    $output = & $node $bundle @args 2>&1
    $exitCode = $LASTEXITCODE
    ('> tengubox ' + ($args -join ' ')), $output | Add-Content (Join-Path $results.FullName 'commands.log')
    if ($exitCode -ne 0) { throw "tengubox $args exited with code $exitCode." }
}

function Get-PolicyValue {
    (Get-ItemProperty $policyKey -Name egressProxyUrl -ErrorAction SilentlyContinue).egressProxyUrl
}

function Get-StrictState {
    $rules = @(Get-NetFirewallRule -PolicyStore ActiveStore -Name 'TenguBox.Strict.*' -ErrorAction SilentlyContinue)
    $strictValue = (Get-ItemProperty $markerKey -Name Strict -ErrorAction SilentlyContinue).Strict
    [ordered]@{
        marker = $null -ne $strictValue
        registeredPrograms = if ($null -ne $strictValue) { @(($strictValue | ConvertFrom-Json).Programs) } else { @() }
        egressProxyUrl = Get-PolicyValue
        rules = @($rules | ForEach-Object {
            $application = $_ | Get-NetFirewallApplicationFilter
            $address = $_ | Get-NetFirewallAddressFilter
            $port = $_ | Get-NetFirewallPortFilter
            [ordered]@{
                name = $_.Name
                enabled = [string]$_.Enabled
                direction = [string]$_.Direction
                action = [string]$_.Action
                profile = [string]$_.Profile
                program = $application.Program
                remoteAddress = $address.RemoteAddress
                protocol = $port.Protocol
            }
        })
    }
}

function Get-OtherFirewallRules {
    Get-NetFirewallRule -PolicyStore PersistentStore |
        Where-Object Name -NotLike 'TenguBox.Strict.*' | Sort-Object Name |
        Select-Object Name, DisplayName, Enabled, Direction, Action, Profile
}

function Compare-OtherFirewallRules($before, $after) {
    Compare-Object @($before) @($after) -Property Name, DisplayName, Enabled, Direction, Action, Profile
}

function Assert-OtherFirewallRules {
    $changes = @(Compare-OtherFirewallRules $otherRulesBefore @(Get-OtherFirewallRules))
    if ($changes.Count -gt 0) {
        $report.otherRuleChanges = @($changes | ForEach-Object {
            [ordered]@{
                name = $_.Name -replace '(?i)([a-z]:[\\/]|\\\\).*$', '<path>'
                direction = [string]$_.Direction
                side = $_.SideIndicator
            }
        })
        throw 'Non-TenguBox persistent firewall rules changed.'
    }
}

function Assert-Rollback($state) {
    if ($state.rules.Count -ne 0 -or $state.marker -or $null -ne $state.egressProxyUrl) {
        throw 'Strict firewall rules, marker and Claude egress policy must be absent after rollback.'
    }
    Assert-OtherFirewallRules
}

function Assert-ProtectedPaths($state, [string[]]$paths) {
    if (-not $state.marker -or $null -ne $state.egressProxyUrl -or
        $state.rules.Count -ne $paths.Count -or
        (Compare-Object @($paths) @($state.rules.program)) -or
        (Compare-Object @($paths) @($state.registeredPrograms)) -or
        ($state.rules | Where-Object {
            $_.action -ne 'Block' -or $_.direction -ne 'Outbound' -or
            $_.enabled -ne 'True' -or $_.profile -ne 'Any' -or
            [string]$_.remoteAddress -ne 'Any' -or $_.protocol -ne 'Any'
        })) {
        throw 'Strict must leave the Claude egress policy absent, register exactly the expected Claude paths and protect each with an outbound block rule.'
    }
    Assert-OtherFirewallRules
}

function Invoke-FirewallControl {
    $probeExe = Join-Path $work.FullName 'firewall-probe.exe'
    $probeScript = Join-Path $work.FullName 'firewall-probe.cjs'
    Copy-Item -LiteralPath $node -Destination $probeExe
    # Keep the ordinary resolver and the destination address in memory for all phases.
    $dnsServer = & $node -p "require('node:dns').getServers().find(require('node:net').isIPv4) || ''"
    $apiAddress = & $node -e "require('node:dns').lookup('api.anthropic.com', 4, (error, ip) => console.log(error ? error.code : ip))"
    if (-not $dnsServer -or $apiAddress -notmatch '^\d{1,3}(\.\d{1,3}){3}$') {
        throw 'Could not resolve the external TCP endpoint or find an IPv4 system DNS resolver.'
    }

    @'
const net = require("node:net");
const dgram = require("node:dgram");
const crypto = require("node:crypto");
const [apiAddress, dnsServer, loopbackPort] = process.argv.slice(2);

function tcp(address, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: address, port });
    const finish = (code) => {
      socket.destroy();
      resolve({ connected: code === null, code });
    };
    socket.setTimeout(3000, () => finish("ETIMEDOUT"));
    socket.once("error", (error) => finish(error.code));
    socket.once("connect", () => finish(null));
  });
}

function udpDns() {
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    const id = crypto.randomInt(65536);
    const header = Buffer.alloc(12);
    header.writeUInt16BE(id);
    header.writeUInt16BE(0x0100, 2);
    header.writeUInt16BE(1, 4);
    const labels = "api.anthropic.com".split(".").map((label) =>
      Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]),
    );
    const question = Buffer.concat([header, ...labels, Buffer.from([0, 0, 1, 0, 1])]);
    let finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.close();
      resolve({ connected: code === null, code });
    };
    const timer = setTimeout(() => finish("ETIMEDOUT"), 3000);
    socket.once("error", (error) => finish(error.code));
    socket.on("message", (response) => {
      if (response.length < 12 || response.readUInt16BE() !== id) return;
      const flags = response.readUInt16BE(2);
      if (!(flags & 0x8000)) return;
      const rcode = flags & 0x000f;
      if (rcode) finish(`DNS_RCODE_${rcode}`);
      else if (flags & 0x0200) finish("DNS_TRUNCATED");
      else finish(response.readUInt16BE(6) > 0 ? null : "DNS_NO_ANSWER");
    });
    socket.connect(53, dnsServer, () => {
      socket.send(question, (error) => { if (error) finish(error.code); });
    });
  });
}

Promise.all([tcp(apiAddress, 443), udpDns(), tcp("127.0.0.1", Number(loopbackPort))])
  .then(([tcpExternal, udpResolver, tcpLoopback]) => {
    console.log(JSON.stringify({ tcpExternal, udpResolver, tcpLoopback }));
  })
  .catch(() => { process.exitCode = 1; });
'@ | Set-Content -LiteralPath $probeScript

    function Invoke-Probe {
        $output = & $probeExe $probeScript $apiAddress $dnsServer $loopbackPort 2>$null
        if ($LASTEXITCODE -ne 0) { throw "The firewall control process exited with code $LASTEXITCODE." }
        $output | ConvertFrom-Json
    }

    $name = 'TenguBox.Acceptance.' + [guid]::NewGuid().ToString()
    $control = $report.firewallControl = [ordered]@{}
    $loopback = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $loopback.Start()
    $loopbackPort = $loopback.LocalEndpoint.Port
    try {
        $control.before = Invoke-Probe
        try {
            New-NetFirewallRule -Name $name -DisplayName 'TenguBox acceptance temporary network control' `
                -PolicyStore PersistentStore -Direction Outbound -Action Block -Profile Any -Enabled True `
                -Protocol Any -Program $probeExe | Out-Null
            $control.activeRule = @(Get-NetFirewallRule -Name "$name*" -PolicyStore ActiveStore |
                Where-Object Name -eq $name).Count -eq 1
            $control.blocked = Invoke-Probe
        } finally {
            $testRule = Get-NetFirewallRule -Name "$name*" -PolicyStore PersistentStore | Where-Object Name -eq $name
            if ($testRule) { $testRule | Remove-NetFirewallRule }
        }
        $control.ruleRemoved = @(Get-NetFirewallRule -Name "$name*" -PolicyStore ActiveStore |
            Where-Object Name -eq $name).Count -eq 0
        $control.after = Invoke-Probe
    } finally { $loopback.Stop() }

    if (-not $control.activeRule -or -not $control.ruleRemoved -or
        -not $control.before.tcpExternal.connected -or -not $control.before.udpResolver.connected -or
        -not $control.before.tcpLoopback.connected -or -not $control.after.tcpExternal.connected -or
        -not $control.after.udpResolver.connected -or -not $control.after.tcpLoopback.connected -or
        $control.blocked.tcpExternal.connected -or $control.blocked.udpResolver.connected -or
        $control.blocked.udpResolver.code -like 'DNS_*' -or
        -not $control.blocked.tcpLoopback.connected) {
        throw 'The Windows Firewall control did not match the expected external and loopback connectivity.'
    }
}

function Confirm-Signature([string]$path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $path
    $name = $signature.SignerCertificate?.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    if ($signature.Status -ne 'Valid' -or $name -notmatch '^Anthropic,? PBC$') {
        throw "Expected a valid Anthropic signature for $path. Status $($signature.Status), signer $name."
    }
    [ordered]@{ subject = $signature.SignerCertificate.Subject; thumbprint = $signature.SignerCertificate.Thumbprint }
}

function Update-ClientTree($rootProcess, [bool]$viaLauncher, $clientIds) {
    $processes = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, ExecutablePath)
    foreach ($process in $processes) {
        if ($process.ExecutablePath -ieq $env:TENGUBOX_DESKTOP -and
            ($process.ProcessId -eq $rootProcess.Id -or $process.ParentProcessId -eq $rootProcess.Id)) {
            [void]$clientIds.Add([int]$process.ProcessId)
        }
    }
    if (-not $viaLauncher) { [void]$clientIds.Add($rootProcess.Id) }
    do {
        $count = $clientIds.Count
        foreach ($process in $processes) {
            if ($clientIds.Contains([int]$process.ParentProcessId)) { [void]$clientIds.Add([int]$process.ProcessId) }
        }
    } while ($count -ne $clientIds.Count)
    $processes | Where-Object { $clientIds.Contains([int]$_.ProcessId) }
}

function Stop-ClientTree($clientIds) {
    # Rebuild the live tree from known Desktop executables, not stale recorded PIDs.
    $snapshot = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, ExecutablePath, CreationDate)
    $confirmed = [Collections.Generic.HashSet[int]]::new()
    $ordered = [Collections.Generic.List[object]]::new()
    foreach ($process in $snapshot) {
        if ($clientIds.Contains([int]$process.ProcessId) -and $process.ExecutablePath -ieq $env:TENGUBOX_DESKTOP) {
            [void]$confirmed.Add([int]$process.ProcessId)
            $ordered.Add($process)
        }
    }
    do {
        $count = $confirmed.Count
        foreach ($process in $snapshot) {
            if ($confirmed.Contains([int]$process.ParentProcessId) -and $confirmed.Add([int]$process.ProcessId)) {
                $ordered.Add($process)
            }
        }
    } while ($confirmed.Count -ne $count)
    $ordered.Reverse()
    foreach ($item in $ordered) {
        $process = $null
        try {
            try { $process = [Diagnostics.Process]::GetProcessById([int]$item.ProcessId) }
            catch [ArgumentException] { continue }
            try {
                # Avoid acting on a different process if Windows reused the PID after the snapshot.
                if ($process.HasExited) { continue }
                if (-not $item.CreationDate -or
                    [Math]::Abs(($process.StartTime.ToUniversalTime() - $item.CreationDate.ToUniversalTime()).TotalSeconds) -ge 1) {
                    throw "Could not confirm process identity for PID $($item.ProcessId)."
                }
                $process.Kill()
                if (-not $process.WaitForExit(4000)) { throw "Client process $($item.ProcessId) did not exit within four seconds." }
            } catch {
                if (-not $process.HasExited) { throw }
            }
        } finally { if ($process) { $process.Dispose() } }
    }
}

function Invoke-Canary {
    Add-Type -AssemblyName System.Net.Http
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.Proxy = [Net.WebProxy]::new($proxy)
    $handler.AllowAutoRedirect = $false
    $httpClient = [Net.Http.HttpClient]::new($handler)
    $httpClient.Timeout = [TimeSpan]::FromSeconds(5)
    $content = [Net.Http.StringContent]::new('strict-windows-canary')
    try {
        $response = $httpClient.PostAsync('http://canary.invalid', $content).GetAwaiter().GetResult()
        try { [int]$response.StatusCode } finally { $response.Dispose() }
    } finally {
        $content.Dispose()
        $httpClient.Dispose()
    }
}

function Read-ProxyLog($path) {
    if (-not (Test-Path $path)) { return }
    Get-Content $path | ForEach-Object {
        if (-not $_.StartsWith('{')) { return }
        try { $event = $_ | ConvertFrom-Json } catch { return }
        if ($event.host -match '^[a-zA-Z0-9.-]+$' -and $event.method -match '^[A-Za-z]+$' -and
            $event.action -match '^[a-zA-Z-]+$') {
            if ($event.host -match '\.w\.hcaptcha\.com$') { $event.host = '*.w.hcaptcha.com' }
            [ordered]@{ host = $event.host; method = $event.method; action = $event.action; bytes = $event.bytes }
        }
    }
}

function Observe-Desktop([string]$name, [string[]]$command = @(), [switch]$strict, [string]$failurePattern) {
    $profile = New-Item -ItemType Directory -Path (Join-Path $work.FullName $name)
    $profileArg = '--user-data-dir="' + (Join-Path $profile.FullName 'electron') + '"'
    $profileEnvironment = @{
        APPDATA = (New-Item -ItemType Directory -Path (Join-Path $profile.FullName 'roaming')).FullName
        LOCALAPPDATA = (New-Item -ItemType Directory -Path (Join-Path $profile.FullName 'local')).FullName
    }
    $stdout = Join-Path $work.FullName "$name.out"
    $stderr = Join-Path $work.FullName "$name.err"
    $clientIds = [Collections.Generic.HashSet[int]]::new()
    $viaLauncher = $command.Count -gt 0
    $row = $report.phase[$name] = [ordered]@{
        clients = @(); samples = @(); windowObserved = $false; directTcpObserved = $false
        listenerObserved = $false; canaryStatus = $null; launcherExitCode = $null
        desktopConnectEvents = 0; desktopConnectHosts = @(); asarSha256 = $null
    }
    if ($viaLauncher) {
        $launch = Start-Process $node -ArgumentList (@('"' + $bundle + '"') + $command + $profileArg) `
            -Environment $profileEnvironment -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
    } else {
        $launch = Start-Process $env:TENGUBOX_DESKTOP -ArgumentList $profileArg -Environment $profileEnvironment -PassThru
    }
    try {
        $watch = [Diagnostics.Stopwatch]::StartNew()
        while ($watch.Elapsed.TotalSeconds -lt 24) {
            $clients = @(Update-ClientTree $launch $viaLauncher $clientIds)
            $ids = @($clients | ForEach-Object { [int]$_.ProcessId })
            $connections = @()
            if ($ids.Count -gt 0) {
                $connections = @(Get-NetTCPConnection -OwningProcess $ids -ErrorAction SilentlyContinue -ErrorVariable tcpErrors |
                    Where-Object { $_.RemotePort -gt 0 })
                $unexpected = @($tcpErrors | Where-Object FullyQualifiedErrorId -NotLike 'CmdletizationQuery_NotFound_OwningProcess,*')
                if ($unexpected.Count -gt 0) { throw $unexpected[0] }
                foreach ($id in $ids) {
                    $process = Get-Process -Id $id -ErrorAction SilentlyContinue
                    if ($process.MainWindowHandle -ne 0 -and $process.MainWindowHandle) { $row.windowObserved = $true }
                }
            }
            $direct = @($connections | Where-Object {
                $address = [Net.IPAddress]::Parse($_.RemoteAddress)
                if ($address.IsIPv4MappedToIPv6) { $address = $address.MapToIPv4() }
                -not [Net.IPAddress]::IsLoopback($address)
            })
            $connected = @($direct | Where-Object State -In @('Established', 'FinWait1', 'FinWait2', 'CloseWait', 'Closing', 'LastAck', 'TimeWait'))
            $row.directTcpObserved = $row.directTcpObserved -or $connected.Count -gt 0
            $toProxy = @($connections | Where-Object { $_.RemoteAddress -eq '127.0.0.1' -and $_.RemotePort -eq $proxyPort })
            $row.samples += [ordered]@{
                elapsedMs = $watch.ElapsedMilliseconds; clientPids = $ids
                connectedDirectTcp = $connected.Count; directStates = @($direct.State | Sort-Object -Unique)
                loopbackProxyTcp = $toProxy.Count
            }
            if ($strict -and -not $failurePattern -and -not $row.listenerObserved) {
                $row.listenerObserved = [bool](Get-NetTCPConnection -OwningProcess $launch.Id -LocalAddress '127.0.0.1' `
                    -LocalPort $proxyPort -State Listen -ErrorAction SilentlyContinue)
                if ($row.listenerObserved) { $row.canaryStatus = Invoke-Canary }
            }
            if ($launch.HasExited -and $ids.Count -eq 0) { break }
            Start-Sleep -Milliseconds 300
        }
        if ($viaLauncher -and $launch.HasExited) { $row.launcherExitCode = $launch.ExitCode }
    } finally {
        [void](Update-ClientTree $launch $viaLauncher $clientIds)
        $row.clients = @($clientIds | Sort-Object)
        Stop-ClientTree $clientIds
        if ($viaLauncher -and -not $launch.WaitForExit(3000)) { Stop-Process -Id $launch.Id -ErrorAction SilentlyContinue }
        if (Test-Path $stderr) {
            Get-Content $stderr | Set-Content (Join-Path $results.FullName "$name-launcher.log")
        }
        $events = @(Read-ProxyLog $stdout)
        $events | ForEach-Object { $_ | ConvertTo-Json -Compress } | Set-Content (Join-Path $results.FullName "$name-proxy.jsonl")
        $canary = @($events | Where-Object { $_.host -eq 'canary.invalid' -and $_.method -eq 'POST' })
        $connections = @($events | Where-Object { $_.method -eq 'CONNECT' })
        $row.canaryEvents = $canary
        $row.desktopConnectEvents = $connections.Count
        $row.openedTunnels = @($connections | Where-Object action -eq 'tunnel').Count
        $row.deniedTunnels = @($connections | Where-Object action -eq 'denied').Count
        $row.allowedTunnelsWithBytes = @($connections | Where-Object {
            $_.action -eq 'closed' -and $_.host -in $allowedDesktopHosts -and $_.bytes -gt 0
        }).Count
        $row.clientToProxy = [bool]($row.samples | Where-Object loopbackProxyTcp -GT 0)
        $row.desktopConnectHosts = @($connections | ForEach-Object { $_.host } | Sort-Object -Unique)
        $row.asarSha256 = (Get-FileHash $asar).Hash
        Save-Report
    }
    if ($row.asarSha256 -ne $report.asarBeforeSha256) { throw "Claude ASAR changed during $name." }
    if ($failurePattern) {
        if ($null -eq $row.launcherExitCode -or $row.launcherExitCode -eq 0 -or $row.clients.Count -gt 0 -or
            -not (Select-String -LiteralPath $stderr -Pattern $failurePattern -Quiet)) {
            throw "The strict launcher did not refuse to start Claude for the expected reason during $name."
        }
    } else {
        if (-not ($row.samples | Where-Object { $_.clientPids.Count -gt 0 })) { throw "No Claude process observed during $name." }
        if (-not $strict -and -not $row.directTcpObserved) { throw "No direct TCP control observed during $name." }
        if ($strict -and (-not $row.listenerObserved -or $row.canaryStatus -ne 204 -or $canary.Count -eq 0 -or $row.directTcpObserved)) {
            throw "Strict observation failed during $name. See observations.json."
        }
    }
}

$profiles = @()
$restoreProfiles = @()
$installed = $false
try {
    $report.firewallBefore = Get-StrictState
    $otherRulesBefore = @(Get-OtherFirewallRules)
    $report.hostsBeforeSha256 = (Get-FileHash $hostsFile).Hash
    Assert-Rollback $report.firewallBefore
    if (Test-Path $installation) { throw 'TenguBox is already present on the runner.' }

    $profiles = @(Get-NetFirewallProfile | Select-Object Name, Enabled)
    $report.profilesBefore = $profiles
    foreach ($profile in $profiles | Where-Object Enabled -NE True) {
        $restoreProfiles += $profile
        Set-NetFirewallProfile -Profile $profile.Name -Enabled True
    }
    $report.profilesDuring = @(Get-NetFirewallProfile -PolicyStore ActiveStore | Select-Object Name, Enabled)
    if ($report.profilesDuring | Where-Object Enabled -NE True) { throw 'The active firewall profiles must be enabled.' }
    Invoke-FirewallControl

    $msix = Join-Path $work.FullName 'Claude.msix'
    $client = Join-Path $work.FullName 'client'
    Invoke-WebRequest -Uri $report.source -OutFile $msix -TimeoutSec 120
    $report.msixSignature = Confirm-Signature $msix
    [IO.Compression.ZipFile]::ExtractToDirectory($msix, $client)
    $env:TENGUBOX_DESKTOP = Join-Path $client 'app\Claude.exe'
    $asar = Join-Path $client 'app\resources\app.asar'
    $originalExe = $env:TENGUBOX_DESKTOP
    $originalAsar = $asar
    $report.exeSignature = Confirm-Signature $env:TENGUBOX_DESKTOP
    $report.asarBeforeSha256 = (Get-FileHash $asar).Hash
    $otherRulesBeforeDesktop = @(Get-OtherFirewallRules)
    Observe-Desktop 'before'
    $otherRulesBefore = @(Get-OtherFirewallRules)
    $beforeChanges = @(Compare-OtherFirewallRules $otherRulesBeforeDesktop $otherRulesBefore)
    $report.otherRulesAtColdStart = [ordered]@{
        before = $otherRulesBeforeDesktop.Count
        after = $otherRulesBefore.Count
        added = @($beforeChanges | Where-Object SideIndicator -eq '=>').Count
        removed = @($beforeChanges | Where-Object SideIndicator -eq '<=').Count
    }

    $installed = $true
    Invoke-TenguBox install
    Invoke-TenguBox strict enable
    Invoke-TenguBox strict status
    $report.firewallEnabled = Get-StrictState
    Assert-ProtectedPaths $report.firewallEnabled @($originalExe)
    Observe-Desktop 'explicit-strict' -command @('desktop', '--strict') -strict
    Observe-Desktop 'enabled-default' -command @('desktop') -strict

    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $proxyPort)
    $listener.Start()
    try { Observe-Desktop 'occupied-port' -command @('desktop', '--strict') -failurePattern 'EADDRINUSE' }
    finally { $listener.Stop() }

    $relocated = New-Item -ItemType Directory -Path (Join-Path $work.FullName 'client-relocated')
    Copy-Item -LiteralPath (Join-Path $client 'app') -Destination $relocated.FullName -Recurse
    $env:TENGUBOX_DESKTOP = Join-Path $relocated.FullName 'app\Claude.exe'
    $relocatedExe = $env:TENGUBOX_DESKTOP
    $asar = Join-Path $relocated.FullName 'app\resources\app.asar'
    $report.relocatedExeSignature = Confirm-Signature $relocatedExe
    $report.relocatedAsarBeforeSha256 = (Get-FileHash $asar).Hash
    if ($report.relocatedAsarBeforeSha256 -cne $report.asarBeforeSha256) { throw 'The relocated Claude ASAR differs from the original.' }
    Observe-Desktop 'unregistered-path' -command @('desktop') -failurePattern 'Strict mode has no rule for this Desktop version'
    $report.firewallBeforeRegisteringPath = Get-StrictState
    Assert-ProtectedPaths $report.firewallBeforeRegisteringPath @($originalExe)

    Invoke-TenguBox strict enable
    Invoke-TenguBox strict status
    $report.firewallBothPaths = Get-StrictState
    Assert-ProtectedPaths $report.firewallBothPaths @($originalExe, $relocatedExe)
    Observe-Desktop 'registered-path' -command @('desktop') -strict

    Invoke-TenguBox strict disable
    Invoke-TenguBox strict status
    $report.firewallDisabled = Get-StrictState
    Assert-Rollback $report.firewallDisabled
    Invoke-TenguBox strict enable
    $env:TENGUBOX_DESKTOP = $originalExe
    $asar = $originalAsar
    Invoke-TenguBox strict enable
    $report.firewallBeforeUninstall = Get-StrictState
    Assert-ProtectedPaths $report.firewallBeforeUninstall @($originalExe, $relocatedExe)
    Invoke-TenguBox uninstall
    $installed = $false
    $report.firewallUninstalled = Get-StrictState
    Assert-Rollback $report.firewallUninstalled
    if (Test-Path $installation) { throw 'Uninstall left the TenguBox installation directory.' }
    if ((Get-FileHash $hostsFile).Hash -cne $report.hostsBeforeSha256) { throw 'The hosts file changed.' }
    Observe-Desktop 'after-uninstall'
    foreach ($phase in 'explicit-strict','enabled-default','registered-path') {
        $row = $report.phase[$phase]
        if (!$row.clientToProxy -or !$row.openedTunnels -or !$row.allowedTunnelsWithBytes) {
            throw "Desktop did not demonstrate a proxy connection, an open tunnel and transferred bytes to an allowed host during $phase."
        }
    }
} catch {
    $report.error = $_.Exception.Message
    throw
} finally {
    try {
        if ($installed) {
            try { Invoke-TenguBox uninstall } catch {
                $report.uninstallError = $_.Exception.Message
                Invoke-TenguBox strict disable
            }
        }
        $report.firewallFinal = Get-StrictState
        $report.hostsFinalSha256 = (Get-FileHash $hostsFile).Hash
    } finally {
        try {
            foreach ($profile in $restoreProfiles) { Set-NetFirewallProfile -Profile $profile.Name -Enabled $profile.Enabled }
            $report.profilesFinal = @(Get-NetFirewallProfile | Select-Object Name, Enabled)
            if ($profiles.Count -gt 0 -and (Compare-Object $profiles $report.profilesFinal -Property Name, Enabled)) {
                throw 'The original Windows Firewall profile state was not restored.'
            }
        } finally { Save-Report }
    }
}
