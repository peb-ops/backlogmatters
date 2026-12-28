Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'epics group the rows of their stories'
exit $LASTEXITCODE
