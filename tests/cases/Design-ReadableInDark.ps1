Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'text is easy to read on every page in dark'
exit $LASTEXITCODE
