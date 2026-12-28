param(
    [int]$Port = 8080
)

$ErrorActionPreference = 'Stop'
$ruleName = "LAN Drive - TCP $Port"

$existing = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
if ($existing) {
    Remove-NetFirewallRule -DisplayName $ruleName
}

New-NetFirewallRule `
    -DisplayName $ruleName `
    -Direction Inbound `
    -Action Allow `
    -Protocol TCP `
    -LocalPort $Port `
    -Profile Private | Out-Null

Write-Host "Firewall rule '$ruleName' enabled for Private networks." -ForegroundColor Green
