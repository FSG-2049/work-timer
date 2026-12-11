# Builds app\dist\Work-Timer-Premiere-Panel-<version>.zip: Install.cmd, Uninstall.cmd and the panel files.
$root = Split-Path $PSScriptRoot
$version = (Get-Content (Join-Path $root 'app\package.json') -Raw | ConvertFrom-Json).version
$stage = Join-Path ([IO.Path]::GetTempPath()) "wt-panel-$version"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force (Join-Path $stage 'panel') | Out-Null
Copy-Item (Join-Path $root 'premiere-panel\*') (Join-Path $stage 'panel') -Recurse
Copy-Item (Join-Path $root 'panel-installer\*.cmd') $stage
$out = Join-Path $root "app\dist\Work-Timer-Premiere-Panel-$version.zip"
New-Item -ItemType Directory -Force (Split-Path $out) | Out-Null
if (Test-Path $out) { Remove-Item $out }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $out
Remove-Item $stage -Recurse -Force
Write-Host "Built $out"
