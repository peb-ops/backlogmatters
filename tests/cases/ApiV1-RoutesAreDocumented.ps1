Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/openapi.test.ts server/test/api-v1.test.ts
exit $LASTEXITCODE
