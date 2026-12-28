Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'stories follow search, filters, lanes, clear done and sprints'
exit $LASTEXITCODE
