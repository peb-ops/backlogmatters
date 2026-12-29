Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/logic.test.ts -t 'board rows'
exit $LASTEXITCODE
