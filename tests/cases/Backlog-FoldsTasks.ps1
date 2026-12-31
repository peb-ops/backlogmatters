Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'tasks fold under their story in the Backlog'
exit $LASTEXITCODE
