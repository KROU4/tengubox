$file = Join-Path $HOME '.tengubox\bin\tengubox.cjs'
if (Test-Path -LiteralPath $file) {
    & node $file uninstall
    if ($LASTEXITCODE -ne 0) { throw 'Uninstall failed' }
}
