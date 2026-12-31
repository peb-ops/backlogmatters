Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'keyboard focus is always visible'
exit $LASTEXITCODE
