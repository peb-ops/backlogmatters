Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'targets are at least 44 px on a touch screen'
exit $LASTEXITCODE
