Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'the Backlog has one compact toolbar'
exit $LASTEXITCODE
