Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/tokens.test.ts
exit $LASTEXITCODE
