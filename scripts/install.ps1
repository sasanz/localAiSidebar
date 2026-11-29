[CmdletBinding()]
param(
    [ValidateSet("All", "Chrome", "Edge", "Firefox")]
    [string]$Browser = "All",
    [string]$InstallDir = "$env:LOCALAPPDATA\LocalAISidebar",
    [switch]$NoLaunch
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ScriptDir
$DistChrome = Join-Path $RepoRoot "dist\chrome-edge"
$DistFirefox = Join-Path $RepoRoot "dist\firefox"
$DistRelease = Join-Path $RepoRoot "dist\release"
$BuildScript = Join-Path $ScriptDir "build-release.js"

Write-Host "=== Local AI Sidebar - Windows Installer ===" -ForegroundColor Cyan

if ((-not (Test-Path $DistChrome)) -or (-not (Test-Path $DistFirefox))) {
    if (Test-Path $BuildScript) {
        $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
        if ($null -eq $nodeCmd) {
            throw "dist folders not found and Node.js is not installed. Run 'node scripts/build-release.js' or download a pre-built release zip."
        }
        Write-Host "Building release packages..." -ForegroundColor Yellow
        & node $BuildScript
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to build release packages."
        }
    } else {
        throw "Could not find dist\chrome-edge or dist\firefox next to scripts\."
    }
}

$TargetChrome = Join-Path $InstallDir "chrome-edge"
$TargetFirefox = Join-Path $InstallDir "firefox"

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
if (Test-Path $TargetChrome) { Remove-Item -Recurse -Force $TargetChrome }
if (Test-Path $TargetFirefox) { Remove-Item -Recurse -Force $TargetFirefox }

Copy-Item -Recurse -Force $DistChrome $TargetChrome
Copy-Item -Recurse -Force $DistFirefox $TargetFirefox

if (Test-Path $DistRelease) {
    Get-ChildItem -Path $DistRelease -Filter "*.xpi" | ForEach-Object {
        Copy-Item -Force $_.FullName (Join-Path $TargetFirefox $_.Name)
    }
}

Write-Host "Installed extension files to: $InstallDir" -ForegroundColor Green

function Find-BrowserExe {
    param([string[]]$Candidates)
    foreach ($candidate in $Candidates) {
        if ($candidate -and (Test-Path $candidate)) {
            return $candidate
        }
    }
    return $null
}

$ChromeExe = Find-BrowserExe @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)

$EdgeExe = Find-BrowserExe @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
)

$FirefoxExe = Find-BrowserExe @(
    "$env:ProgramFiles\Mozilla Firefox\firefox.exe",
    "${env:ProgramFiles(x86)}\Mozilla Firefox\firefox.exe",
    "$env:ProgramFiles\Firefox Developer Edition\firefox.exe",
    "$env:LOCALAPPDATA\Mozilla Firefox\firefox.exe"
)

if ($Browser -in @("All", "Chrome")) {
    Write-Host "`n[Google Chrome]" -ForegroundColor Cyan
    Write-Host "  Folder path: $TargetChrome"
    if ($NoLaunch) {
        Write-Host "  [NoLaunch] Skipping browser launch."
    } elseif ($ChromeExe) {
        Set-Clipboard -Value $TargetChrome
        Start-Process -FilePath $ChromeExe -ArgumentList "chrome://extensions"
        Write-Host "  1. Chrome opened to chrome://extensions (path copied to clipboard)."
        Write-Host "  2. Enable 'Developer mode' (top-right toggle)."
        Write-Host "  3. Click 'Load unpacked' and paste: $TargetChrome"
    } else {
        Write-Host "  Chrome not detected. To install manually, load unpacked from: $TargetChrome" -ForegroundColor DarkGray
    }
}

if ($Browser -in @("All", "Edge")) {
    Write-Host "`n[Microsoft Edge]" -ForegroundColor Cyan
    Write-Host "  Folder path: $TargetChrome"
    if ($NoLaunch) {
        Write-Host "  [NoLaunch] Skipping browser launch."
    } elseif ($EdgeExe) {
        Set-Clipboard -Value $TargetChrome
        Start-Process -FilePath $EdgeExe -ArgumentList "edge://extensions"
        Write-Host "  1. Edge opened to edge://extensions (path copied to clipboard)."
        Write-Host "  2. Enable 'Developer mode' (left sidebar or bottom toggle)."
        Write-Host "  3. Click 'Load unpacked' and paste: $TargetChrome"
    } else {
        Write-Host "  Edge not detected. To install manually, load unpacked from: $TargetChrome" -ForegroundColor DarkGray
    }
}

if ($Browser -in @("All", "Firefox")) {
    $FirefoxManifest = Join-Path $TargetFirefox "manifest.json"
    Write-Host "`n[Mozilla Firefox]" -ForegroundColor Cyan
    Write-Host "  Manifest path: $FirefoxManifest"
    if ($NoLaunch) {
        Write-Host "  [NoLaunch] Skipping browser launch."
    } elseif ($FirefoxExe) {
        Set-Clipboard -Value $FirefoxManifest
        Start-Process -FilePath $FirefoxExe -ArgumentList "about:debugging#/runtime/this-firefox"
        Write-Host "  1. Firefox opened to about:debugging#/runtime/this-firefox (path copied to clipboard)."
        Write-Host "  2. Click 'Load Temporary Add-on...' and select: $FirefoxManifest"
        Write-Host "  3. Note: Standard Firefox unloads temporary add-ons on restart. For permanent install on Firefox Developer Edition / ESR, set 'xpinstall.signatures.required' = false in about:config and install the .xpi inside $TargetFirefox."
    } else {
        Write-Host "  Firefox not detected. To install manually, load: $FirefoxManifest" -ForegroundColor DarkGray
    }
}

Write-Host "`nSetup complete." -ForegroundColor Green