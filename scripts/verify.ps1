& node (Join-Path $HOME '.tengubox\bin\tengubox.cjs') verify @args
if ($LASTEXITCODE -ne 0) { throw 'Verification failed' }
