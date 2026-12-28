#Requires -Version 5.1
param(
    [string]$ServerName = '',
    [int]$Port = 0,
    [string]$Password = '',
    [string]$ZrokName = '',
    [switch]$SkipFirewall
)
$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

Write-Host '=====================================================' -ForegroundColor Cyan
Write-Host '  LAN Drive - From-Scratch Windows Host Setup' -ForegroundColor Cyan
Write-Host '=====================================================' -ForegroundColor Cyan
Write-Host ''

function Refresh-SessionPath {
    $machinePath = [System.Environment]::GetEnvironmentVariable('Path', 'Machine')
    $userPath = [System.Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$machinePath;$userPath"
}

function Invoke-NativeCapture {
    param(
        [string]$FilePath,
        [string[]]$Arguments
    )
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = (& $FilePath @Arguments 2>&1) | ForEach-Object { $_.ToString() }
        $exitCode = $LASTEXITCODE
        return [PSCustomObject]@{
            Output   = ($output -join "`n")
            ExitCode = $exitCode
        }
    } finally {
        $ErrorActionPreference = $prevPref
    }
}

function Invoke-NativeLive {
    param(
        [string]$FilePath,
        [string[]]$Arguments
    )
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $FilePath @Arguments | Out-Host
        return $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevPref
    }
}

function Ensure-NodeJs {
    Write-Host '[1/9] Checking Node.js (v20+ required)...' -ForegroundColor Yellow
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
    $needsInstall = $true

    if ($nodeCmd) {
        $verRaw = (& node -v).Trim()
        if ($verRaw -match '^v(\d+)\.') {
            $major = [int]$Matches[1]
            if ($major -ge 20) {
                Write-Host "  OK: Node.js $verRaw found at $($nodeCmd.Source)" -ForegroundColor Green
                $needsInstall = $false
            } else {
                Write-Host "  Found Node.js $verRaw (too old; v20+ required)." -ForegroundColor DarkYellow
            }
        }
    } else {
        Write-Host '  Node.js not found.' -ForegroundColor DarkYellow
    }

    if ($needsInstall) {
        $winget = Get-Command winget -ErrorAction SilentlyContinue
        if (-not $winget) {
            throw 'Node.js is missing and winget is not available. Please install Node.js LTS from https://nodejs.org/ and re-run setup.bat.'
        }
        Write-Host '  Installing OpenJS.NodeJS.LTS via winget...' -ForegroundColor Cyan
        $exitCode = Invoke-NativeLive -FilePath 'winget' -Arguments @('install', '--id', 'OpenJS.NodeJS.LTS', '-e', '--accept-package-agreements', '--accept-source-agreements')
        if ($exitCode -ne 0) {
            throw 'Failed to install Node.js LTS via winget. Please install Node.js LTS manually and re-run setup.bat.'
        }
        Refresh-SessionPath
        if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
            $defaultNodeDir = 'C:\Program Files\nodejs'
            if (Test-Path "$defaultNodeDir\node.exe") {
                $env:Path = "$defaultNodeDir;$env:Path"
            }
        }
        $verAfter = (& node -v).Trim()
        Write-Host "  OK: Installed Node.js $verAfter" -ForegroundColor Green
    }
}

function Ensure-Zrok2 {
    Write-Host '[2/9] Checking zrok2 CLI...' -ForegroundColor Yellow
    $zrokPath = $null
    $cmd = Get-Command zrok2 -ErrorAction SilentlyContinue
    if ($cmd) {
        $zrokPath = $cmd.Source
    } elseif (Test-Path 'C:\zrok2\zrok2.exe') {
        $zrokPath = 'C:\zrok2\zrok2.exe'
        $env:Path = "C:\zrok2;$env:Path"
    }

    if ($zrokPath) {
        Write-Host "  OK: zrok2 found at $zrokPath" -ForegroundColor Green
        return $zrokPath
    }

    Write-Host '  zrok2 not found. Downloading latest Windows amd64 release from GitHub...' -ForegroundColor Cyan
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/openziti/zrok/releases/latest' -Headers @{ 'User-Agent' = 'lan-drive-setup' }
    $asset = $release.assets | Where-Object { $_.name -match 'windows_amd64\.tar\.gz$|windows_amd64\.zip$' } | Select-Object -First 1
    if (-not $asset) {
        throw 'Could not find a Windows amd64 zrok2 release asset on GitHub. Please install zrok2 manually into C:\zrok2\zrok2.exe.'
    }

    $installDir = 'C:\zrok2'
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
    $tmpArchive = Join-Path $env:TEMP $asset.name
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $tmpArchive

    if ($asset.name -like '*.zip') {
        Expand-Archive -Path $tmpArchive -DestinationPath $installDir -Force
    } else {
        & tar -xzf $tmpArchive -C $installDir
    }
    Remove-Item $tmpArchive -Force -ErrorAction SilentlyContinue

    # Normalize binary name if release contains zrok2.exe or zrok.exe
    $foundExe = Get-ChildItem -Path $installDir -Recurse -Filter 'zrok*.exe' | Select-Object -First 1
    if (-not $foundExe) {
        throw 'Downloaded zrok2 archive did not contain zrok2.exe.'
    }
    $targetExe = Join-Path $installDir 'zrok2.exe'
    if ($foundExe.FullName -ne $targetExe) {
        Copy-Item -Path $foundExe.FullName -Destination $targetExe -Force
    }

    # Add C:\zrok2 to User PATH permanently
    $userPath = [System.Environment]::GetEnvironmentVariable('Path', 'User')
    if ($userPath -notlike "*$installDir*") {
        $newUserPath = if ($userPath) { "$userPath;$installDir" } else { $installDir }
        [System.Environment]::SetEnvironmentVariable('Path', $newUserPath, 'User')
    }
    $env:Path = "$installDir;$env:Path"

    Write-Host "  OK: Installed zrok2 at $targetExe" -ForegroundColor Green
    return $targetExe
}

function Ensure-ZrokEnabled {
    param([string]$ZrokBin)
    Write-Host '[3/9] Checking zrok2 account environment...' -ForegroundColor Yellow
    $res = Invoke-NativeCapture -FilePath $ZrokBin -Arguments @('status')
    if ($res.Output -match 'Account Token.*<<SET>>' -or $res.Output -match 'EnvZId.*<<SET>>') {
        Write-Host '  OK: zrok2 environment is already enabled.' -ForegroundColor Green
        return
    }

    Write-Host '  zrok2 is not enabled on this laptop yet.' -ForegroundColor DarkYellow
    Write-Host '  Get your Account Token from https://api-v2.zrok.io (or your zrok2 console).' -ForegroundColor Gray
    $token = (Read-Host '  Enter your zrok2 Account Token').Trim()
    if (-not $token) {
        throw 'zrok2 Account Token is required to enable persistent remote tunneling.'
    }
    $exitCode = Invoke-NativeLive -FilePath $ZrokBin -Arguments @('enable', $token)
    if ($exitCode -ne 0) {
        throw 'zrok2 enable failed. Check your Account Token and try again.'
    }
    Write-Host '  OK: zrok2 environment enabled.' -ForegroundColor Green
}

function Ensure-NpmDependencies {
    Write-Host '[4/9] Installing npm dependencies...' -ForegroundColor Yellow
    $exitCode = Invoke-NativeLive -FilePath 'npm' -Arguments @('install')
    if ($exitCode -ne 0) {
        throw 'npm install failed.'
    }
    Write-Host '  OK: Dependencies installed.' -ForegroundColor Green
}

function Find-FreePort {
    param([int]$StartPort = 8080, [int]$EndPort = 8999)
    $usedPorts = @{}
    try {
        Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
            $usedPorts[$_.LocalPort] = $true
        }
    } catch {}

    for ($p = $StartPort; $p -le $EndPort; $p++) {
        if ($usedPorts.ContainsKey($p)) { continue }
        $listener = $null
        try {
            $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $p)
            $listener.Start()
            $listener.Stop()
            return $p
        } catch {
            if ($listener) { try { $listener.Stop() } catch {} }
        }
    }
    throw "No free TCP port found between $StartPort and $EndPort."
}

function Reserve-PersistentZrokName {
    param([string]$ZrokBin, [string]$DefaultName, [string]$ProvidedName = '')
    Write-Host '[6/9] Configuring REQUIRED persistent zrok2 name...' -ForegroundColor Yellow
    $rawName = if ($ProvidedName) { $ProvidedName } else { $DefaultName }
    $cleanName = ($rawName.ToLower() -replace '[^a-z0-9-]', '-').Trim('-')
    if ($cleanName.Length -lt 3) {
        $cleanName = 'lan-drive-host'
    }

    # Override any existing share and name in public namespace so setup starts clean
    $listRes = Invoke-NativeCapture -FilePath $ZrokBin -Arguments @('list', 'names', '--json')
    $exists = $false
    if ($listRes.ExitCode -eq 0 -and $listRes.Output.Trim()) {
        try {
            $items = $listRes.Output | ConvertFrom-Json
            foreach ($item in $items) {
                if (
                    $item.name -and
                    $item.name.ToLower() -eq $cleanName -and
                    (-not $item.namespaceToken -or $item.namespaceToken.ToLower() -eq 'public')
                ) {
                    $exists = $true
                    if ($item.shareToken) {
                        Write-Host "  Releasing existing zrok2 share '$($item.shareToken)'..." -ForegroundColor Cyan
                        $null = Invoke-NativeCapture -FilePath $ZrokBin -Arguments @('delete', 'share', [string]$item.shareToken)
                    }
                }
            }
        } catch {}
    }

    if ($exists) {
        Write-Host "  Overriding existing zrok2 name '$cleanName' in public namespace..." -ForegroundColor Cyan
        $delRes = Invoke-NativeCapture -FilePath $ZrokBin -Arguments @('delete', 'name', $cleanName, '-n', 'public')
        if ($delRes.ExitCode -ne 0 -and $delRes.Output -match "in use by share '([a-zA-Z0-9]+)'") {
            $null = Invoke-NativeCapture -FilePath $ZrokBin -Arguments @('delete', 'share', $Matches[1])
            $null = Invoke-NativeCapture -FilePath $ZrokBin -Arguments @('delete', 'name', $cleanName, '-n', 'public')
        }
    }

    Write-Host "  Creating persistent zrok2 name '$cleanName' in public namespace..." -ForegroundColor Cyan
    $res = Invoke-NativeCapture -FilePath $ZrokBin -Arguments @('create', 'name', $cleanName, '-n', 'public')
    if ($res.ExitCode -eq 0) {
        Write-Host "  OK: Created persistent zrok2 name '$cleanName'." -ForegroundColor Green
        return $cleanName
    } elseif ($res.Output -match 'already exists|conflict|duplicate|in use|409') {
        Write-Host "  OK: Reusing existing persistent zrok2 name '$cleanName'." -ForegroundColor Green
        return $cleanName
    } else {
        throw "Failed to reserve zrok2 name '$cleanName': $($res.Output)"
    }
}

function Create-Shortcut {
    param(
        [string]$ShortcutPath,
        [string]$TargetPath,
        [string]$Arguments,
        [string]$WorkingDirectory,
        [string]$Description
    )
    $wsh = New-Object -ComObject WScript.Shell
    $sc = $wsh.CreateShortcut($ShortcutPath)
    $sc.TargetPath = $TargetPath
    if ($Arguments) { $sc.Arguments = $Arguments }
    $sc.WorkingDirectory = $WorkingDirectory
    $sc.Description = $Description
    $sc.Save()
}

# --- Run Steps ---
Ensure-NodeJs
$ZrokBin = Ensure-Zrok2
Ensure-ZrokEnabled -ZrokBin $ZrokBin
Ensure-NpmDependencies

Write-Host '[5/9] Configuring server name, free port, and default password...' -ForegroundColor Yellow
$serverName = if ($ServerName) { $ServerName.Trim() } else { $env:COMPUTERNAME }
Write-Host "  OK: Server name = $serverName" -ForegroundColor Green

$port = if ($Port -gt 0) { $Port } else { Find-FreePort -StartPort 8080 -EndPort 8999 }
Write-Host "  OK: Selected free port = $port" -ForegroundColor Green

$password = if ($Password) { $Password } else { 'aquickbrownfox' }
$env:LAN_DRIVE_PASSWORD = $password
$authExit = Invoke-NativeLive -FilePath 'node' -Arguments @('src/init-auth.ts')
$env:LAN_DRIVE_PASSWORD = $null
if ($authExit -ne 0) {
    throw 'Failed to save password hash.'
}
Write-Host '  OK: Default password configured (editable remotely in Settings).' -ForegroundColor Green

$defaultZrokName = (($serverName.ToLower() -replace '[^a-z0-9-]', '-').Trim('-')) + '-drive'
$zrokName = Reserve-PersistentZrokName -ZrokBin $ZrokBin -DefaultName $defaultZrokName -ProvidedName $ZrokName

# Write .env
$envContent = @"
PORT=$port
HOST=0.0.0.0
SERVER_NAME=$serverName
SESSION_TTL_HOURS=12
MAX_SEARCH_RESULTS=200
ZROK_ENABLED=true
ZROK_BIN=$ZrokBin
ZROK_NAME=$zrokName
AUTO_UPDATE=true
REMOTE_CONFIG_URL=
"@
Set-Content -Path (Join-Path $ProjectRoot '.env') -Value $envContent -Encoding UTF8
Write-Host '  OK: Wrote .env configuration.' -ForegroundColor Green

Write-Host '[7/9] Configuring Windows Firewall (Private networks only)...' -ForegroundColor Yellow
$fwScript = Join-Path $PSScriptRoot 'allow-firewall.ps1'
if ($SkipFirewall) {
    Write-Host '  Skipped firewall step (-SkipFirewall). Run scripts\allow-firewall.ps1 as Admin to open Private LAN port.' -ForegroundColor DarkYellow
} else {
    try {
        $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        if ($isAdmin) {
            & $fwScript -Port $port
        } else {
            Write-Host '  Requesting one-time UAC elevation for Private firewall rule...' -ForegroundColor Cyan
            Start-Process powershell -Verb RunAs -Wait -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$fwScript`" -Port $port"
        }
        Write-Host "  OK: Firewall rule configured for TCP port $port (Private profile)." -ForegroundColor Green
    } catch {
        Write-Host "  Warning: Skipped firewall rule ($($_.Exception.Message)). You can run scripts\allow-firewall.ps1 as Admin later." -ForegroundColor DarkYellow
    }
}

Write-Host '[8/9] Enabling silent auto-start, Desktop shortcut, and global lan-drive CLI...' -ForegroundColor Yellow
$startupDir = [Environment]::GetFolderPath('Startup')
$startupLnk = Join-Path $startupDir 'LAN Drive.lnk'
$hiddenVbs = Join-Path $PSScriptRoot 'start-hidden.vbs'
Create-Shortcut `
    -ShortcutPath $startupLnk `
    -TargetPath 'wscript.exe' `
    -Arguments "`"$hiddenVbs`"" `
    -WorkingDirectory $ProjectRoot `
    -Description 'LAN Drive automatic background file server and zrok2 tunnel'
Write-Host "  OK: Auto-start shortcut created at $startupLnk" -ForegroundColor Green

$desktopDir = [Environment]::GetFolderPath('Desktop')
$desktopLnk = Join-Path $desktopDir 'LAN Drive.lnk'
$startBat = Join-Path $PSScriptRoot 'start.bat'
Create-Shortcut `
    -ShortcutPath $desktopLnk `
    -TargetPath $startBat `
    -Arguments '' `
    -WorkingDirectory $ProjectRoot `
    -Description 'Open LAN Drive status, QR code, or start server'
Write-Host "  OK: Desktop shortcut created at $desktopLnk" -ForegroundColor Green

# Install global `lan-drive` command shim into %LOCALAPPDATA%\lan-drive\bin and add to User PATH
$cliBinDir = Join-Path $env:LOCALAPPDATA 'lan-drive\bin'
New-Item -ItemType Directory -Path $cliBinDir -Force | Out-Null
$cliCmd = "@echo off`r`nnode `"$ProjectRoot\src\cli.ts`" %* & exit /b %ERRORLEVEL%`r`n"
Set-Content -Path (Join-Path $cliBinDir 'lan-drive.cmd') -Value $cliCmd -Encoding ASCII
$userPath = [System.Environment]::GetEnvironmentVariable('Path', 'User')
if ($userPath -notlike "*$cliBinDir*") {
    $newUserPath = if ($userPath) { "$userPath;$cliBinDir" } else { $cliBinDir }
    [System.Environment]::SetEnvironmentVariable('Path', $newUserPath, 'User')
}
$env:Path = "$cliBinDir;$env:Path"
Write-Host "  OK: Global CLI installed — run 'lan-drive help' from any terminal." -ForegroundColor Green

Write-Host '[9/9] Starting LAN Drive + persistent zrok2 tunnel in background...' -ForegroundColor Yellow
# Stop any existing instance first
$pidFile = Join-Path $ProjectRoot 'data\server.pid'
if (Test-Path $pidFile) {
    $oldPid = (Get-Content $pidFile -ErrorAction SilentlyContinue).Trim()
    if ($oldPid -match '^\d+$') {
        Stop-Process -Id ([int]$oldPid) -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 1
    }
}

Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$hiddenVbs`"" -WorkingDirectory $ProjectRoot
Write-Host '  Waiting for server & zrok2 tunnel to connect...' -ForegroundColor Cyan

$runtimeFile = Join-Path $ProjectRoot 'data\runtime.json'
$connected = $false
for ($i = 0; $i -lt 35; $i++) {
    Start-Sleep -Seconds 1
    if (Test-Path $runtimeFile) {
        try {
            $rt = Get-Content $runtimeFile -Raw | ConvertFrom-Json
            if ($rt.remoteUrl) {
                $connected = $true
                break
            }
        } catch {}
    }
}

Write-Host ''
& node src/status.ts
if (-not $connected) {
    Write-Host ''
    Write-Host 'Note: zrok2 may still be connecting. Check data\server.log or run scripts\start.bat anytime.' -ForegroundColor DarkYellow
}

Write-Host ''
Write-Host 'Setup complete! LAN Drive will now start automatically on every Windows login/restart.' -ForegroundColor Green
