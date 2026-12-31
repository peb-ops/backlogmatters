Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'the item window fills a phone, with its messages in view'
exit $LASTEXITCODE
