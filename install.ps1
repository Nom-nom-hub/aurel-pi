# Install the latest AUREL release on Windows x64. No administrator rights are needed.
$ErrorActionPreference = "Stop"

$repo = if ($env:AUREL_REPO) { $env:AUREL_REPO } else { "Nom-nom-hub/aurel-pi" }
$installDir = if ($env:AUREL_INSTALL_DIR) { $env:AUREL_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\aurel" }

$arch = $env:PROCESSOR_ARCHITECTURE
if ($arch -and $arch -ne "AMD64") {
  throw "aurel: unsupported architecture $arch (supported: Windows x64)"
}

$platform = "win-x64"
$baseUrl = "https://github.com/$repo/releases/latest/download"
$archive = "aurel-$platform.zip"
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("aurel-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmp | Out-Null

try {
  $archivePath = Join-Path $tmp $archive
  $sumsPath = Join-Path $tmp "SHA256SUMS"
  Write-Host "Downloading $baseUrl/$archive ..."
  Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$archive" -OutFile $archivePath
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/SHA256SUMS.txt" -OutFile $sumsPath
  } catch {
    Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/SHA256SUMS" -OutFile $sumsPath
  }

  $line = Get-Content -LiteralPath $sumsPath |
    Where-Object { ($_ -split "\s+", 2)[1].TrimStart("*") -eq $archive } |
    Select-Object -First 1
  if (-not $line) { throw "No checksum for $archive in SHA256SUMS" }

  $expected = (($line -split "\s+")[0]).ToLowerInvariant()
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $archivePath).Hash.ToLowerInvariant()
  if ($actual -ne $expected) {
    throw "Checksum mismatch for $archive (expected $expected, got $actual)"
  }

  $extractDir = Join-Path $tmp "extract"
  Expand-Archive -LiteralPath $archivePath -DestinationPath $extractDir -Force
  $src = Join-Path $extractDir "aurel"
  if (-not (Test-Path -LiteralPath (Join-Path $src "aurel.exe"))) {
    throw "Archive did not contain aurel/aurel.exe"
  }

  New-Item -ItemType Directory -Path $installDir -Force | Out-Null
  Copy-Item -Path (Join-Path $src "*") -Destination $installDir -Recurse -Force

  # Add the install directory to the user PATH. This does not need admin rights.
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $entries = @()
  if ($userPath) {
    $entries = $userPath.Split(";", [System.StringSplitOptions]::RemoveEmptyEntries)
  }
  $already = $entries | Where-Object { $_.TrimEnd("\") -ieq $installDir.TrimEnd("\") } | Select-Object -First 1
  if (-not $already) {
    $newPath = if ($userPath) { "$userPath;$installDir" } else { $installDir }
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
  }
  $env:Path = "$installDir;$env:Path"

  Write-Host "Installed $(& (Join-Path $installDir "aurel.exe") --version)"
  Write-Host "Open a new terminal to run aurel."
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
