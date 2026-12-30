Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'a webhook is set up in Settings, and its deliveries show what happened'
exit $LASTEXITCODE
