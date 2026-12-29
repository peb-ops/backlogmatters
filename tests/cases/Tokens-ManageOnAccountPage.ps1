Set-Location (Join-Path $PSScriptRoot '../..')
npx vitest run server/test/tokens.test.ts -t 'only their own tokens|needs someone signed in|sign-in is off'
if ($LASTEXITCODE) { exit $LASTEXITCODE }
# The browser steps of this suite build on each other, so the whole suite runs.
node test/ui/run.mjs accounts
exit $LASTEXITCODE
