Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'a new item in the backlog starts as a task'
exit $LASTEXITCODE
