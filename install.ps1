<#
.SYNOPSIS
Zero-dependency PowerShell 5.1+/7+ installer & CLI for Claude Studio (agy-claude-studio).
Supports: install, uninstall, status, check-update, update.
Never reads ~/.gemini/antigravity/daemon/*.json or scans language_server tokens.
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [ValidateSet('install', 'uninstall', 'status', 'check-update', 'update')]
  [string]$Command = 'install',

  [string]$Version = '',
  [string]$ArchivePath = '',
  [string]$SourceDir = '',
  [string]$InstallDir = '',
  [switch]$Json,
  [switch]$Silent
)

$ErrorActionPreference = 'Stop'
$RepoOwner = 'eosglyph'
$RepoName = 'agy-claude-studio'
$PluginId = 'agy-claude-studio'

function Get-SystemPaths {
  $testRoot = $env:AGY_CS_TEST_SYSTEM_ROOT
  $baseHome = if ($testRoot -and $testRoot.Trim()) { [System.IO.Path]::GetFullPath($testRoot.Trim()) } else { $HOME }
  $geminiRoot = Join-Path $baseHome '.gemini'
  $defaultInstall = Join-Path (Join-Path (Join-Path $geminiRoot 'config') 'plugins') $PluginId
  return @{
    HomeDir = $baseHome
    GeminiConfigPath = Join-Path (Join-Path $geminiRoot 'config') 'config.json'
    InstallDir = if ($InstallDir -and $InstallDir.Trim()) { [System.IO.Path]::GetFullPath($InstallDir.Trim()) } else { $defaultInstall }
    PluginDataDir = Join-Path (Join-Path (Join-Path $geminiRoot 'antigravity') 'plugin_data') $PluginId
    LegacyStyleDataDir = Join-Path (Join-Path (Join-Path $geminiRoot 'antigravity') 'plugin_data') 'agy-claude-style'
    IsSandbox = [bool]($testRoot -and $testRoot.Trim())
  }
}

function Read-JsonFileSafe([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return $null }
  try {
    $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    if ($raw.Length -gt 0 -and $raw[0] -eq [char]0xFEFF) { $raw = $raw.Substring(1) }
    return $raw | ConvertFrom-Json
  } catch {
    return $null
  }
}

function Write-JsonAtomic([string]$Path, $Obj) {
  $dir = Split-Path -Parent $Path
  if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $json = ($Obj | ConvertTo-Json -Depth 12) + "`n"
  $tmp = "$Path.tmp.$PID.$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
  [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $tmp -Destination $Path -Force
}

function Set-HostPluginEnabled([string]$ConfigPath, [bool]$Enabled) {
  $cfg = Read-JsonFileSafe $ConfigPath
  if ($null -eq $cfg) { $cfg = [PSCustomObject]@{} }
  if ($null -eq $cfg.plugins) {
    $cfg | Add-Member -NotePropertyName 'plugins' -NotePropertyValue ([PSCustomObject]@{}) -Force
  }
  $entry = [PSCustomObject]@{ enabled = $Enabled }
  $cfg.plugins | Add-Member -NotePropertyName $PluginId -NotePropertyValue $entry -Force
  if ($Enabled -and ($cfg.plugins.PSObject.Properties.Name -contains 'agy-claude-style')) {
    $cfg.plugins.'agy-claude-style' = [PSCustomObject]@{ enabled = $false }
  }
  Write-JsonAtomic $ConfigPath $cfg
}

function Remove-LegacyArtifacts($Paths) {
  $cleaned = @()
  $localApp = if ($Paths.IsSandbox) { Join-Path (Join-Path $Paths.HomeDir 'AppData') 'Local' } else { $env:LOCALAPPDATA }
  if ($localApp) {
    foreach ($dirName in @('AgyClaudeStudio', 'AgyClaudeStyle', 'ClaudeStudio')) {
      $d = Join-Path $localApp $dirName
      if (Test-Path -LiteralPath $d) {
        Get-ChildItem -LiteralPath $d -File -ErrorAction SilentlyContinue | Where-Object {
          $_.Name -match '-(installer|uninstaller|watcher)\.exe$'
        } | ForEach-Object {
          Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
          $cleaned += $_.FullName
        }
      }
    }
  }
  $desktop = Join-Path $Paths.HomeDir 'Desktop'
  foreach ($lnk in @('Claude Studio.lnk', 'Antigravity (Claude Studio).lnk', 'AGY Claude Style.lnk')) {
    $p = Join-Path $desktop $lnk
    if (Test-Path -LiteralPath $p) {
      Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
      $cleaned += $p
    }
  }
  if (-not $Paths.IsSandbox) {
    foreach ($regPath in @(
      'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\AgyClaudeStudio',
      'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\AgyClaudeStyle'
    )) {
      if (Test-Path $regPath) {
        Remove-Item -Path $regPath -Recurse -Force -ErrorAction SilentlyContinue
        $cleaned += $regPath
      }
    }
    foreach ($val in @('AgyClaudeStudio', 'AgyClaudeStyle', 'AgyClaudeStudioWatcher')) {
      Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name $val -ErrorAction SilentlyContinue
    }
  }
  return $cleaned
}

function Copy-PayloadSafe([string]$SourceRoot, [string]$DestRoot) {
  $protected = @('plugin_data', 'config.json', 'notify.json', 'wallpapers', '.git', 'node_modules')
  New-Item -ItemType Directory -Force -Path $DestRoot | Out-Null
  $count = 0
  Get-ChildItem -LiteralPath $SourceRoot -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($SourceRoot.Length).TrimStart('\', '/')
    $top = ($rel -split '[\\/]')[0]
    if ($protected -contains $top) { return }
    if ($rel -match '^scripts[\\/]ops[\\/]') { return }
    $dst = Join-Path $DestRoot $rel
    $parent = Split-Path -Parent $dst
    if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    Copy-Item -LiteralPath $_.FullName -Destination $dst -Force
    $count += 1
  }
  return $count
}

function Find-PluginRoot([string]$ExtractDir) {
  if (Test-Path -LiteralPath (Join-Path $ExtractDir 'plugin.json')) { return $ExtractDir }
  $sub = Get-ChildItem -LiteralPath $ExtractDir -Directory | Where-Object {
    Test-Path -LiteralPath (Join-Path $_.FullName 'plugin.json')
  } | Select-Object -First 1
  if ($sub) { return $sub.FullName }
  return $null
}

function Resolve-LatestVersion {
  if ($Version -and $Version.Trim()) { return $Version.Trim().TrimStart('v', 'V') }
  $headers = @{ 'User-Agent' = 'agy-claude-studio-installer'; 'Accept' = 'application/vnd.github+json' }
  $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$RepoOwner/$RepoName/releases/latest" -Headers $headers -TimeoutSec 10
  return ([string]$rel.tag_name).TrimStart('v', 'V')
}

$Paths = Get-SystemPaths

if ($Command -eq 'status') {
  $manifest = Read-JsonFileSafe (Join-Path $Paths.InstallDir 'plugin.json')
  $hostCfg = Read-JsonFileSafe $Paths.GeminiConfigPath
  $enabled = $false
  if ($hostCfg -and $hostCfg.plugins -and ($hostCfg.plugins.PSObject.Properties.Name -contains $PluginId)) {
    $enabled = ($hostCfg.plugins.$PluginId.enabled -ne $false)
  }
  $res = [PSCustomObject]@{
    installed = [bool]$manifest
    version = if ($manifest) { $manifest.version } else { $null }
    enabled = $enabled
    installDir = $Paths.InstallDir
    pluginDataDir = $Paths.PluginDataDir
  }
  if (-not $Silent) { Write-Output ($res | ConvertTo-Json -Depth 6) }
  exit 0
}

if ($Command -eq 'uninstall') {
  if (Test-Path -LiteralPath $Paths.InstallDir) {
    Remove-Item -LiteralPath $Paths.InstallDir -Recurse -Force
  }
  Set-HostPluginEnabled $Paths.GeminiConfigPath $false
  $cleaned = Remove-LegacyArtifacts $Paths
  $res = [PSCustomObject]@{
    ok = $true
    action = 'uninstall'
    installDir = $Paths.InstallDir
    preservedPluginData = $Paths.PluginDataDir
    legacyCleaned = $cleaned.Count
  }
  if (-not $Silent) { Write-Output ($res | ConvertTo-Json -Depth 6) }
  exit 0
}

if ($Command -eq 'check-update') {
  $manifest = Read-JsonFileSafe (Join-Path $Paths.InstallDir 'plugin.json')
  $cur = if ($manifest) { [string]$manifest.version } else { '0.0.0' }
  $latest = Resolve-LatestVersion
  $res = [PSCustomObject]@{
    ok = $true
    currentVersion = $cur
    latestVersion = $latest
    hasUpdate = ($latest -ne $cur)
  }
  if (-not $Silent) { Write-Output ($res | ConvertTo-Json -Depth 6) }
  exit 0
}

# install / update
$tmpRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-cs-ps-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmpRoot | Out-Null
try {
  $payloadRoot = ''
  if ($SourceDir -and $SourceDir.Trim()) {
    $payloadRoot = [System.IO.Path]::GetFullPath($SourceDir.Trim())
  } else {
    $zipFile = ''
    if ($ArchivePath -and $ArchivePath.Trim()) {
      $zipFile = [System.IO.Path]::GetFullPath($ArchivePath.Trim())
    } else {
      $ver = Resolve-LatestVersion
      $zipName = "Claude-Studio-v$ver-plugin.zip"
      $zipUrl = "https://github.com/$RepoOwner/$RepoName/releases/download/v$ver/$zipName"
      $sumsUrl = "https://github.com/$RepoOwner/$RepoName/releases/download/v$ver/SHA256SUMS.txt"
      $zipFile = Join-Path $tmpRoot $zipName
      Invoke-WebRequest -Uri $zipUrl -OutFile $zipFile -UseBasicParsing -TimeoutSec 60
      try {
        $sumsFile = Join-Path $tmpRoot 'SHA256SUMS.txt'
        Invoke-WebRequest -Uri $sumsUrl -OutFile $sumsFile -UseBasicParsing -TimeoutSec 20
        $expectedLine = Get-Content -LiteralPath $sumsFile | Where-Object { $_ -match [regex]::Escape($zipName) } | Select-Object -First 1
        if ($expectedLine) {
          $expectedHash = ($expectedLine -split '\s+')[0].ToLowerInvariant()
          $actualHash = (Get-FileHash -LiteralPath $zipFile -Algorithm SHA256).Hash.ToLowerInvariant()
          if ($expectedHash -and $actualHash -ne $expectedHash) {
            throw "SHA256 mismatch for $zipName (expected $expectedHash, got $actualHash)"
          }
        }
      } catch {
        if ($_.Exception.Message -like 'SHA256 mismatch*') { throw }
      }
    }
    $extractDir = Join-Path $tmpRoot 'extracted'
    Expand-Archive -LiteralPath $zipFile -DestinationPath $extractDir -Force
    $payloadRoot = Find-PluginRoot $extractDir
    if (-not $payloadRoot) { throw 'Archive missing valid plugin.json' }
  }

  $copied = Copy-PayloadSafe $payloadRoot $Paths.InstallDir
  New-Item -ItemType Directory -Force -Path $Paths.PluginDataDir | Out-Null
  $targetCfg = Join-Path $Paths.PluginDataDir 'config.json'
  if (-not (Test-Path -LiteralPath $targetCfg)) {
    foreach ($cand in @(
      (Join-Path $Paths.LegacyStyleDataDir 'config.json'),
      (Join-Path $Paths.InstallDir 'config.json')
    )) {
      if (Test-Path -LiteralPath $cand) {
        Copy-Item -LiteralPath $cand -Destination $targetCfg -Force
        break
      }
    }
  }
  Set-HostPluginEnabled $Paths.GeminiConfigPath $true
  $cleaned = Remove-LegacyArtifacts $Paths
  $installedManifest = Read-JsonFileSafe (Join-Path $Paths.InstallDir 'plugin.json')
  $res = [PSCustomObject]@{
    ok = $true
    action = $Command
    version = if ($installedManifest) { $installedManifest.version } else { 'unknown' }
    installDir = $Paths.InstallDir
    filesCopied = $copied
    legacyCleaned = $cleaned.Count
  }
  if (-not $Silent) { Write-Output ($res | ConvertTo-Json -Depth 6) }
} finally {
  Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
}
