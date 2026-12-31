Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'Projects and Search are clear, also when empty'
exit $LASTEXITCODE
