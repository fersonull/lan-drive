$ErrorActionPreference = 'Stop'

$rules = Get-NetFirewallRule -DisplayName 'LAN Drive - TCP *' -ErrorAction SilentlyContinue
if ($rules) {
    $rules | Remove-NetFirewallRule
    Write-Host 'Removed LAN Drive Windows Firewall rule(s).' -ForegroundColor Green
} else {
    Write-Host 'No LAN Drive Windows Firewall rules found.' -ForegroundColor Gray
}
