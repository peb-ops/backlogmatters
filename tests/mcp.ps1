# Shared by the Mcp-* test cases: talks to the built MCP server (npm run build first) one JSON line at a time.
. "$PSScriptRoot/server.ps1"

function Send-Mcp($message) {
  $message.jsonrpc = '2.0'
  $mcp.StandardInput.WriteLine(($message | ConvertTo-Json -Depth 10 -Compress))
}

function Read-Mcp {
  $line = $mcp.StandardOutput.ReadLineAsync()
  if (-not $line.Wait(15000) -or $null -eq $line.Result) { throw 'The MCP server did not answer' }
  $line.Result | ConvertFrom-Json
}

function Start-Mcp([string]$url, [string]$token = '') {
  $info = New-Object Diagnostics.ProcessStartInfo 'node', 'dist/mcp.cjs'
  $info.WorkingDirectory = $root
  $info.UseShellExecute = $false
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $info.EnvironmentVariables['BM_URL'] = $url
  $info.EnvironmentVariables['BM_TOKEN'] = $token
  $script:mcp = [Diagnostics.Process]::Start($info)
  Send-Mcp @{ id = 0; method = 'initialize'; params = @{ protocolVersion = '2025-06-18'; capabilities = @{}; clientInfo = @{ name = 'test'; version = '1' } } }
  Assert ((Read-Mcp).result.protocolVersion -eq '2025-06-18') 'the server accepts the older protocol version'
  Send-Mcp @{ method = 'notifications/initialized' }
}

function Use-Tool([string]$name, $arguments) {
  Send-Mcp @{ id = 1; method = 'tools/call'; params = @{ name = $name; arguments = $arguments } }
  (Read-Mcp).result
}

function Stop-Mcp {
  if (-not $mcp) { return }
  $mcp.StandardInput.Close()
  if (-not $mcp.WaitForExit(5000)) { $mcp.Kill(); throw 'The MCP server did not stop when its input closed' }
}
