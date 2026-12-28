Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'closing saves the text being edited'
exit $LASTEXITCODE
