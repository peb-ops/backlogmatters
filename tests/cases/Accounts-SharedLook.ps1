Set-Location (Join-Path $PSScriptRoot '../..')
# The steps of this suite follow on each other, so the whole suite runs.
node test/ui/run.mjs accounts
exit $LASTEXITCODE
