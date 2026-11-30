# Rularr – one place to rule them all. Installer for Windows (Docker Desktop).
# Installs Jellyfin, Seerr, Radarr, Sonarr, Prowlarr, Bazarr, qBittorrent and Rularr.
#
#   Open PowerShell and run:
#   irm https://raw.githubusercontent.com/linusnyren/rularr/main/install.ps1 | iex
#
# Valfria variabler: $env:RULARR_DIR, $env:RULARR_MEDIA_DIR, $env:RULARR_MODE (web|cli),
#                    $env:RULARR_INSTALLER_IMAGE, $env:RULARR_IMAGE, $env:INSTALLER_PORT
# Works in Windows PowerShell 5.1 and PowerShell 7.

function Install-Rularr {
  $ErrorActionPreference = 'Stop'
  $Owner = 'linusnyren'
  $InstallerImage = if ($env:RULARR_INSTALLER_IMAGE) { $env:RULARR_INSTALLER_IMAGE } else { "ghcr.io/$Owner/rularr-installer:latest" }
  $RularrImage = if ($env:RULARR_IMAGE) { $env:RULARR_IMAGE } else { "ghcr.io/$Owner/rularr:latest" }
  $Port = if ($env:INSTALLER_PORT) { $env:INSTALLER_PORT } else { '8590' }

  # language: Swedish if Windows is in Swedish, otherwise English
  $Loc = if ($env:RULARR_LANG) { $env:RULARR_LANG } else { (Get-Culture).Name }
  $Sv = $Loc -like 'sv*'
  function M($s, $e) { if ($Sv) { $s } else { $e } }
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
    Bold (M 'Docker Desktop behövs men är inte installerat.' 'Docker Desktop is required but not installed.')
    if ((Get-Command winget -ErrorAction SilentlyContinue) -and ((Ask (M 'Installera Docker Desktop nu? (j/n)' 'Install Docker Desktop now? (y/n)') (M 'j' 'y')) -match '^[jy]')) {
      winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements
      Write-Host ''
      Bold (M 'Docker Desktop är installerat.' 'Docker Desktop is installed.')
      Say (M 'Starta om datorn om Windows ber om det, öppna Docker Desktop och godkänn villkoren.' 'Restart the computer if Windows asks you to, open Docker Desktop and accept the terms.')
      Say (M 'Kör sedan samma kommando igen:' 'Then run the same command again:')
      Say 'irm https://raw.githubusercontent.com/linusnyren/rularr/main/install.ps1 | iex'
      return
    }
    Fail (M 'Installera Docker Desktop från https://www.docker.com/products/docker-desktop/ och kör kommandot igen.' 'Install Docker Desktop from https://www.docker.com/products/docker-desktop/ and run the command again.')
  }
  if (-not (Test-DockerRunning)) {
    $exe = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (Test-Path $exe) {
      Say (M 'Startar Docker Desktop …' 'Starting Docker Desktop …')
      Start-Process $exe
      $deadline = (Get-Date).AddMinutes(3)
      while (-not (Test-DockerRunning) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 3 }
    }
    if (-not (Test-DockerRunning)) { Fail (M 'Docker Desktop kör inte. Starta det (vänta tills valen i fönstret är gröna) och kör kommandot igen.' "Docker Desktop isn't running. Start it (wait until it says it's running) and run the command again.") }
  }
  $osType = docker info --format '{{.OSType}}' 2>$null
  if ($osType -ne 'linux') { Fail (M 'Docker Desktop kör Windows-containrar. Högerklicka på Docker-ikonen och välj "Switch to Linux containers", kör sedan igen.' 'Docker Desktop is running Windows containers. Right-click the Docker icon, choose "Switch to Linux containers" and run again.') }
  $null = docker compose version 2>$null
  if ($LASTEXITCODE -ne 0) { Fail (M 'Docker Compose saknas – uppdatera Docker Desktop.' 'Docker Compose is missing – update Docker Desktop.') }
  Say ("Docker " + (docker version --format '{{.Server.Version}}' 2>$null) + (M ' med Compose' ' with Compose'))

  # ------------------------------------------------------------ folders and mode
  $dir = if ($env:RULARR_DIR) { $env:RULARR_DIR } else { Ask (M 'Installationsmapp (inställningar och docker-compose.yml)' 'Install folder (settings and docker-compose.yml)') (Join-Path $env:USERPROFILE 'rularr') }
  $dir = [System.IO.Path]::GetFullPath($dir)
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  Say ((M 'Installerar i ' 'Installing in ') + $dir)
  $mediaDefault = if ($env:RULARR_MEDIA_DIR) { $env:RULARR_MEDIA_DIR } else { Join-Path $env:USERPROFILE 'Media' }

  $mode = $env:RULARR_MODE
  if (-not $mode) {
    Write-Host ''
    Bold (M 'Hur vill du installera?' 'How do you want to install?')
    Say (M '1) I webbläsaren – en guide som visar allt steg för steg (rekommenderas)' '1) In the browser – a guide that shows everything step by step (recommended)')
    Say (M '2) Här i PowerShell' '2) Here in PowerShell')
    $mode = if ((Ask (M 'Välj' 'Choose') '1') -eq '2') { 'cli' } else { 'web' }
  }

  # the computer's address on the home network (for the links at the end) and time zone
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
  if ($LASTEXITCODE -ne 0) { Say ((M '(kunde inte hämta ' "(couldn't download ") + $InstallerImage + (M ' – använder lokal version om den finns)' ' – using a local copy if there is one)')) }

  # the install folder is mounted at /rularr; the installer is told the computer's path (C:/Users/…) separately
  $hostDir = $dir -replace '\\', '/'
  $dockerArgs = @('run', '--rm', '--name', 'rularr-installer',
    '-v', '/var/run/docker.sock:/var/run/docker.sock', '-v', "${dir}:/rularr",
    '-e', 'RULARR_DIR=/rularr', '-e', "RULARR_HOST_DIR=$hostDir", '-e', 'RULARR_HOST_OS=windows',
    '-e', "RULARR_MEDIA_DIR=$($mediaDefault -replace '\\', '/')", '-e', "RULARR_HOST=$hostIp", '-e', "TZ=$tz", '-e', "RULARR_IMAGE=$RularrImage", '-e', "RULARR_LANG=$Loc")
  # for those who already have services on the default ports, or want several installs
  if ($env:RULARR_PORT_OFFSET) { $dockerArgs += @('-e', "RULARR_PORT_OFFSET=$($env:RULARR_PORT_OFFSET)") }
  if ($env:RULARR_PROJECT) { $dockerArgs += @('-e', "RULARR_PROJECT=$($env:RULARR_PROJECT)") }

  Write-Host ''
  if ($mode -eq 'cli') {
    $tty = if ([Console]::IsInputRedirected) { '-i' } else { '-it' }   # answers via a pipe work too
    docker @dockerArgs $tty $InstallerImage cli
  } else {
    $url = "http://localhost:$Port"
    Bold ((M 'Guiden öppnas i webbläsaren: ' 'The guide opens in your browser: ') + $url)
    Say (M '(stäng det här fönstret, eller tryck Ctrl+C, när installationen är klar)' '(close this window, or press Ctrl+C, when the installation is done)')
    Start-Job -ScriptBlock { param($u) Start-Sleep -Seconds 3; Start-Process $u } -ArgumentList $url | Out-Null
    docker @dockerArgs -p "${Port}:8590" $InstallerImage web
  }
  Write-Host ''
  Say (M 'Tips: når du inte Rularr från mobilen? Tillåt Docker Desktop i Windows-brandväggen (privata nätverk).' "Tip: can't reach Rularr from your phone? Allow Docker Desktop in Windows Firewall (private networks).")
}

try { Install-Rularr } catch { if ($_.Exception.Message -ne 'RularrAvbrott') { Write-Host "x $($_.Exception.Message)" -ForegroundColor Red } }
