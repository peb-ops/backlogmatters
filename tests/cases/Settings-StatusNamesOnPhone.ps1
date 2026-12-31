Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'status names in Settings can be read and edited on a phone'
exit $LASTEXITCODE
