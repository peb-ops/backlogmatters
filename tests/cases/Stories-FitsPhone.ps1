Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'a story with tasks fits a phone'
exit $LASTEXITCODE
