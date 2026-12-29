Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'each story has its own row with its tasks'
exit $LASTEXITCODE
