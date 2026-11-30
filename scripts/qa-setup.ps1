# Installs the tools REO's Full QA uses, for the current Windows user. Safe to run again.
#   powershell -ExecutionPolicy Bypass -File scripts/qa-setup.ps1            install what is missing
#   powershell -ExecutionPolicy Bypass -File scripts/qa-setup.ps1 -CheckOnly only report
#   add -SkipCua to leave out cua-driver
#   -Json   print one JSON line per step: {"tool":..,"state":running|ready|installed|missing|failed,"note":..}
#   -Only a,b   handle only these tools (by name, e.g. gitleaks,msedgedriver). REO passes only names from this manifest.
# Versions are pinned in scripts/qa-tools.json. Kept ASCII: Windows PowerShell 5.1 reads it.
[CmdletBinding()]
param([switch]$CheckOnly, [switch]$SkipCua, [switch]$Json, [string[]]$Only = @())

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# With -File, PowerShell passes "a,b" as one string, so split it here.
$Only = @($Only | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })

$repo = Split-Path -Parent $PSScriptRoot
$tools = Get-Content -Raw (Join-Path $PSScriptRoot 'qa-tools.json') | ConvertFrom-Json
$toolDir = Join-Path $env:LOCALAPPDATA 'SPIL-REO\qa-tools'
New-Item -ItemType Directory -Force $toolDir | Out-Null
$results = New-Object System.Collections.ArrayList

function Update-SessionPath {
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $env:Path = "$machine;$user"
}

function Add-UserPath([string]$Dir) {
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (($user -split ';') -notcontains $Dir) {
    [Environment]::SetEnvironmentVariable('Path', (($user.TrimEnd(';')) + ';' + $Dir), 'User')
  }
  Update-SessionPath
}

function Write-Step([string]$Name, [string]$State, [string]$Note) {
  if ($Json) { Write-Output ([pscustomobject]@{ tool = $Name; state = $State; note = $Note } | ConvertTo-Json -Compress) }
}

function Test-Tool([string]$Command) { [bool](Get-Command $Command -ErrorAction SilentlyContinue) }

# One failed tool must not stop the others; Full QA skips what is missing.
function Install-Step([string]$Name, [scriptblock]$Present, [scriptblock]$Install) {
  $key = ($Name -split ' ')[0]
  if ($Only.Count -gt 0 -and ($Only -notcontains $Name) -and ($Only -notcontains $key)) { return }
  try {
    if (& $Present) { [void]$results.Add([pscustomobject]@{ Tool = $Name; State = 'ready'; Note = '' }); Write-Step $key 'ready' ''; return }
    if ($CheckOnly) { [void]$results.Add([pscustomobject]@{ Tool = $Name; State = 'missing'; Note = '' }); Write-Step $key 'missing' ''; return }
    if ($Json) { Write-Step $key 'running' '' } else { Write-Host "Installing $Name ..." }
    & $Install | Out-Null
    Update-SessionPath
    if (& $Present) { [void]$results.Add([pscustomobject]@{ Tool = $Name; State = 'installed'; Note = '' }); Write-Step $key 'installed' '' }
    else { [void]$results.Add([pscustomobject]@{ Tool = $Name; State = 'failed'; Note = 'not found after install; try a new terminal' }); Write-Step $key 'failed' 'not found after install; try a new terminal' }
  } catch {
    [void]$results.Add([pscustomobject]@{ Tool = $Name; State = 'failed'; Note = $_.Exception.Message })
    Write-Step $key 'failed' $_.Exception.Message
  }
}

function Get-VerifiedAsset($Spec, [string]$Dir) {
  $base = "https://github.com/$($Spec.repo)/releases/download/$($Spec.tag)"
  $file = Join-Path $Dir $Spec.asset
  $sums = Join-Path $Dir $Spec.checksums
  Invoke-WebRequest -UseBasicParsing "$base/$($Spec.asset)" -OutFile $file
  Invoke-WebRequest -UseBasicParsing "$base/$($Spec.checksums)" -OutFile $sums
  $line = Get-Content $sums | Where-Object { $_ -match ('\s\*?' + [regex]::Escape($Spec.asset) + '\s*$') } | Select-Object -First 1
  if (-not $line) { throw "no checksum published for $($Spec.asset)" }
  $expected = ($line.Trim() -split '\s+')[0].ToLowerInvariant()
  $actual = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLowerInvariant()
  if ($expected -ne $actual) { Remove-Item $file -Force; throw "checksum mismatch for $($Spec.asset)" }
  $file
}

Update-SessionPath
if (($env:Path -split ';') -notcontains $toolDir) { if ($CheckOnly) { $env:Path += ";$toolDir" } else { Add-UserPath $toolDir } }

# npm install only makes sense in a source checkout. An installed REO has no package.json to install from.
$isCheckout = (Test-Path (Join-Path $repo 'package.json')) -and (Test-Path (Join-Path $repo '.git'))
# A checkout needs its own Node. An installed REO brings one. Git is installed below if missing.
if ($isCheckout -and -not $CheckOnly) {
  foreach ($need in 'node', 'npm') {
    if (-not (Test-Tool $need)) { throw "$need is required first. Install Node.js 24 or later, then run this again." }
  }
}
if ($isCheckout) { Install-Step 'npm packages' { (Test-Path (Join-Path $repo 'node_modules\playwright-core')) -and (Test-Path (Join-Path $repo 'node_modules\selenium-webdriver')) -and (Test-Path (Join-Path $repo 'node_modules\axe-core')) } {
  Push-Location $repo
  try { & npm.cmd install; if ($LASTEXITCODE -ne 0) { throw "npm install exit $LASTEXITCODE" } } finally { Pop-Location }
} }

foreach ($t in $tools.winget) {
  Install-Step $t.name { Test-Tool $t.command } {
    & winget install --id $t.id -e --version $t.version --accept-package-agreements --accept-source-agreements --disable-interactivity
    if ($LASTEXITCODE -ne 0) { throw "winget exit $LASTEXITCODE" }
  }
}

# A tool installed with uv needs uv first, even when only the tool was picked.
if ($Only.Count -gt 0 -and @($tools.uv | Where-Object { $Only -contains $_.name }).Count -gt 0) { $Only += 'uv' }

Install-Step 'uv' { Test-Tool 'uv' } {
  & winget install --id astral-sh.uv -e --accept-package-agreements --accept-source-agreements --disable-interactivity
  if ($LASTEXITCODE -ne 0) { throw "winget exit $LASTEXITCODE" }
}

foreach ($t in $tools.uv) {
  Install-Step $t.name { Test-Tool $t.command } {
    & uv tool install "$($t.package)==$($t.version)"
    if ($LASTEXITCODE -ne 0) { throw "uv exit $LASTEXITCODE" }
    $bin = (& uv tool dir --bin | Select-Object -First 1)
    Add-UserPath $bin
  }
}

foreach ($t in $tools.github) {
  Install-Step $t.name { Test-Tool $t.command } {
    $tmp = Join-Path $env:TEMP ('reo-qa-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory $tmp | Out-Null
    try {
      $file = Get-VerifiedAsset $t $tmp
      $target = Join-Path $toolDir "$($t.command).exe"
      if ($file -like '*.zip') {
        $out = Join-Path $tmp 'unzipped'
        Expand-Archive $file $out
        Copy-Item (Join-Path $out "$($t.command).exe") $target
      } else { Copy-Item $file $target }
    } finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

# Selenium needs a driver matching this PC's WebView2 runtime, so the version is read, not pinned.
$webViewKeys = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
  'HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
$webView = $webViewKeys | ForEach-Object { (Get-ItemProperty $_ -ErrorAction SilentlyContinue).pv } | Where-Object { $_ } | Select-Object -First 1
$driver = Join-Path $toolDir 'msedgedriver.exe'
Install-Step "msedgedriver ($webView)" { (Test-Path $driver) -and ((& $driver --version) -match [regex]::Escape($webView)) } {
  if (-not $webView) { throw 'WebView2 runtime not found' }
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'win64' }
  $tmp = Join-Path $env:TEMP ('reo-qa-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory $tmp | Out-Null
  try {
    Invoke-WebRequest -UseBasicParsing "https://msedgedriver.microsoft.com/$webView/edgedriver_$arch.zip" -OutFile "$tmp\driver.zip"
    Expand-Archive "$tmp\driver.zip" "$tmp\out"
    $signature = Get-AuthenticodeSignature "$tmp\out\msedgedriver.exe"
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Microsoft') { throw 'msedgedriver is not signed by Microsoft' }
    Copy-Item "$tmp\out\msedgedriver.exe" $driver -Force
  } finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}

if (-not $SkipCua) {
  Install-Step 'cua-driver' { Test-Tool 'cua-driver' } {
    # The vendor installer checks SHA256 and its own code signature. It is run with
    # autostart (a logon task with admin rights), agent-client wiring, self-test and
    # telemetry all switched off. REO starts its own cua-driver mcp per run; no daemon is needed
    $env:CUA_DRIVER_RS_TELEMETRY_ENABLED = '0'
    $env:CUA_DRIVER_NO_CONNECT = '1'
    $env:CUA_DRIVER_NO_TEST = '1'
    $tmp = Join-Path $env:TEMP ('reo-cua-' + [guid]::NewGuid().ToString('N') + '.ps1')
    Invoke-WebRequest -UseBasicParsing $tools.cuaDriver.installer -OutFile $tmp
    try {
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $tmp -NoAutoStart -NoConnect -NoTest
      if ($LASTEXITCODE -ne 0) { throw "cua installer exit $LASTEXITCODE" }
      Update-SessionPath
      & cua-driver telemetry disable | Out-Null
    } finally { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
  }
}

if (-not $Json) { $results | Format-Table -AutoSize -Wrap }
if ($results | Where-Object { $_.State -in 'failed', 'missing' }) { exit 1 }
