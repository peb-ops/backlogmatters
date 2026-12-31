Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs design 'the sidebar folds to icons and remembers it'
exit $LASTEXITCODE
