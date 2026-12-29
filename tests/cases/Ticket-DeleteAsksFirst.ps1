Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'delete is under More and asks first'
exit $LASTEXITCODE
