Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'board options work by mouse and keyboard'
exit $LASTEXITCODE
