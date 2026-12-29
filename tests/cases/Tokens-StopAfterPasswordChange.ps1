Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/tokens.test.ts -t 'change your own password'
exit $LASTEXITCODE
