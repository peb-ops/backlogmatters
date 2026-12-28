Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/stories.test.ts -t 'upgrades an old|imports an export'
exit $LASTEXITCODE
