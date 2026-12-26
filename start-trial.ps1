# start-trial.ps1 - try the system locally on Windows before deploying to the VPS.
#
#   powershell -ExecutionPolicy Bypass -File .\start-trial.ps1          # start (creates the trial DB on first run)
#   powershell -ExecutionPolicy Bypass -File .\start-trial.ps1 -Reset   # wipe the trial data and start fresh
#   powershell -ExecutionPolicy Bypass -File .\start-trial.ps1 -Mobile  # also the phone app (Expo Go) on this Wi-Fi
#
# Uses its own database (backend\trial.sqlite3) and blob folder, so the dev
# database is never touched. Demo accounts (seed_demo):
#   ahmed / Ahmed@12345     mohamed / Mohamed@12345     sara / Sara@12345
#   manager / Manager@12345 (branch manager - announcements, reports)
#   admin / Admin@12345     (system admin - employees and org structure)
# Branch follow-up (seed_branch_demo, password <Username>@12345, e.g. Executive@12345):
#   manager (Riyadh) / manager2 (Jeddah) / manager3 (Dammam) - branch managers
#   finance / training / marketing / office - Riyadh department heads; ahmed - witness
#   regional - regional manager of the three; executive - executive director
#   seed_branch_meetings then fills this month's meetings up to yesterday; today stays
#   open and the meeting window is the whole day, so you can start it and write the minutes.
#
# IMPORTANT: use a SEPARATE browser or browser profile per account (e.g. Chrome
# for ahmed, Edge for mohamed). Each browser profile is one "device" holding
# that user's private keys; switching accounts in the same profile mixes them.
#
# -Mobile: the backend listens on the local network and Expo starts with the app
# pointed at it (EXPO_PUBLIC_API_BASE, honoured in development only, so an OTA
# update can never carry it). The phone must be on the same Wi-Fi, with Expo Go
# (SDK 58) installed; allow Python through the Windows firewall when asked.
param([switch]$Reset, [switch]$Mobile)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$py = Join-Path $root '.venv\Scripts\python.exe'
$db = Join-Path $root 'backend\trial.sqlite3'
$blobs = Join-Path $root 'backend\var\trial-blobs'

if (-not (Test-Path $py)) { throw "Python venv not found at $py (see AGENTS.md)" }

# Child processes inherit these.
$env:DATABASE_URL = 'sqlite:///' + ($db -replace '\\', '/')
$env:ENCRYPTED_BLOB_ROOT = $blobs
$env:PYTHONWARNINGS = 'ignore'

function Test-Port([int]$port) {
    return [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}

if (Test-Port 8000) {
    Write-Host "Port 8000 is busy - stop the running backend first (it may be an older version)." -ForegroundColor Yellow
    Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
        Where-Object { $_.CommandLine -like '*runserver*8000*' } |
        ForEach-Object { Write-Host ("  PID {0}: {1}" -f $_.ProcessId, $_.CommandLine) }
    exit 1
}

if ($Reset) {
    Write-Host 'Resetting trial data...'
    Remove-Item -Force -ErrorAction SilentlyContinue $db
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $blobs
    # New accounts get new ids, and the browser keeps one local key store per
    # user id, so stale keys from the previous run are simply never opened.
}

$fresh = -not (Test-Path $db)
Push-Location (Join-Path $root 'backend')
try {
    & $py manage.py migrate -v 0
    if ($fresh) {
        & $py manage.py seed_demo | Out-Null
        Write-Host 'Trial database created with demo accounts.'
    }
    # Runs once per trial database (a later run does nothing), so older trial DBs get it too.
    & $py manage.py seed_branch_demo
    # This month's meetings, weekly reports, trainers and marketers (once; sqlite + DEBUG only).
    & $py manage.py seed_branch_meetings
} finally { Pop-Location }

$bind = '127.0.0.1:8000'
$lan = $null
if ($Mobile) {
    # The address of the adapter that has a default gateway (the Wi-Fi or cable to the router).
    $lan = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } |
        ForEach-Object { $_.IPv4Address.IPAddress } | Where-Object { $_ -notlike '169.254.*' } | Select-Object -First 1
    if (-not $lan) { throw 'No local network address found - connect this PC to the Wi-Fi first.' }
    $bind = '0.0.0.0:8000'
}

Write-Host "Starting backend on http://localhost:8000 ..."
Start-Process powershell -WorkingDirectory (Join-Path $root 'backend') -ArgumentList @(
    '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle='backend (trial)'; & '$py' manage.py runserver $bind"
)

if ($Mobile) {
    $api = "http://${lan}:8000/api/v1"
    Write-Host "Starting Expo for the phone app (API $api) ..."
    Start-Process powershell -WorkingDirectory (Join-Path $root 'mobile') -ArgumentList @(
        '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle='expo (trial)'; `$env:EXPO_PUBLIC_API_BASE='$api'; npx expo start --lan --clear"
    )
}

if (-not (Test-Port 5173)) {
    Write-Host 'Starting frontend on http://localhost:5173 ...'
    Start-Process powershell -WorkingDirectory (Join-Path $root 'frontend') -ArgumentList @(
        '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle='frontend'; npm run dev"
    )
} else {
    Write-Host 'Frontend already running on http://localhost:5173'
}

Start-Sleep -Seconds 4
Start-Process 'http://localhost:5173'
Write-Host ''
Write-Host 'Accounts: ahmed/Ahmed@12345  mohamed/Mohamed@12345  sara/Sara@12345  manager/Manager@12345  admin/Admin@12345'
Write-Host 'One browser (or profile) per account.' -ForegroundColor Cyan
if ($Mobile) {
    Write-Host ''
    Write-Host "Phone: same Wi-Fi as this PC, open Expo Go and scan the QR code in the 'expo (trial)' window." -ForegroundColor Cyan
    Write-Host "Check from the phone's browser first: http://${lan}:8000/api/v1/auth/login/ should open (a 'Method Not Allowed' page means it works)." -ForegroundColor Cyan
}
