Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/logic.test.ts -t 'same similar titles|5000 varied titles|duplicate pair'
exit $LASTEXITCODE
