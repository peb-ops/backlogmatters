Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'Settings links go to their sections'
exit $LASTEXITCODE
