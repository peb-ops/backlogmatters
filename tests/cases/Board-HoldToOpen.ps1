Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'holding a dragged task over a folded epic and row opens them'
exit $LASTEXITCODE
