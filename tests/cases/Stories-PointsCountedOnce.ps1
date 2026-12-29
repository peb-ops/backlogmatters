Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'points of a story with tasks are counted once'
exit $LASTEXITCODE
