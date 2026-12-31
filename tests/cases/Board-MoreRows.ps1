Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'the board shows more story rows, on the full width'
exit $LASTEXITCODE
