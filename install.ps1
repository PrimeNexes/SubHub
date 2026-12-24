# SubHub installer for Windows (PowerShell):
#   irm https://raw.githubusercontent.com/PrimeNexes/SubHub/main/install.ps1 | iex
# Gets the repo (or uses this checkout), puts `subhub` on PATH and finds your AI accounts. It connects no agent on its own: it lists the
# ones it finds, and you pick with `subhub connect <agent>`. To do it in one go, first: $env:SUBHUB_CONNECT = 'claude,codex'   (or all)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Error 'SubHub needs Node.js 18 or newer: https://nodejs.org (winget install OpenJS.NodeJS.LTS)'; exit 1 }
$here = if ($PSCommandPath) { Split-Path -Parent $PSCommandPath } else { $null }
if ($here -and (Test-Path (Join-Path $here 'plugins/subhub/bin/subhub.mjs'))) { $src = $here }
else {
  $src = Join-Path $HOME '.subhub/src'
  if ((Test-Path (Join-Path $src '.git')) -and (Get-Command git -ErrorAction SilentlyContinue)) {
    git -C $src pull -q --ff-only
    if ($LASTEXITCODE) { throw 'SubHub: git could not get the current version.' }   # PowerShell does not stop at a failed program by itself
  }
  elseif (Get-Command git -ErrorAction SilentlyContinue) {
    if (Test-Path $src) { Remove-Item -Recurse -Force $src }
    git clone -q --depth 1 https://github.com/PrimeNexes/SubHub.git $src
    if ($LASTEXITCODE) { throw 'SubHub: git could not download it.' }
  }
  else {
    $zip = Join-Path $env:TEMP 'subhub.zip'; $tmp = Join-Path $env:TEMP 'subhub-src'
    Invoke-WebRequest https://codeload.github.com/PrimeNexes/SubHub/zip/refs/heads/main -OutFile $zip
    if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }; Expand-Archive $zip $tmp
    if (Test-Path $src) { Remove-Item -Recurse -Force $src }
    New-Item -ItemType Directory -Force (Split-Path -Parent $src) | Out-Null   # Move-Item doesn't make the folder above
    Move-Item (Join-Path $tmp 'SubHub-main') $src
  }
}
node (Join-Path $src 'plugins/subhub/bin/subhub.mjs') install
