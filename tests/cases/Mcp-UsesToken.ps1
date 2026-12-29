. "$PSScriptRoot/../mcp.ps1"
try {
  Start-App 4818 -Accounts
  $setup = @{ username = 'boss'; displayName = 'Boss'; password = 'correct-horse' } | ConvertTo-Json
  Invoke-RestMethod "$base/api/auth/setup" -Method Post -Headers $headers -ContentType 'application/json' -Body $setup -SessionVariable session | Out-Null

  Start-Mcp $base
  $refused = Use-Tool list_projects @{}
  Assert ($refused.isError -and $refused.content[0].text -match 'needs an access token.*BM_TOKEN') 'without a token it says what is missing'
  Stop-Mcp

  $body = @{ name = 'Assistant'; readOnly = $false; expiresInDays = 1 } | ConvertTo-Json
  $made = Invoke-RestMethod "$base/api/auth/tokens" -Method Post -Headers $headers -ContentType 'application/json' -Body $body -WebSession $session
  Start-Mcp $base $made.token
  Use-Tool create_project @{ name = 'Token sample'; key = 'TOK' } | Out-Null
  $item = Use-Tool create_item @{ project = 'TOK'; title = 'Made with a token'; assignee = 'Boss' }
  $item = $item.content[0].text | ConvertFrom-Json
  Assert ($item.key -eq 'TOK-1' -and $item.assignee -eq 'Boss') 'with a token it creates and assigns items'

  Invoke-RestMethod "$base/api/auth/tokens/$($made.id)" -Method Delete -Headers $headers -WebSession $session | Out-Null
  $refused = Use-Tool list_projects @{}
  Assert ($refused.isError -and $refused.content[0].text -match 'wrong, expired or revoked') 'after revoking it says the token is not valid'
} finally { try { Stop-Mcp } finally { Stop-App } }
