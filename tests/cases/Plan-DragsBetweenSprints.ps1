Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'items are dragged between sprints on the Plan page'
exit $LASTEXITCODE
