Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'a project opens on the last page used, and first on the Board'
exit $LASTEXITCODE
