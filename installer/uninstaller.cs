using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("Удаление ЕГЭ-репетитора")]
[assembly: System.Reflection.AssemblyDescription("Uninstaller for EGE Tutor")]
[assembly: System.Reflection.AssemblyCompany("ege-tutor")]
[assembly: System.Reflection.AssemblyProduct("ЕГЭ-репетитор")]

namespace EgeTutorUninstall
{
    internal static class Program
    {
        [STAThread]
        private static int Main()
        {
            Application.EnableVisualStyles();
            string dir = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\');
            bool silent = false;
            bool keepData = false;
            string[] argv = Environment.GetCommandLineArgs();
            for (int i = 1; i < argv.Length; i++)
            {
                string a = argv[i];
                if (a == "--silent" || a == "/S") silent = true;
                if (a == "--keep-data") keepData = true;
            }
            if (!silent)
            {
                DialogResult res = MessageBox.Show(
                    "Удалить «ЕГЭ-репетитор»?\r\n\r\n" +
                    "Да — удалить программу и личные данные (диалоги, прогресс, ключи).\r\n" +
                    "Нет — удалить программу, сохранив папку data.\r\n" +
                    "Отмена — выйти.",
                    "Удаление ЕГЭ-репетитора",
                    MessageBoxButtons.YesNoCancel,
                    MessageBoxIcon.Question);
                if (res == DialogResult.Cancel) return 0;
                keepData = res == DialogResult.No;
            }

            string self = Process.GetCurrentProcess().MainModule.FileName;
            StopProcesses(dir);
            RemoveShortcuts();

            try
            {
                Microsoft.Win32.Registry.CurrentUser.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\EGETutor", false);
            }
            catch { }

            int failed = 0;
            try
            {
                foreach (string file in Directory.GetFiles(dir))
                {
                    if (string.Equals(Path.GetFullPath(file), Path.GetFullPath(self), StringComparison.OrdinalIgnoreCase)) continue;
                    try { File.Delete(file); } catch { failed++; }
                }
                foreach (string sub in Directory.GetDirectories(dir))
                {
                    if (keepData && string.Equals(Path.GetFileName(sub), "data", StringComparison.OrdinalIgnoreCase)) continue;
                    try { Directory.Delete(sub, true); } catch { failed++; }
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show("Не удалось удалить часть файлов: " + ex.Message + "\r\n\r\nЗакрой приложение и удали папку вручную:\r\n" + dir, "Удаление ЕГЭ-репетитора", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return 1;
            }

            // сам удаляющийся exe и (если данные удаляются) опустевшую папку удалим после выхода
            string script = "ping -n 3 127.0.0.1 >nul & del /f /q \"" + self + "\"";
            if (!keepData) script += " & rmdir /s /q \"" + dir + "\"";
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", "/c " + script);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(psi);
            }
            catch { }

            if (!silent)
            {
                if (keepData)
                    MessageBox.Show("«ЕГЭ-репетитор» удалён.\r\nПапка data с личными данными сохранена:\r\n" + Path.Combine(dir, "data"), "Удаление завершено", MessageBoxButtons.OK, MessageBoxIcon.Information);
                else
                    MessageBox.Show("«ЕГЭ-репетитор» удалён.", "Удаление завершено", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            return 0;
        }

        private static void StopProcesses(string dir)
        {
            try
            {
                string low = dir.TrimEnd('\\').ToLowerInvariant().Replace("'", "''");
                int selfPid = Process.GetCurrentProcess().Id;
                string script = "$me=" + selfPid + "; $names=@('node.exe','python.exe','chrome.exe','msedge.exe','wscript.exe','ege-tutor.exe'); Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $me -and $_.CommandLine -and $_.CommandLine.ToLowerInvariant().Contains('" + low + "') -and ($names -contains $_.Name.ToLowerInvariant()) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
                string enc = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
                ProcessStartInfo psi = new ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + enc);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                using (Process p = Process.Start(psi))
                {
                    if (p != null) p.WaitForExit(8000);
                }
                System.Threading.Thread.Sleep(700);
            }
            catch { }
        }

        private static void RemoveShortcuts()
        {
            try
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                string[] links = new string[]
                {
                    Path.Combine(desktop, "ЕГЭ-репетитор.lnk"),
                    Path.Combine(programs, "ЕГЭ-репетитор.lnk"),
                    Path.Combine(programs, "Удалить ЕГЭ-репетитор.lnk"),
                };
                foreach (string l in links)
                {
                    try { if (File.Exists(l)) File.Delete(l); } catch { }
                }
            }
            catch { }
        }
    }
}
