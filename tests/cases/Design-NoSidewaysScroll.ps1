Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'nothing but the board scrolls sideways on a phone'
exit $LASTEXITCODE
