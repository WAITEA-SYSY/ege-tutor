# Сборка нативного окна ЕГЭ-репетитора (Rust + Tauri, WebView2).
# Требуется Rust (rustup) и Visual Studio Build Tools; WebView2 Runtime уже есть в Windows 11.
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$root = Split-Path -Parent $here
$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if (Test-Path $cargoBin) { $env:Path = "$cargoBin;$env:Path" }
$cargo = Join-Path $cargoBin 'cargo.exe'
if (-not (Test-Path $cargo)) { $cargo = 'cargo' }
& $cargo build --release --manifest-path (Join-Path $here 'Cargo.toml')
if ($LASTEXITCODE -ne 0) { throw "cargo build завершился с кодом $LASTEXITCODE" }
$built = Join-Path $here 'target\release\ege-tutor.exe'
$dest = Join-Path $root 'ege-tutor.exe'
Copy-Item $built $dest -Force
Write-Host "Готово: $dest ($([math]::Round((Get-Item $dest).Length / 1MB, 1)) МБ)"
