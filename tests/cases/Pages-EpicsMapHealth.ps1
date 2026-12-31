Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'Epics, Priority map and Health say what to do next, without repeating'
exit $LASTEXITCODE
