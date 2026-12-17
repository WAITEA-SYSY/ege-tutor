﻿# Создаёт ярлыки «ЕГЭ-репетитор» на рабочем столе и в меню «Пуск».
# Запуск: правой кнопкой по файлу -> "Выполнить с помощью PowerShell"
#   или:  powershell -ExecutionPolicy Bypass -File install-shortcut.ps1

$ErrorActionPreference = 'Stop'
$OutputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$appDir   = Split-Path -Parent $PSScriptRoot
$vbs      = Join-Path $appDir 'launcher\start.vbs'
$icon     = Join-Path $appDir 'public\app.ico'

if (-not (Test-Path $vbs))  { throw "Не найден start.vbs: $vbs" }
if (-not (Test-Path $icon)) { throw "Не найдена иконка: $icon" }

$shell = New-Object -ComObject WScript.Shell

function New-AppShortcut {
    param([string]$LinkPath)

    $sc = $shell.CreateShortcut($LinkPath)
    $sc.TargetPath       = "$env:WINDIR\System32\wscript.exe"
    $sc.Arguments        = "`"$vbs`""
    $sc.WorkingDirectory = $appDir
    $sc.IconLocation     = "$icon,0"
    $sc.Description      = 'ЕГЭ-репетитор: голосовой разбор задач по профмату, информатике и русскому'
    $sc.WindowStyle      = 7      # свёрнутое окно консоли (её и не будет)
    $sc.Save()
    Write-Host "  создан: $LinkPath"
}

$desktop = [Environment]::GetFolderPath('Desktop')
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'

Write-Host 'Создаю ярлыки...'
New-AppShortcut (Join-Path $desktop 'ЕГЭ-репетитор.lnk')
New-AppShortcut (Join-Path $startMenu 'ЕГЭ-репетитор.lnk')

Write-Host ''
Write-Host 'Готово. Теперь приложение открывается с рабочего стола или из меню «Пуск».' -ForegroundColor Green
Write-Host "Если ярлык на рабочем столе не появился сразу — обнови рабочий стол (F5)."
