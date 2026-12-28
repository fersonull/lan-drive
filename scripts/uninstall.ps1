#Requires -Version 5.1
param(
    [switch]$Force,
    [switch]$SkipFirewall
)
$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

Write-Host '=====================================================' -ForegroundColor Yellow
Write-Host '  LAN Drive - Uninstall & Cleanup' -ForegroundColor Yellow
Write-Host '=====================================================' -ForegroundColor Yellow
Write-Host 'This will:' -ForegroundColor Gray
Write-Host '  1. Stop LAN Drive server and its zrok2 tunnel' -ForegroundColor Gray
Write-Host '  2. Delete the active zrok2 share and reserved persistent name' -ForegroundColor Gray
Write-Host '  3. Remove Windows auto-start and Desktop shortcuts' -ForegroundColor Gray
Write-Host '  4. Remove the LAN Drive Windows Firewall rule' -ForegroundColor Gray
Write-Host '  5. Remove local .env and data/ runtime/config files' -ForegroundColor Gray
Write-Host ''
Write-Host 'Node.js, npm, zrok2, and your zrok2 account environment will NOT be removed.' -ForegroundColor Cyan
Write-Host ''

if (-not $Force) {
    $confirm = (Read-Host 'Proceed with uninstall? (y/N)').Trim().ToLower()
    if ($confirm -ne 'y' -and $confirm -ne 'yes') {
        Write-Host 'Uninstall cancelled.' -ForegroundColor Gray
        exit 0
    }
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
        return [PSCustomObject]@{
            Output   = ($output -join "`n")
            ExitCode = $LASTEXITCODE
        }
    } finally {
        $ErrorActionPreference = $prevPref
    }
}

function Read-DotEnv {
    param([string]$EnvPath)
    $map = @{}
    if (-not (Test-Path $EnvPath)) { return $map }
    foreach ($line in (Get-Content $EnvPath -ErrorAction SilentlyContinue)) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
        $idx = $trimmed.IndexOf('=')
        if ($idx -gt 0) {
            $k = $trimmed.Substring(0, $idx).Trim()
            $v = $trimmed.Substring($idx + 1).Trim()
            $map[$k] = $v
        }
    }
    return $map
}

$envMap = Read-DotEnv -EnvPath (Join-Path $ProjectRoot '.env')
$zrokName = if ($envMap.ContainsKey('ZROK_NAME')) { $envMap['ZROK_NAME'] } else { '' }
$zrokBin = if ($envMap.ContainsKey('ZROK_BIN') -and $envMap['ZROK_BIN']) { $envMap['ZROK_BIN'] } else { 'C:\zrok2\zrok2.exe' }

# Fallback: read zrokName from data\runtime.json if .env was already removed
$runtimeFile = Join-Path $ProjectRoot 'data\runtime.json'
if (-not $zrokName -and (Test-Path $runtimeFile)) {
    try {
        $rt = Get-Content $runtimeFile -Raw | ConvertFrom-Json
        if ($rt.zrokName) { $zrokName = [string]$rt.zrokName }
    } catch {}
}

if (-not (Test-Path $zrokBin)) {
    $cmd = Get-Command zrok2 -ErrorAction SilentlyContinue
    if ($cmd) { $zrokBin = $cmd.Source }
}

# [1/5] Stop running LAN Drive server & child zrok2 process
Write-Host '[1/5] Stopping LAN Drive server and tunnel...' -ForegroundColor Yellow
$pidFile = Join-Path $ProjectRoot 'data\server.pid'
if (Test-Path $pidFile) {
    $srvPid = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
    if ($srvPid -match '^\d+$') {
        $null = Invoke-NativeCapture -FilePath 'taskkill' -Arguments @('/PID', $srvPid, '/T', '/F')
        Write-Host "  OK: Stopped process tree for PID $srvPid." -ForegroundColor Green
    }
}

# Also catch any detached node/zrok2 processes belonging to this LAN Drive instance
try {
    $escapedRoot = [regex]::Escape($ProjectRoot)
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object {
        $cmdLine = [string]$_.CommandLine
        if (
            ($_.Name -eq 'node.exe' -and $cmdLine -match 'src[\\/]server\.ts' -and $cmdLine -match $escapedRoot) -or
            ($zrokName -and $_.Name -like 'zrok*.exe' -and $cmdLine -match [regex]::Escape("public:$zrokName"))
        ) {
            Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
            Write-Host "  OK: Stopped stray $($_.Name) (PID $($_.ProcessId))." -ForegroundColor Green
        }
    }
} catch {}

# [2/5] Delete active zrok2 share and reserved persistent name
Write-Host '[2/5] Cleaning up zrok2 share and persistent name...' -ForegroundColor Yellow
$hasZrok = ($zrokBin -and (Test-Path $zrokBin -ErrorAction SilentlyContinue)) -or [bool](Get-Command $zrokBin -ErrorAction SilentlyContinue)
if ($zrokName -and $hasZrok) {
    $targetLower = $zrokName.ToLower()
    $shareTokens = @()

    $listRes = Invoke-NativeCapture -FilePath $zrokBin -Arguments @('list', 'names', '--json')
    if ($listRes.ExitCode -eq 0 -and $listRes.Output.Trim()) {
        try {
            $items = $listRes.Output | ConvertFrom-Json
            foreach ($item in $items) {
                if (
                    $item.name -and
                    $item.name.ToLower() -eq $targetLower -and
                    (-not $item.namespaceToken -or $item.namespaceToken.ToLower() -eq 'public') -and
                    $item.shareToken
                ) {
                    $shareTokens += [string]$item.shareToken
                }
            }
        } catch {}
    }

    foreach ($token in ($shareTokens | Select-Object -Unique)) {
        $delShare = Invoke-NativeCapture -FilePath $zrokBin -Arguments @('delete', 'share', $token)
        if ($delShare.ExitCode -eq 0) {
            Write-Host "  OK: Deleted active zrok2 share '$token'." -ForegroundColor Green
        }
    }

    $delName = Invoke-NativeCapture -FilePath $zrokBin -Arguments @('delete', 'name', $zrokName, '-n', 'public')
    if ($delName.ExitCode -ne 0 -and $delName.Output -match "in use by share '([a-zA-Z0-9]+)'") {
        $blockingShare = $Matches[1]
        Write-Host "  Releasing blocking zrok2 share '$blockingShare'..." -ForegroundColor Cyan
        $null = Invoke-NativeCapture -FilePath $zrokBin -Arguments @('delete', 'share', $blockingShare)
        $delName = Invoke-NativeCapture -FilePath $zrokBin -Arguments @('delete', 'name', $zrokName, '-n', 'public')
    }

    if ($delName.ExitCode -eq 0) {
        Write-Host "  OK: Deleted persistent zrok2 name '$zrokName' from public namespace." -ForegroundColor Green
    } else {
        Write-Host "  Note: zrok2 delete name '$zrokName' returned: $($delName.Output)" -ForegroundColor DarkYellow
    }
} else {
    Write-Host '  Skipped: No configured ZROK_NAME or zrok2 binary found.' -ForegroundColor Gray
}

# [3/5] Remove Windows auto-start and Desktop shortcuts
Write-Host '[3/5] Removing Windows auto-start and Desktop shortcuts...' -ForegroundColor Yellow
$startupLnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'LAN Drive.lnk'
$desktopLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'LAN Drive.lnk'
$cliShim = Join-Path $env:LOCALAPPDATA 'lan-drive\bin\lan-drive.cmd'

foreach ($lnk in @($startupLnk, $desktopLnk, $cliShim)) {
    if (Test-Path $lnk) {
        Remove-Item -Path $lnk -Force
        Write-Host "  OK: Removed $lnk" -ForegroundColor Green
    } else {
        Write-Host "  Already removed: $lnk" -ForegroundColor Gray
    }
}

# [4/5] Remove Windows Firewall rule(s)
Write-Host '[4/5] Removing LAN Drive Windows Firewall rule(s)...' -ForegroundColor Yellow
$rmFwScript = Join-Path $PSScriptRoot 'remove-firewall.ps1'
if ($SkipFirewall) {
    Write-Host '  Skipped firewall removal (-SkipFirewall).' -ForegroundColor DarkYellow
} else {
    try {
        $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        if ($isAdmin) {
            & $rmFwScript
        } else {
            Write-Host '  Requesting one-time UAC elevation to remove firewall rule(s)...' -ForegroundColor Cyan
            Start-Process powershell -Verb RunAs -Wait -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$rmFwScript`""
        }
        Write-Host '  OK: Removed LAN Drive firewall rule(s).' -ForegroundColor Green
    } catch {
        Write-Host "  Warning: Skipped firewall removal ($($_.Exception.Message)). Run scripts\remove-firewall.ps1 as Admin manually." -ForegroundColor DarkYellow
    }
}

# [5/5] Remove local .env and data/ state (keep source, Node.js, zrok2)
Write-Host '[5/5] Cleaning local LAN Drive configuration and runtime data...' -ForegroundColor Yellow
$envFile = Join-Path $ProjectRoot '.env'
$dataDir = Join-Path $ProjectRoot 'data'

if (Test-Path $envFile) {
    Remove-Item -Path $envFile -Force
    Write-Host "  OK: Removed $envFile" -ForegroundColor Green
}
if (Test-Path $dataDir) {
    Remove-Item -Path $dataDir -Recurse -Force
    Write-Host "  OK: Removed $dataDir" -ForegroundColor Green
}

Write-Host ''
Write-Host 'Uninstall complete! Node.js, npm, and zrok2 were left intact.' -ForegroundColor Green
