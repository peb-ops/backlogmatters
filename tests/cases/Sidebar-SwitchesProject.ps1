Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'another project opens from the menu in the sidebar'
exit $LASTEXITCODE
