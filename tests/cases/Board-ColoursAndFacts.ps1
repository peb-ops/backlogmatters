Set-Location (Join-Path $PSScriptRoot '../..')
node test/ui/run.mjs ticket 'cards are coloured by column, show only what is set, and stay readable in dark mode'
exit $LASTEXITCODE
