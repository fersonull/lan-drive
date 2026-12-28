$startupDir = [Environment]::GetFolderPath('Startup')
$startupLnk = Join-Path $startupDir 'LAN Drive.lnk'

if (Test-Path $startupLnk) {
    Remove-Item $startupLnk -Force
    Write-Host "Removed auto-start shortcut: $startupLnk" -ForegroundColor Green
} else {
    Write-Host 'LAN Drive auto-start shortcut was not found.' -ForegroundColor Yellow
}
