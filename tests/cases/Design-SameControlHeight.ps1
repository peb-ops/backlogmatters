Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'buttons, fields and menus have the same height'
exit $LASTEXITCODE
