Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'every fact shows its value, and Not set when empty'
exit $LASTEXITCODE
