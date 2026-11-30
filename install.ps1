# Rularr – one place to rule them all. Installation för Windows (Docker Desktop).
# Installerar Jellyfin, Seerr, Radarr, Sonarr, Prowlarr, Bazarr, qBittorrent och Rularr.
#
#   Öppna PowerShell och kör:
#   irm https://raw.githubusercontent.com/linusnyren/rularr/main/install.ps1 | iex
#
# Valfria variabler: $env:RULARR_DIR, $env:RULARR_MEDIA_DIR, $env:RULARR_MODE (web|cli),
#                    $env:RULARR_INSTALLER_IMAGE, $env:RULARR_IMAGE, $env:INSTALLER_PORT
# Fungerar i Windows PowerShell 5.1 och PowerShell 7.

function Install-Rularr {
  $ErrorActionPreference = 'Stop'
  $Owner = 'linusnyren'
  $InstallerImage = if ($env:RULARR_INSTALLER_IMAGE) { $env:RULARR_INSTALLER_IMAGE } else { "ghcr.io/$Owner/rularr-installer:latest" }
  $RularrImage = if ($env:RULARR_IMAGE) { $env:RULARR_IMAGE } else { "ghcr.io/$Owner/rularr:latest" }
  $Port = if ($env:INSTALLER_PORT) { $env:INSTALLER_PORT } else { '8590' }

  function Say($t) { Write-Host "  $t" }
  function Bold($t) { Write-Host $t -ForegroundColor White }
  function Fail($t) { Write-Host "x $t" -ForegroundColor Red; throw 'RularrAvbrott' }
  function Ask($q, $def) {
    $s = if ($def) { "$q [$def]" } else { $q }
    $a = Read-Host $s
    if ([string]::IsNullOrWhiteSpace($a)) { return $def } else { return $a.Trim() }
  }
  function Test-DockerRunning {
    try { $null = docker info --format '{{.ServerVersion}}' 2>$null; return ($LASTEXITCODE -eq 0) } catch { return $false }
  }

  Write-Host ''
  Write-Host '   RULARR' -ForegroundColor Yellow
  Write-Host '   one place to rule them all' -ForegroundColor DarkYellow
  Write-Host ''

  # ------------------------------------------------------------ Docker Desktop
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Bold 'Docker Desktop behövs men är inte installerat.'
    if ((Get-Command winget -ErrorAction SilentlyContinue) -and ((Ask 'Installera Docker Desktop nu? (j/n)' 'j') -eq 'j')) {
      winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements
      Write-Host ''
      Bold 'Docker Desktop är installerat.'
      Say 'Starta om datorn om Windows ber om det, öppna Docker Desktop och godkänn villkoren.'
      Say 'Kör sedan samma kommando igen:'
      Say 'irm https://raw.githubusercontent.com/linusnyren/rularr/main/install.ps1 | iex'
      return
    }
    Fail 'Installera Docker Desktop från https://www.docker.com/products/docker-desktop/ och kör kommandot igen.'
  }
  if (-not (Test-DockerRunning)) {
    $exe = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (Test-Path $exe) {
      Say 'Startar Docker Desktop …'
      Start-Process $exe
      $deadline = (Get-Date).AddMinutes(3)
      while (-not (Test-DockerRunning) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 3 }
    }
    if (-not (Test-DockerRunning)) { Fail 'Docker Desktop kör inte. Starta det (vänta tills valen i fönstret är gröna) och kör kommandot igen.' }
  }
  $osType = docker info --format '{{.OSType}}' 2>$null
  if ($osType -ne 'linux') { Fail 'Docker Desktop kör Windows-containrar. Högerklicka på Docker-ikonen och välj "Switch to Linux containers", kör sedan igen.' }
  $null = docker compose version 2>$null
  if ($LASTEXITCODE -ne 0) { Fail 'Docker Compose saknas – uppdatera Docker Desktop.' }
  Say ("Docker " + (docker version --format '{{.Server.Version}}' 2>$null) + " med Compose")

  # ------------------------------------------------------------ mappar och läge
  $dir = if ($env:RULARR_DIR) { $env:RULARR_DIR } else { Ask 'Installationsmapp (inställningar och docker-compose.yml)' (Join-Path $env:USERPROFILE 'rularr') }
  $dir = [System.IO.Path]::GetFullPath($dir)
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  Say "Installerar i $dir"
  $mediaDefault = if ($env:RULARR_MEDIA_DIR) { $env:RULARR_MEDIA_DIR } else { Join-Path $env:USERPROFILE 'Media' }

  $mode = $env:RULARR_MODE
  if (-not $mode) {
    Write-Host ''
    Bold 'Hur vill du installera?'
    Say '1) I webbläsaren – en guide som visar allt steg för steg (rekommenderas)'
    Say '2) Här i PowerShell'
    $mode = if ((Ask 'Välj' '1') -eq '2') { 'cli' } else { 'web' }
  }

  # datorns adress i hemnätet (för länkarna i slutet) och tidszon
  $hostIp = 'localhost'
  try {
    $ip = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
      Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' -and $_.InterfaceAlias -notmatch 'vEthernet|WSL|Loopback|Docker' } |
      Sort-Object -Property @{ Expression = { if ($_.PrefixOrigin -eq 'Dhcp') { 0 } else { 1 } } } | Select-Object -First 1
    if ($ip) { $hostIp = $ip.IPAddress }
  } catch {}
  $tz = 'Europe/Stockholm'
  try {
    $iana = $null
    if ([System.TimeZoneInfo]::TryConvertWindowsIdToIanaId((Get-TimeZone).Id, [ref]$iana)) { $tz = $iana }
  } catch {
    $map = @{ 'W. Europe Standard Time' = 'Europe/Stockholm'; 'Central Europe Standard Time' = 'Europe/Budapest'; 'Romance Standard Time' = 'Europe/Paris'
              'GMT Standard Time' = 'Europe/London'; 'FLE Standard Time' = 'Europe/Helsinki'; 'Eastern Standard Time' = 'America/New_York'
              'Central Standard Time' = 'America/Chicago'; 'Pacific Standard Time' = 'America/Los_Angeles'; 'UTC' = 'Etc/UTC' }
    $id = (Get-TimeZone).Id
    if ($map.ContainsKey($id)) { $tz = $map[$id] }
  }

  docker pull -q $InstallerImage 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) { Say "(kunde inte hämta $InstallerImage – använder lokal version om den finns)" }

  # installationsmappen monteras på /rularr; installern får veta datorns sökväg (C:/Users/…) separat
  $hostDir = $dir -replace '\\', '/'
  $dockerArgs = @('run', '--rm', '--name', 'rularr-installer',
    '-v', '/var/run/docker.sock:/var/run/docker.sock', '-v', "${dir}:/rularr",
    '-e', 'RULARR_DIR=/rularr', '-e', "RULARR_HOST_DIR=$hostDir", '-e', 'RULARR_HOST_OS=windows',
    '-e', "RULARR_MEDIA_DIR=$($mediaDefault -replace '\\', '/')", '-e', "RULARR_HOST=$hostIp", '-e', "TZ=$tz", '-e', "RULARR_IMAGE=$RularrImage")
  # för den som redan har tjänster på standardportarna, eller vill ha flera installationer
  if ($env:RULARR_PORT_OFFSET) { $dockerArgs += @('-e', "RULARR_PORT_OFFSET=$($env:RULARR_PORT_OFFSET)") }
  if ($env:RULARR_PROJECT) { $dockerArgs += @('-e', "RULARR_PROJECT=$($env:RULARR_PROJECT)") }

  Write-Host ''
  if ($mode -eq 'cli') {
    $tty = if ([Console]::IsInputRedirected) { '-i' } else { '-it' }   # svar via pipe fungerar också
    docker @dockerArgs $tty $InstallerImage cli
  } else {
    $url = "http://localhost:$Port"
    Bold "Guiden öppnas i webbläsaren: $url"
    Say '(stäng det här fönstret, eller tryck Ctrl+C, när installationen är klar)'
    Start-Job -ScriptBlock { param($u) Start-Sleep -Seconds 3; Start-Process $u } -ArgumentList $url | Out-Null
    docker @dockerArgs -p "${Port}:8590" $InstallerImage web
  }
  Write-Host ''
  Say "Tips: når du inte Rularr från mobilen? Tillåt Docker Desktop i Windows-brandväggen (privata nätverk)."
}

try { Install-Rularr } catch { if ($_.Exception.Message -ne 'RularrAvbrott') { Write-Host "x $($_.Exception.Message)" -ForegroundColor Red } }
