Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'a failed save keeps the ticket open and the text'
exit $LASTEXITCODE
