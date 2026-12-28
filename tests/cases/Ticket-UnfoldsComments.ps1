Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'comments and history unfold below the work'
exit $LASTEXITCODE
