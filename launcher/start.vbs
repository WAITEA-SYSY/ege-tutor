' Запуск ЕГЭ-репетитора без окна консоли.
' Если рядом есть нативный ege-tutor.exe (Rust + Tauri) — запускаем его,
' иначе старый Node-лаунчер (Chrome + launcher.mjs).
Option Explicit

Dim sh, fso, base, nodeExe, cmd, exe
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

base = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
exe = base & "\ege-tutor.exe"

If fso.FileExists(exe) Then
  sh.CurrentDirectory = base
  sh.Run """" & exe & """", 1, False
  WScript.Quit
End If

' ищем node: сначала рядом с приложением (установщик кладёт его туда),
' потом старый системный путь, потом PATH
nodeExe = base & "\node.exe"
If Not fso.FileExists(nodeExe) Then
  nodeExe = "C:\programs\node_js\node.exe"
  If Not fso.FileExists(nodeExe) Then
    nodeExe = "node.exe"
  End If
End If

cmd = """" & nodeExe & """ """ & base & "\launcher\launcher.mjs"""

' 0 = скрытое окно, False = не ждать завершения
sh.CurrentDirectory = base
sh.Run cmd, 0, False
