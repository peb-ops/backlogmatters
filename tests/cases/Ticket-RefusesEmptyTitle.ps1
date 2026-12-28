Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'an empty title is refused'
exit $LASTEXITCODE
