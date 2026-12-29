Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/stories.test.ts -t 'switches boards without rows'
exit $LASTEXITCODE
