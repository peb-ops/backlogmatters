Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'the sidebar opens every page and marks the current one'
exit $LASTEXITCODE
