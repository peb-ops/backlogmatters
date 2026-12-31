Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'on a phone the sidebar is a menu that closes and gives focus back'
exit $LASTEXITCODE
