Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'on a phone the facts sit under the title and nothing runs off the side'
exit $LASTEXITCODE
