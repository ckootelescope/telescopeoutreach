# Registers the Telescope OS native messaging host for Chrome (current user only).
# Run once from PowerShell:
#   powershell -ExecutionPolicy Bypass -File "C:\Users\Calvin Koo\Desktop\telescopeoutreach\extension\host\install.ps1"
#
# Chrome reads HKCU\Software\Google\Chrome\NativeMessagingHosts\<name>, which only
# Calvin can write, so Claude Code does not run this itself.

$ErrorActionPreference = 'Stop'
$hostName    = 'com.telescope.os_panel'
$extensionId = 'eemaegmngfofilfnjjknlhpfoincfbdk'   # fixed by the "key" in extension/manifest.json
$here        = Split-Path -Parent $MyInvocation.MyCommand.Path

# Python 3.12 from the Python install manager. Full path, so the Microsoft Store
# "python" alias on PATH can never be the one Chrome starts.
$python = & py -V:3.12 -c "import sys; print(sys.executable)" 2>$null
if (-not $python -or -not (Test-Path $python)) { throw "Python 3.12 not found. Run: py install 3.12" }

$bat = Join-Path $here 'os_host.bat'
@"
@echo off
echo %date% %time% launched >> "%~dp0launch.log"
"$python" -u "%~dp0os_host.py" %*
echo %date% %time% exited %errorlevel% >> "%~dp0launch.log"
"@ | Out-File -FilePath $bat -Encoding ascii

$manifest = @{
    name            = $hostName
    description     = 'Telescope OS side panel: runs headless Claude Code jobs (drafts only)'
    path            = $bat
    type            = 'stdio'
    allowed_origins = @("chrome-extension://$extensionId/")
}
$manifestPath = Join-Path $here "$hostName.json"
$manifest | ConvertTo-Json | Out-File -FilePath $manifestPath -Encoding ascii

$regKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
New-Item -Path $regKey -Force | Out-Null
Set-ItemProperty -Path $regKey -Name '(default)' -Value $manifestPath

$cfg = Get-Content (Join-Path $here 'config.json') -Raw | ConvertFrom-Json
if (-not (Test-Path $cfg.claude_path)) { Write-Warning "claude not found at $($cfg.claude_path). Fix claude_path in config.json." }

Write-Host "Registered $hostName"
Write-Host "  host:   $bat"
Write-Host "  python: $python"
Write-Host "Next: in chrome://extensions, click the reload arrow on Telescope OS."
