Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/stories.test.ts -t 'refuses|by default|is deleted'
exit $LASTEXITCODE
