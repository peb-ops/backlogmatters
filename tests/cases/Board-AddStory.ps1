Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'a story is added from the board, by keyboard, also into the sprint'
exit $LASTEXITCODE
