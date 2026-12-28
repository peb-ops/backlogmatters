Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'a story lists its tasks, adds new ones and takes them out'
exit $LASTEXITCODE
