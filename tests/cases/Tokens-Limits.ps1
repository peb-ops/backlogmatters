Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/tokens.test.ts -t 'read-only token|refuses tokens on admin'
exit $LASTEXITCODE
