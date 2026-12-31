Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'nothing moves by itself when the PC asks for less motion'
exit $LASTEXITCODE
