Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'text is saved on leaving the field; Escape undoes it'
exit $LASTEXITCODE
