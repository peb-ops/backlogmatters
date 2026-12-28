Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/stories.test.ts -t 'follows|updates both|keeps a to-do'
exit $LASTEXITCODE
