Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'a story moves with its tasks in the Backlog'
exit $LASTEXITCODE
