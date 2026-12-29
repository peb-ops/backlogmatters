Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/transfer.test.ts -t 'files with the old default statuses'
exit $LASTEXITCODE
