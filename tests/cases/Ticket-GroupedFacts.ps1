Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'the facts of an item are grouped, fit the screen and save by keyboard'
exit $LASTEXITCODE
