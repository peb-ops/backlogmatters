Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'a task can move to another story, and becoming a story takes it out'
exit $LASTEXITCODE
