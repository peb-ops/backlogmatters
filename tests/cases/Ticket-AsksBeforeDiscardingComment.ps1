Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'a half-written comment is not thrown away without asking'
exit $LASTEXITCODE
