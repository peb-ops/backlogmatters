Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'long epic, story and task titles wrap inside their own space'
exit $LASTEXITCODE
