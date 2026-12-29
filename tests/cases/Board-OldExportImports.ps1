Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/transfer.test.ts -t 'round-trips statuses, boards, labels, assignees, comments and history'
exit $LASTEXITCODE
