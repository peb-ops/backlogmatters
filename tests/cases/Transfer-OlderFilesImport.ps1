Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/transfer.test.ts -t 'still imports'
exit $LASTEXITCODE
