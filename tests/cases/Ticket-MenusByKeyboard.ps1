Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'menus work by keyboard, and Escape closes only the menu'
exit $LASTEXITCODE
