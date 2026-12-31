Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'Backlog columns have headings and line up in all rows'
exit $LASTEXITCODE
