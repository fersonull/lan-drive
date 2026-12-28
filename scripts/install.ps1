# LAN Drive — Remote One-Liner Installer for Windows
# Run from any PowerShell window on a new or existing Windows laptop:
#   irm https://raw.githubusercontent.com/fersonull/lan-drive/main/scripts/install.ps1 | iex

& {
    $ErrorActionPreference = 'Stop'
    $RepoUrl = if ($env:LAN_DRIVE_REPO) { $env:LAN_DRIVE_REPO } else { 'https://github.com/fersonull/lan-drive.git' }
    $ZipUrl  = if ($env:LAN_DRIVE_ZIP)  { $env:LAN_DRIVE_ZIP }  else { 'https://github.com/fersonull/lan-drive/archive/refs/heads/main.zip' }
    $InstallDir = if ($env:LAN_DRIVE_DIR) { $env:LAN_DRIVE_DIR } else { 'C:\Dev\lan-drive' }

    Write-Host ''
    Write-Host '=====================================================' -ForegroundColor Cyan
    Write-Host '  LAN Drive - Remote GitHub Installer' -ForegroundColor Cyan
    Write-Host '=====================================================' -ForegroundColor Cyan
    Write-Host ''

    function Refresh-SessionPath {
        $machinePath = [System.Environment]::GetEnvironmentVariable('Path', 'Machine')
        $userPath = [System.Environment]::GetEnvironmentVariable('Path', 'User')
        $env:Path = "$machinePath;$userPath"
    }

    # Ensure Git is available (for cloning & automatic headless updates on restart)
    $gitCmd = Get-Command git -ErrorAction SilentlyContinue
    if (-not $gitCmd) {
        $winget = Get-Command winget -ErrorAction SilentlyContinue
        if ($winget) {
            Write-Host '[0/9] Installing Git via winget...' -ForegroundColor Yellow
            $prevPref = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            & winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements | Out-Host
            $ErrorActionPreference = $prevPref
            Refresh-SessionPath
            if (Test-Path 'C:\Program Files\Git\cmd\git.exe') {
                $env:Path = "C:\Program Files\Git\cmd;$env:Path"
            }
            $gitCmd = Get-Command git -ErrorAction SilentlyContinue
        }
    }

    if ($gitCmd) {
        if (Test-Path (Join-Path $InstallDir '.git')) {
            Write-Host "[0/9] Updating existing repo in $InstallDir..." -ForegroundColor Yellow
            $prevPref = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            & git -C $InstallDir pull --ff-only | Out-Host
            $ErrorActionPreference = $prevPref
        } elseif (Test-Path (Join-Path $InstallDir 'package.json')) {
            Write-Host "[0/9] Found existing installation at $InstallDir." -ForegroundColor Green
        } else {
            Write-Host "[0/9] Cloning $RepoUrl into $InstallDir..." -ForegroundColor Yellow
            $parentDir = Split-Path -Parent $InstallDir
            if ($parentDir -and -not (Test-Path $parentDir)) {
                New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
            }
            $prevPref = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            & git clone $RepoUrl $InstallDir | Out-Host
            $cloneExit = $LASTEXITCODE
            $ErrorActionPreference = $prevPref
            if ($cloneExit -ne 0) {
                throw "Failed to clone $RepoUrl. Make sure the repository is accessible."
            }
        }
    } else {
        Write-Host "[0/9] Downloading repository archive into $InstallDir..." -ForegroundColor Yellow
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $tmpZip = Join-Path $env:TEMP 'lan-drive-main.zip'
        $tmpExtract = Join-Path $env:TEMP 'lan-drive-extract'
        if (Test-Path $tmpExtract) { Remove-Item $tmpExtract -Recurse -Force }
        Invoke-WebRequest -Uri $ZipUrl -OutFile $tmpZip
        Expand-Archive -Path $tmpZip -DestinationPath $tmpExtract -Force
        $extractedRoot = Get-ChildItem -Path $tmpExtract -Directory | Select-Object -First 1
        if (-not $extractedRoot) { throw 'Failed to extract LAN Drive archive.' }
        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
        Copy-Item -Path (Join-Path $extractedRoot.FullName '*') -Destination $InstallDir -Recurse -Force
        Remove-Item $tmpZip, $tmpExtract -Recurse -Force -ErrorAction SilentlyContinue
    }

    $setupScript = Join-Path $InstallDir 'scripts\setup.ps1'
    if (-not (Test-Path $setupScript)) {
        throw "Setup script not found at $setupScript"
    }

    & powershell -NoProfile -ExecutionPolicy Bypass -File $setupScript
}
