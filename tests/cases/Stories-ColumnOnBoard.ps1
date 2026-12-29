Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'the board shows stories in their own column, with progress'
exit $LASTEXITCODE
