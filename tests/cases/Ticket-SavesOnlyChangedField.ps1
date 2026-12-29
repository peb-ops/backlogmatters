Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'a picked value is saved at once, alone'
exit $LASTEXITCODE
