Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'Plan shows readable titles and moves items from a menu'
exit $LASTEXITCODE
