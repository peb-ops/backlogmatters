Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'the status of a story follows its tasks and cannot be set by hand'
exit $LASTEXITCODE
