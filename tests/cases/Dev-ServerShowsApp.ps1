Set-Location (Join-Path $PSScriptRoot '../..')
node tests/dev-server.mjs
exit $LASTEXITCODE
