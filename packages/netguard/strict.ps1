# Windows PowerShell 5.1. Only a signed Claude Desktop executable is eligible.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$env:PSModulePath = "$PSHOME\Modules"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$action = $env:TENGUBOX_RULE_ACTION
$exe = $env:TENGUBOX_RULE_EXE
$marker = 'HKLM:\SOFTWARE\TenguBox\Strict'
$policy = 'HKLM:\SOFTWARE\Policies\Claude'
$proxy = 'http://127.0.0.1:17843'
$group = 'TenguBox.Strict'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User.Value
$admin = ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

function Get-PolicyValue([string]$name) {
    if (Test-Path -LiteralPath $policy) {
        $key = Get-Item -LiteralPath $policy
        if ($key.GetValueNames() -contains $name) {
            return $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        }
    }
}
function Assert-DesktopClosed {
    if (Get-Process -Name Claude -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe -or $_.Path -like '*\WindowsApps\Claude_*\app\Claude.exe' }) {
        throw 'Quit Claude Desktop including the tray before changing or starting strict mode.'
    }
}
function Assert-Desktop {
    if (!$exe -or $exe -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFileName($exe) -ne 'Claude.exe' -or
        !(Test-Path -LiteralPath $exe -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path ([IO.Path]::GetDirectoryName($exe)) 'resources\app.asar') -PathType Leaf)) {
        throw 'Strict mode requires the installed Claude Desktop executable on a local drive.'
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $exe
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Anthropic, PBC') {
        throw 'The Claude executable does not have a valid Anthropic, PBC signature.'
    }
}
function Assert-Firewall {
    $profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
    if ($profiles.Count -ne 3 -or @($profiles | Where-Object { $_.Enabled -ne 'True' -or [string]$_.AllowLocalFirewallRules -eq 'False' }).Count -or
        (Get-Service MpsSvc).Status -ne 'Running') {
        throw 'Strict mode requires Windows Firewall enabled for all profiles with local rules allowed. No profiles were changed.'
    }
}
function Get-RuleName([string]$path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $hash = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($path.ToLowerInvariant()))
        return "$group." + [BitConverter]::ToString($hash).Replace('-', '')
    } finally { $sha.Dispose() }
}
function Find-Rule([string]$name, [string]$store) {
    $rules = @(Get-NetFirewallRule -Name "$name*" -PolicyStore $store | Where-Object Name -eq $name)
    if ($rules.Count -gt 1) { throw 'Ambiguous TenguBox firewall rule.' }
    if ($rules.Count -eq 1) {
        if ($rules[0].Group -ne $group -or $rules[0].Description -ne $owner) { throw 'Firewall rule name conflict. No unrelated rules will be removed.' }
        return $rules[0]
    }
}
function Assert-Rule([string]$path) {
    $rule = Find-Rule (Get-RuleName $path) 'ActiveStore'
    if (!$rule) { throw 'No active rule for this version. Close Desktop and run tengubox strict enable as administrator.' }
    $application = $rule | Get-NetFirewallApplicationFilter
    $address = $rule | Get-NetFirewallAddressFilter
    $port = $rule | Get-NetFirewallPortFilter
    if ($rule.Direction -ne 'Outbound' -or $rule.Action -ne 'Block' -or $rule.Enabled -ne 'True' -or
        $rule.Profile -ne 'Any' -or $application.Program -ne $path -or
        [string]$address.RemoteAddress -ne 'Any' -or [string]$address.LocalAddress -ne 'Any' -or
        [string]$port.Protocol -ne 'Any' -or [string]$port.LocalPort -ne 'Any' -or [string]$port.RemotePort -ne 'Any') {
        throw 'The active Desktop firewall rule changed. Strict mode refused to launch.'
    }
}
function Remove-OwnedRule([string]$path) {
    $rule = Find-Rule (Get-RuleName $path) 'PersistentStore'
    if ($rule) {
        if (($rule | Get-NetFirewallApplicationFilter).Program -ne $path) { throw 'Firewall program changed. Refusing to remove a different rule.' }
        $rule | Remove-NetFirewallRule
    }
}
function Remove-Strict {
    foreach ($path in $paths) { Remove-OwnedRule $path }
    if ((Get-PolicyValue 'egressProxyUrl') -eq $proxy) {
        Remove-ItemProperty -LiteralPath $policy -Name 'egressProxyUrl'
    }
    if ($createdPolicy -and (Test-Path -LiteralPath $policy)) {
        $key = Get-Item -LiteralPath $policy
        if ($key.ValueCount -eq 0 -and $key.SubKeyCount -eq 0) { Remove-Item -LiteralPath $policy }
    }
    Remove-Item -LiteralPath $marker
}
function Invoke-Strict {
    if (![Environment]::Is64BitProcess) { throw 'Use x64 Windows PowerShell and Node.js.' }
    $managed = Test-Path -LiteralPath $marker
    if (!$managed -and $action -in 'launch','disable','uninstall') { return @{ enabled = $false } }
    if (!$managed -and $action -eq 'status') {
        $blocked = @(Get-NetFirewallProfile -PolicyStore ActiveStore | Where-Object {
            $_.Enabled -ne 'True' -or [string]$_.AllowLocalFirewallRules -eq 'False'
        } | Select-Object -ExpandProperty Name)
        return @{ enabled = $false; unavailableProfiles = $blocked }
    }
    $paths = @()
    $owner = "TenguBox v1 / $sid"
    $createdPolicy = !(Test-Path -LiteralPath $policy)
    if ($managed) {
        $state = Get-ItemProperty -LiteralPath $marker
        if ($state.Owner -ne $owner -or !$state.Programs) { throw 'Strict mode belongs to another Windows user or its registration is incomplete.' }
        $paths = @($state.Programs)
        $createdPolicy = [bool]$state.CreatedPolicy
    }
    if ($action -in 'enable','disable','uninstall' -and !$admin) { throw 'Run this command from an elevated PowerShell as the installing user.' }
    if ($action -in 'disable','uninstall') {
        foreach ($target in $paths) {
            if (Get-Process -Name Claude -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target }) { throw 'Quit Desktop before removing strict mode.' }
        }
        Remove-Strict
        return @{ enabled = $false }
    }
    Assert-Firewall
    Assert-Desktop
    if ($action -ne 'status') { Assert-DesktopClosed }
    if ($null -ne (Get-PolicyValue 'egressProxyPacUrl')) { throw 'Existing Claude PAC policy. No changes were made.' }
    $configured = Get-PolicyValue 'egressProxyUrl'
    if ($managed -and $configured -ne $proxy) { throw 'Claude proxy policy changed. Restore it or disable strict mode before retrying.' }
    if ($action -eq 'enable') {
        if (!$managed -and $null -ne $configured) { throw 'Existing Claude proxy policy. No changes were made.' }
        $name = Get-RuleName $exe
        $prior = Find-Rule $name 'PersistentStore'
        if ($prior -and $paths -notcontains $exe) { throw 'An unmanaged firewall rule already uses this name.' }
        if (!$managed) {
            if (!(Test-Path -LiteralPath 'HKLM:\SOFTWARE\TenguBox')) {
                New-Item -Path 'HKLM:\SOFTWARE\TenguBox' | Out-Null
            }
            New-Item -Path $marker | Out-Null
            New-ItemProperty -LiteralPath $marker -Name Owner -Value $owner -PropertyType String | Out-Null
            New-ItemProperty -LiteralPath $marker -Name CreatedPolicy -Value ([int]$createdPolicy) -PropertyType DWord | Out-Null
        }
        $paths = @(($paths + $exe) | Select-Object -Unique)
        New-ItemProperty -LiteralPath $marker -Name Programs -Value ([string[]]$paths) -PropertyType MultiString -Force | Out-Null
        try {
            if (!$prior) {
                New-NetFirewallRule -PolicyStore PersistentStore -Name $name -DisplayName 'TenguBox - Claude Desktop direct egress' -Group $group -Description $owner -Direction Outbound -Action Block -Program $exe -Profile Any -Enabled True -Protocol Any | Out-Null
            }
            Assert-Rule $exe
            if (!$managed) {
                if ($createdPolicy) { New-Item -Path $policy | Out-Null }
                New-ItemProperty -LiteralPath $policy -Name egressProxyUrl -PropertyType String -Value $proxy | Out-Null
                if ((Get-PolicyValue 'egressProxyUrl') -ne $proxy) { throw 'Claude proxy registration failed.' }
            }
        } catch {
            if (!$managed) { Remove-Strict }
            elseif (!$prior) { Remove-OwnedRule $exe }
            throw
        }
    } else {
        if (!$managed -or $paths -notcontains $exe) { throw 'Strict mode has no rule for this Desktop version. Run tengubox strict enable as administrator.' }
        Assert-Rule $exe
    }
    return @{ enabled = $true; registeredPrograms = $paths.Count; proxy = $proxy; rule = (Get-RuleName $exe) }
}
try {
    Invoke-Strict | ConvertTo-Json -Compress
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
