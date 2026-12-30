Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/logic.test.ts -t 'same similar titles|duplicate pair'
if ($LASTEXITCODE) { exit $LASTEXITCODE }
npx tsx tests/similar-titles-speed.mts
exit $LASTEXITCODE
