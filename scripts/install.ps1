$ErrorActionPreference = 'Stop'
$root = Join-Path $HOME '.tengubox'
$bundle = if ($PSScriptRoot) { Join-Path $PSScriptRoot '..\dist\tengubox.cjs' }
if ($bundle -and (Test-Path -LiteralPath $bundle)) {
    & node $bundle install
} else {
    $base = 'https://github.com/KROU4/tengubox/releases/download/v0.2.0'
    New-Item -ItemType Directory -Force -Path $root | Out-Null
    $stage = Join-Path $root ("download-" + [guid]::NewGuid() + ".cjs")
    try {
        Invoke-WebRequest -UseBasicParsing "$base/tengubox.cjs" -OutFile $stage
        Invoke-WebRequest -UseBasicParsing "$base/SHA256SUMS" -OutFile "$stage.sha256"
        $line = Get-Content -LiteralPath "$stage.sha256" | Where-Object { $_ -match '^[a-fA-F0-9]{64}  tengubox\.cjs$' }
        if (@($line).Count -ne 1) { throw 'Invalid checksum manifest' }
        $expected = $line.Substring(0, 64)
        if ((Get-FileHash -Algorithm SHA256 $stage).Hash -ne $expected) { throw 'Checksum mismatch' }
        & node $stage install
    } finally {
        Remove-Item -LiteralPath $stage, "$stage.sha256" -Force -ErrorAction SilentlyContinue
    }
}
if ($LASTEXITCODE -ne 0) { throw 'Installation failed' }
$bin = Join-Path $root 'bin'
if (($env:Path -split ';') -notcontains $bin) { $env:Path = "$bin;$env:Path" }
& (Join-Path $bin 'tengubox.cmd') --version
