Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'a story cannot be dragged, and its progress follows a dragged task'
exit $LASTEXITCODE
