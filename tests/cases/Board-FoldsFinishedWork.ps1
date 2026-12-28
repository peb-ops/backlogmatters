Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'finished work starts folded, choices are remembered, and search opens what it finds'
exit $LASTEXITCODE
