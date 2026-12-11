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
$markerKey = 'HKLM:\SOFTWARE\TenguBox\Strict'
$proxyPort = 17843
$proxy = "http://127.0.0.1:$proxyPort"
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
    [ordered]@{
        marker = Test-Path $markerKey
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
    @(Get-NetFirewallRule -PolicyStore PersistentStore |
        Where-Object Name -NotLike 'TenguBox.Strict.*' | Sort-Object Name |
        Select-Object Name, DisplayName, Enabled, Direction, Action, Profile | ConvertTo-Json -Compress)
}

function Assert-Rollback($state) {
    if ($state.rules.Count -ne 0 -or $state.marker -or $null -ne $state.egressProxyUrl) {
        throw 'Strict firewall rules, marker and Claude egress policy must be absent after rollback.'
    }
    if (((Get-OtherFirewallRules) -join '') -cne $otherRulesBefore) {
        throw 'Non-TenguBox persistent firewall rules changed.'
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
            [ordered]@{ host = $event.host; method = $event.method; action = $event.action; bytes = $event.bytes }
        }
    }
}

function Observe-Desktop([string]$name, [string[]]$command = @(), [switch]$strict, [switch]$occupiedPort) {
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
            if ($strict -and -not $occupiedPort -and -not $row.listenerObserved) {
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
        if ($clientIds.Count -gt 0) {
            Stop-Process -Id @($clientIds) -ErrorAction SilentlyContinue
            Wait-Process -Id @($clientIds) -Timeout 4 -ErrorAction SilentlyContinue
        }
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
        $row.desktopConnectHosts = @($connections | ForEach-Object { $_.host } | Sort-Object -Unique)
        $row.asarSha256 = (Get-FileHash $asar).Hash
        Save-Report
    }
    if ($row.asarSha256 -ne $report.asarBeforeSha256) { throw "Claude ASAR changed during $name." }
    if ($occupiedPort) {
        if ($null -eq $row.launcherExitCode -or $row.launcherExitCode -eq 0 -or $row.clients.Count -gt 0 -or
            -not (Select-String -LiteralPath $stderr -Pattern 'EADDRINUSE' -Quiet)) {
            throw 'The strict launcher must exit with an error before starting Claude when the proxy port is occupied.'
        }
    } else {
        if (-not ($row.samples | Where-Object { $_.clientPids.Count -gt 0 })) { throw "No Claude process observed during $name." }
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
    $otherRulesBefore = (Get-OtherFirewallRules) -join ''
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

    $msix = Join-Path $work.FullName 'Claude.msix'
    $client = Join-Path $work.FullName 'client'
    Invoke-WebRequest -Uri $report.source -OutFile $msix -TimeoutSec 120
    $report.msixSignature = Confirm-Signature $msix
    [IO.Compression.ZipFile]::ExtractToDirectory($msix, $client)
    $env:TENGUBOX_DESKTOP = Join-Path $client 'app\Claude.exe'
    $asar = Join-Path $client 'app\resources\app.asar'
    $report.exeSignature = Confirm-Signature $env:TENGUBOX_DESKTOP
    $report.asarBeforeSha256 = (Get-FileHash $asar).Hash
    Observe-Desktop 'before'

    $installed = $true
    Invoke-TenguBox install
    Invoke-TenguBox strict enable
    Invoke-TenguBox strict status
    $report.firewallEnabled = Get-StrictState
    if (-not $report.firewallEnabled.marker -or $report.firewallEnabled.egressProxyUrl -cne $proxy -or
        $report.firewallEnabled.rules.Count -eq 0 -or ($report.firewallEnabled.rules | Where-Object {
            $_.program -ine $env:TENGUBOX_DESKTOP -or $_.action -ne 'Block' -or
            $_.direction -ne 'Outbound' -or $_.enabled -ne 'True' -or $_.profile -ne 'Any' -or
            [string]$_.remoteAddress -ne 'Any' -or $_.protocol -ne 'Any'
        })) {
        throw 'Strict must enable Claude-specific outbound block rules and the Claude egress proxy policy.'
    }
    if (((Get-OtherFirewallRules) -join '') -cne $otherRulesBefore) {
        throw 'Enabling strict changed non-TenguBox persistent firewall rules.'
    }
    Observe-Desktop 'explicit-strict' -command @('desktop', '--strict') -strict
    Observe-Desktop 'enabled-default' -command @('desktop') -strict

    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $proxyPort)
    $listener.Start()
    try { Observe-Desktop 'occupied-port' -command @('desktop', '--strict') -strict -occupiedPort }
    finally { $listener.Stop() }

    Invoke-TenguBox strict disable
    Invoke-TenguBox strict status
    $report.firewallDisabled = Get-StrictState
    Assert-Rollback $report.firewallDisabled
    Invoke-TenguBox strict enable
    Invoke-TenguBox uninstall
    $installed = $false
    $report.firewallUninstalled = Get-StrictState
    Assert-Rollback $report.firewallUninstalled
    if (Test-Path $installation) { throw 'Uninstall left the TenguBox installation directory.' }
    if ((Get-FileHash $hostsFile).Hash -cne $report.hostsBeforeSha256) { throw 'The hosts file changed.' }
    Observe-Desktop 'after-uninstall'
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
