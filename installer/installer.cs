using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

[assembly: AssemblyTitle("Установка ЕГЭ-репетитора")]
[assembly: AssemblyDescription("Локальный голосовой репетитор ЕГЭ: математика, информатика, русский язык")]
[assembly: AssemblyCompany("ege-tutor")]
[assembly: AssemblyProduct("ЕГЭ-репетитор")]
[assembly: AssemblyVersion("@@VERSION@@")]
[assembly: AssemblyFileVersion("@@VERSION@@")]

namespace EgeTutorSetup
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
        }
    }

    internal sealed class SetupForm : Form
    {
        private const long PayloadBytes = @@PAYLOAD_BYTES@@L;
        private const string AppTitle = "ЕГЭ-репетитор";
        private const string AppVersion = "@@VERSION@@";

        private readonly TextBox txtDir = new TextBox();
        private readonly Button btnBrowse = new Button();
        private readonly Button btnInstall = new Button();
        private readonly Button btnCancel = new Button();
        private readonly CheckBox chkDesktop = new CheckBox();
        private readonly CheckBox chkStart = new CheckBox();
        private readonly CheckBox chkRun = new CheckBox();
        private readonly CheckBox chkModels = new CheckBox();
        private readonly ProgressBar progress = new ProgressBar();
        private readonly Label lblStatus = new Label();
        private readonly Label lblSpace = new Label();
        private readonly Label lblTitle = new Label();
        private readonly Label lblAbout = new Label();
        private readonly Label lblDir = new Label();
        private readonly System.ComponentModel.BackgroundWorker worker = new System.ComponentModel.BackgroundWorker();
        private readonly string logFile = Path.Combine(Path.GetTempPath(), "ege-setup.log");
        private bool installing;
        private bool silent;
        private string tempDir;

        private void Log(string msg)
        {
            try { File.AppendAllText(logFile, DateTime.Now.ToString("s") + " " + msg.Replace("\r", " ").Replace("\n", " ") + Environment.NewLine); } catch { }
        }

        private void AbortStart(string msg, MessageBoxIcon icon)
        {
            Log("ABORT: " + msg);
            if (silent) { Environment.ExitCode = 1; Close(); return; }
            MessageBox.Show(this, msg, AppTitle, MessageBoxButtons.OK, icon);
        }

        public SetupForm()
        {
            Text = AppTitle + " — установка";
            Font = new Font("Segoe UI", 9.5f);
            BackColor = Color.FromArgb(247, 248, 251);
            ClientSize = new Size(640, 506);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);

            lblTitle.Text = AppTitle;
            lblTitle.Font = new Font("Segoe UI", 20f, FontStyle.Bold);
            lblTitle.ForeColor = Color.FromArgb(24, 38, 68);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(24, 18);

            lblAbout.Text = "Локальный голосовой репетитор для подготовки к ЕГЭ: профильная математика, информатика и русский язык.\r\n\r\n" +
                "Устанавливаются приложение, Node.js, Python-окружение, нейро-TTS OmniVoice и распознавание речи Whisper. Веса моделей (~4,7 ГБ) скачиваются при установке, если включена галочка ниже (нужен интернет).";
            lblAbout.Location = new Point(26, 62);
            lblAbout.Size = new Size(588, 80);

            lblDir.Text = "Папка установки:";
            lblDir.Location = new Point(26, 160);
            lblDir.AutoSize = true;

            txtDir.Location = new Point(26, 182);
            txtDir.Size = new Size(480, 26);

            btnBrowse.Text = "Обзор…";
            btnBrowse.Location = new Point(514, 180);
            btnBrowse.Size = new Size(100, 29);
            btnBrowse.Click += delegate { BrowseFolder(); };

            lblSpace.Location = new Point(26, 214);
            lblSpace.Size = new Size(588, 34);
            lblSpace.ForeColor = Color.FromArgb(70, 80, 100);

            chkDesktop.Text = "Создать ярлык на рабочем столе";
            chkDesktop.Checked = true;
            chkDesktop.AutoSize = true;
            chkDesktop.Location = new Point(26, 254);

            chkStart.Text = "Создать ярлык в меню «Пуск» (и ярлык удаления)";
            chkStart.Checked = true;
            chkStart.AutoSize = true;
            chkStart.Location = new Point(26, 280);

            chkRun.Text = "Запустить «ЕГЭ-репетитор» после установки";
            chkRun.Checked = true;
            chkRun.AutoSize = true;
            chkRun.Location = new Point(26, 306);

            chkModels.Text = "Скачать модели OmniVoice и Whisper (~4,7 ГБ, нужен интернет)";
            chkModels.Checked = true;
            chkModels.AutoSize = true;
            chkModels.Location = new Point(26, 332);

            Label lblKeyNote = new Label();
            lblKeyNote.Text = "API-ключи LLM не входят в установщик. После первого запуска нажми «🔑 Ключи» в шапке приложения (или укажи ключи в конфиге OpenCode) — без ключа репетитор не отвечает.";
            lblKeyNote.Location = new Point(26, 362);
            lblKeyNote.Size = new Size(588, 36);
            lblKeyNote.ForeColor = Color.FromArgb(100, 110, 130);

            progress.Location = new Point(26, 408);
            progress.Size = new Size(588, 18);
            progress.Minimum = 0;
            progress.Maximum = 100;

            lblStatus.Text = "Готов к установке.";
            lblStatus.Location = new Point(26, 430);
            lblStatus.Size = new Size(588, 24);
            lblStatus.ForeColor = Color.FromArgb(40, 50, 70);

            btnInstall.Text = "Установить";
            btnInstall.Location = new Point(414, 462);
            btnInstall.Size = new Size(100, 32);
            btnInstall.Click += delegate { StartInstall(); };

            btnCancel.Text = "Отмена";
            btnCancel.Location = new Point(520, 462);
            btnCancel.Size = new Size(94, 32);
            btnCancel.Click += delegate
            {
                if (installing) return;
                Close();
            };

            Controls.AddRange(new Control[] { lblTitle, lblAbout, lblDir, txtDir, btnBrowse, lblSpace, chkDesktop, chkStart, chkRun, chkModels, lblKeyNote, progress, lblStatus, btnInstall, btnCancel });
            AcceptButton = btnInstall;
            CancelButton = btnCancel;

            txtDir.Text = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "EGE-Tutor");
            string optDir = null;
            string[] argv = Environment.GetCommandLineArgs();
            for (int i = 1; i < argv.Length; i++)
            {
                string a = argv[i];
                if (a == "--silent" || a == "/S") silent = true;
                else if (a.StartsWith("--dir=")) optDir = a.Substring(6);
                else if (a.StartsWith("/D=")) optDir = a.Substring(3);
                else if (a == "--no-run") chkRun.Checked = false;
                else if (a == "--no-desktop") chkDesktop.Checked = false;
                else if (a == "--no-startmenu") chkStart.Checked = false;
                else if (a == "--no-models") chkModels.Checked = false;
            }
            if (!string.IsNullOrEmpty(optDir)) txtDir.Text = optDir;
            if (silent)
            {
                Opacity = 0;
                ShowInTaskbar = false;
                chkRun.Checked = false;
            }
            txtDir.TextChanged += delegate { UpdateSpace(); };
            Load += delegate { UpdateSpace(); };
            Shown += delegate { if (silent) StartInstall(); };

            worker.WorkerReportsProgress = true;
            worker.WorkerSupportsCancellation = false;
            worker.DoWork += WorkerDoWork;
            worker.ProgressChanged += WorkerProgress;
            worker.RunWorkerCompleted += WorkerDone;
        }

        private static string FormatGb(long bytes)
        {
            double gb = bytes / 1024.0 / 1024.0 / 1024.0;
            if (gb >= 1.0) return gb.ToString("0.0") + " ГБ";
            double mb = bytes / 1024.0 / 1024.0;
            return mb.ToString("0") + " МБ";
        }

        private void UpdateSpace()
        {
            try
            {
                string dir = txtDir.Text.Trim();
                string root = Path.GetPathRoot(Path.GetFullPath(dir));
                DriveInfo di = new DriveInfo(root);
                long free = di.AvailableFreeSpace;
                long need = PayloadBytes + 150L * 1024 * 1024;
                lblSpace.Text = "Нужно места: ~" + FormatGb(PayloadBytes) + " (все компоненты и модели). Свободно на диске " + root.TrimEnd('\\') + ": " + FormatGb(free) + ".";
                if (free < need)
                {
                    lblSpace.Text += " Недостаточно места!";
                    lblSpace.ForeColor = Color.FromArgb(190, 40, 40);
                }
                else
                {
                    lblSpace.ForeColor = Color.FromArgb(70, 80, 100);
                }
            }
            catch
            {
                lblSpace.Text = "Нужно места: ~" + FormatGb(PayloadBytes) + ".";
                lblSpace.ForeColor = Color.FromArgb(70, 80, 100);
            }
        }

        private void BrowseFolder()
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "Куда установить «ЕГЭ-репетитор»";
                dlg.ShowNewFolderButton = true;
                try
                {
                    string cur = txtDir.Text.Trim();
                    if (Directory.Exists(cur)) dlg.SelectedPath = cur;
                    else dlg.SelectedPath = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                    if (!string.IsNullOrEmpty(dlg.SelectedPath) && Directory.Exists(dlg.SelectedPath))
                    {
                        // FolderBrowserDialog позволяет выбрать существующую папку; подпапку EGE-Tutor добавим, если выбрана не она
                        string picked = dlg.SelectedPath;
                        if (Path.GetFileName(picked).ToLowerInvariant() != "ege-tutor" && Path.GetFileName(picked).ToLowerInvariant() != "егэ-репетитор")
                            picked = Path.Combine(picked, "EGE-Tutor");
                        txtDir.Text = picked;
                    }
                }
                catch { }
            }
        }

        private void SetInstalling(bool value)
        {
            installing = value;
            txtDir.Enabled = !value;
            btnBrowse.Enabled = !value;
            chkDesktop.Enabled = !value;
            chkStart.Enabled = !value;
            chkRun.Enabled = !value;
            chkModels.Enabled = !value;
            btnInstall.Enabled = !value;
            btnCancel.Enabled = !value;
        }

        private void StartInstall()
        {
            if (installing) return;
            string dir;
            try { dir = Path.GetFullPath(txtDir.Text.Trim()); }
            catch { AbortStart("Некорректный путь к папке.", MessageBoxIcon.Warning); return; }
            if (string.IsNullOrEmpty(dir) || dir.Length < 4 || dir == Path.GetPathRoot(dir))
            {
                AbortStart("Выбери папку для установки (не корень диска).", MessageBoxIcon.Warning);
                return;
            }
            try
            {
                DriveInfo di = new DriveInfo(Path.GetPathRoot(dir));
                if (di.AvailableFreeSpace < PayloadBytes + 100L * 1024 * 1024)
                {
                    AbortStart("На диске " + Path.GetPathRoot(dir) + " недостаточно места. Нужно около " + FormatGb(PayloadBytes) + ", свободно " + FormatGb(di.AvailableFreeSpace) + ".", MessageBoxIcon.Warning);
                    return;
                }
            }
            catch (Exception ex)
            {
                AbortStart("Не удалось проверить диск: " + ex.Message, MessageBoxIcon.Warning);
                return;
            }
            if (Directory.Exists(dir) && Directory.GetFileSystemEntries(dir).Length > 0 && !File.Exists(Path.Combine(dir, "server.mjs")))
            {
                if (!silent && MessageBox.Show(this, "Папка уже существует и не пуста. Всё равно установить в неё?", AppTitle, MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
            }
            try { Directory.CreateDirectory(dir); }
            catch (Exception ex)
            {
                AbortStart("Не удалось создать папку:\r\n" + dir + "\r\n\r\n" + ex.Message + "\r\n\r\nВыбери другую папку (например, в профиле пользователя или на другом диске).", MessageBoxIcon.Error);
                return;
            }
            try
            {
                string probe = Path.Combine(dir, ".ege-write-test.tmp");
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
            }
            catch (Exception ex)
            {
                AbortStart("Нет прав на запись в папку:\r\n" + dir + "\r\n\r\n" + ex.Message + "\r\n\r\nВыбери другую папку.", MessageBoxIcon.Error);
                return;
            }

            // если приложение уже запущено из этой папки — останавливаем его перед обновлением
            StopRunningFromDir(dir);

            SetInstalling(true);
            progress.Value = 0;
            lblStatus.Text = "Распаковка файлов…";
            tempDir = Path.Combine(Path.GetTempPath(), "ege-setup-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tempDir);
            worker.RunWorkerAsync(new string[] { dir, chkModels.Checked ? "1" : "0" });
        }

        private static string EncodePs(string script)
        {
            return Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
        }

        private static void StopRunningFromDir(string dir)
        {
            try
            {
                string low = dir.TrimEnd('\\').ToLowerInvariant().Replace("'", "''");
                int selfPid = System.Diagnostics.Process.GetCurrentProcess().Id;
                string script = "$me=" + selfPid + "; $names=@('node.exe','python.exe','chrome.exe','msedge.exe','wscript.exe','ege-tutor.exe'); Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $me -and $_.CommandLine -and $_.CommandLine.ToLowerInvariant().Contains('" + low + "') -and ($names -contains $_.Name.ToLowerInvariant()) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
                System.Diagnostics.ProcessStartInfo psi = new System.Diagnostics.ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + EncodePs(script));
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                using (System.Diagnostics.Process p = System.Diagnostics.Process.Start(psi))
                {
                    if (p != null) { p.WaitForExit(8000); }
                }
            }
            catch { }
        }

        private void WorkerDoWork(object sender, System.ComponentModel.DoWorkEventArgs e)
        {
            string[] a = e.Argument as string[];
            string dir = a[0];
            bool wantModels = a.Length > 1 && a[1] == "1";
            try
            {
                string sevenZip = Path.Combine(tempDir, "7z.exe");
                string sevenDll = Path.Combine(tempDir, "7z.dll");
                ExtractResource("7z.exe", sevenZip);
                ExtractResource("7z.dll", sevenDll);

                System.Diagnostics.ProcessStartInfo psi = new System.Diagnostics.ProcessStartInfo(sevenZip);
                psi.Arguments = "x \"" + Application.ExecutablePath + "\" -o\"" + dir + "\" -y -bsp1 -bso1 -bse1";
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.WorkingDirectory = tempDir;

                StringBuilder err = new StringBuilder();
                using (System.Diagnostics.Process p = new System.Diagnostics.Process())
                {
                    p.StartInfo = psi;
                    p.ErrorDataReceived += delegate(object s, System.Diagnostics.DataReceivedEventArgs ev) { if (ev.Data != null) err.AppendLine(ev.Data); };
                    p.Start();
                    p.BeginErrorReadLine();
                    char[] buf = new char[4096];
                    string tail = "";
                    int lastPct = -1;
                    while (!p.StandardOutput.EndOfStream)
                    {
                        int n = p.StandardOutput.Read(buf, 0, buf.Length);
                        if (n <= 0) break;
                        tail += new string(buf, 0, n);
                        if (tail.Length > 8192) tail = tail.Substring(tail.Length - 2048);
                        int idx = tail.LastIndexOf('%');
                        while (idx > 0)
                        {
                            int j = idx - 1;
                            while (j >= 0 && char.IsDigit(tail[j]) && idx - j < 4) j--;
                            string num = tail.Substring(j + 1, idx - j - 1);
                            int pct;
                            if (num.Length > 0 && int.TryParse(num, out pct) && pct >= 0 && pct <= 100)
                            {
                                if (pct != lastPct)
                                {
                                    lastPct = pct;
                                    worker.ReportProgress((int)(pct * 0.45), "Распаковка файлов… " + pct + "%");
                                }
                                break;
                            }
                            idx = tail.LastIndexOf('%', idx - 1);
                        }
                    }
                    p.WaitForExit();
                    if (p.ExitCode != 0)
                    {
                        e.Result = new string[] { "error", "7-Zip завершился с кодом " + p.ExitCode + "\r\n" + err.ToString() };
                        return;
                    }
                }
                worker.ReportProgress(45, "Распаковка завершена.");
                if (wantModels)
                {
                    DownloadModels(dir, worker);
                }
                else
                {
                    worker.ReportProgress(100, "Модели не выбраны — приложение установится без нейро-TTS (доставить позже: «Настройки → Голос (TTS)» или setup_models.bat).");
                }
                e.Result = new string[] { "ok", dir };
            }
            catch (Exception ex)
            {
                e.Result = new string[] { "error", ex.Message };
            }
        }

        private void DownloadModels(string dir, System.ComponentModel.BackgroundWorker bg)
        {
            string py = Path.Combine(dir, "runtime", "python", "python.exe");
            string fetch = Path.Combine(dir, "tts", "fetch.py");
            string modelsDir = Path.Combine(dir, "tts", "models");
            string omniDir = Path.Combine(modelsDir, "k2-fsa__OmniVoice");
            string whisDir = Path.Combine(modelsDir, "openai__whisper-large-v3-turbo");
            string omni = Path.Combine(omniDir, "model.safetensors");
            string omniTok = Path.Combine(omniDir, "audio_tokenizer", "model.safetensors");
            string whis = Path.Combine(whisDir, "model.safetensors");
            bool haveOmni = File.Exists(omni) && new FileInfo(omni).Length > 1000000000L && File.Exists(omniTok) && new FileInfo(omniTok).Length > 100000000L && File.Exists(Path.Combine(omniDir, ".fetched"));
            bool haveWhis = File.Exists(whis) && new FileInfo(whis).Length > 1000000000L && File.Exists(Path.Combine(whisDir, ".fetched"));
            if (haveOmni && haveWhis)
            {
                bg.ReportProgress(100, "Модели уже установлены.");
                return;
            }
            if (!File.Exists(py) || !File.Exists(fetch)) throw new Exception("в установке нет runtime\\python или tts\\fetch.py");
            bg.ReportProgress(46, "Скачивание моделей OmniVoice и Whisper (~4,9 ГБ)…");
            System.Diagnostics.ProcessStartInfo psi = new System.Diagnostics.ProcessStartInfo(py);
            psi.Arguments = "\"" + fetch + "\" k2-fsa/OmniVoice openai/whisper-large-v3-turbo --dest \"" + modelsDir + "\" --workers 24 --chunk 4";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.WorkingDirectory = dir;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";
            psi.EnvironmentVariables["PYTHONUTF8"] = "1";
            StringBuilder errOut = new StringBuilder();
            using (System.Diagnostics.Process p = new System.Diagnostics.Process())
            {
                p.StartInfo = psi;
                p.ErrorDataReceived += delegate(object s, System.Diagnostics.DataReceivedEventArgs ev) { if (ev.Data != null) errOut.AppendLine(ev.Data); };
                p.Start();
                p.BeginErrorReadLine();
                char[] buf = new char[4096];
                string tail = "";
                string repo = "";
                int lastPct = -1;
                while (!p.StandardOutput.EndOfStream)
                {
                    int n = p.StandardOutput.Read(buf, 0, buf.Length);
                    if (n <= 0) break;
                    tail += new string(buf, 0, n);
                    if (tail.Length > 16384) tail = tail.Substring(tail.Length - 4096);
                    int eq = tail.LastIndexOf("== ", StringComparison.Ordinal);
                    if (eq >= 0)
                    {
                        int lineEnd = tail.IndexOf('\n', eq);
                        string line = lineEnd > eq ? tail.Substring(eq + 3, lineEnd - eq - 3) : tail.Substring(eq + 3);
                        int arrow = line.IndexOf(" ->", StringComparison.Ordinal);
                        if (arrow > 0) line = line.Substring(0, arrow);
                        line = line.Trim();
                        if (line.Length > 0 && line.Length < 80) repo = line;
                    }
                    MatchCollection ms = Regex.Matches(tail, @"(\d{1,3})\.\d%\s+(\d+)/(\d+) MB");
                    if (ms.Count > 0)
                    {
                        Match m = ms[ms.Count - 1];
                        int pct;
                        if (int.TryParse(m.Groups[1].Value, out pct) && pct != lastPct)
                        {
                            lastPct = pct;
                            int overall = 45 + (int)(pct * 0.55);
                            bg.ReportProgress(overall, "Скачивание моделей" + (repo != "" ? " (" + repo + ")" : "") + "… " + pct + "% · " + m.Groups[2].Value + " / " + m.Groups[3].Value + " МБ");
                        }
                    }
                }
                p.WaitForExit();
                if (p.ExitCode != 0) throw new Exception("загрузчик моделей завершился с кодом " + p.ExitCode + " " + errOut.ToString().Trim());
            }
            haveOmni = File.Exists(omni) && new FileInfo(omni).Length > 1000000000L && File.Exists(omniTok) && new FileInfo(omniTok).Length > 100000000L && File.Exists(Path.Combine(omniDir, ".fetched"));
            haveWhis = File.Exists(whis) && new FileInfo(whis).Length > 1000000000L && File.Exists(Path.Combine(whisDir, ".fetched"));
            if (!haveOmni || !haveWhis) throw new Exception("модели скачаны не полностью — проверь интернет и повтори установку (уже скачанное сохранится)");
            bg.ReportProgress(100, "Модели OmniVoice и Whisper скачаны.");
        }

        private static void ExtractResource(string name, string path)
        {
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            {
                if (s == null) throw new Exception("В установщике нет ресурса " + name);
                using (FileStream f = File.Create(path)) { s.CopyTo(f); }
            }
        }

        private void WorkerProgress(object sender, System.ComponentModel.ProgressChangedEventArgs e)
        {
            progress.Value = Math.Max(0, Math.Min(100, e.ProgressPercentage));
            if (e.UserState != null) lblStatus.Text = e.UserState.ToString();
        }

        private void WorkerDone(object sender, System.ComponentModel.RunWorkerCompletedEventArgs e)
        {
            string[] res = e.Result as string[];
            if (res == null || res[0] != "ok")
            {
                string msg = res != null && res.Length > 1 ? res[1] : "неизвестная ошибка";
                SetInstalling(false);
                btnInstall.Text = "Повторить";
                lblStatus.Text = "Ошибка установки.";
                TryDeleteDir(tempDir);
                Log("ERROR: unpack: " + msg);
                if (silent) { Environment.ExitCode = 1; Close(); return; }
                MessageBox.Show(this, "Не удалось распаковать файлы:\r\n" + msg, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            string dir = res[1];
            try
            {
                progress.Value = 100;
                lblStatus.Text = "Настройка ярлыков…";
                Application.DoEvents();
                FinishInstall(dir);
                lblStatus.Text = "Установка завершена.";
                TryDeleteDir(tempDir);
                Log("OK: installed to " + dir);
                if (silent)
                {
                    Environment.ExitCode = 0;
                    Close();
                    return;
                }
                bool run = chkRun.Checked;
                MessageBox.Show(this, "«ЕГЭ-репетитор» установлен в:\r\n" + dir + "\r\n\r\n" +
                    "Первый запуск занимает ~1 минуту (загружаются нейро-TTS и Whisper).\r\n" +
                    "Если модели не скачивались, их можно доставить позже: setup_models.bat.\r\n" +
                    "Если модели LLM не настроены — нажми «🔑 Ключи» в шапке приложения и вставь API-ключ.",
                    AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Information);
                if (run)
                {
                    try
                    {
                        string exe = Path.Combine(dir, "ege-tutor.exe");
                        string vbs = Path.Combine(dir, "launcher", "start.vbs");
                        if (File.Exists(exe))
                        {
                            System.Diagnostics.ProcessStartInfo psi = new System.Diagnostics.ProcessStartInfo(exe, "");
                            psi.WorkingDirectory = dir;
                            psi.UseShellExecute = false;
                            System.Diagnostics.Process.Start(psi);
                        }
                        else if (File.Exists(vbs))
                        {
                            System.Diagnostics.ProcessStartInfo psi = new System.Diagnostics.ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "wscript.exe"), "\"" + vbs + "\"");
                            psi.WorkingDirectory = dir;
                            psi.UseShellExecute = false;
                            System.Diagnostics.Process.Start(psi);
                        }
                    }
                    catch { }
                    Close();
                }
                else
                {
                    btnInstall.Enabled = false;
                    btnCancel.Text = "Закрыть";
                    btnCancel.Enabled = true;
                    installing = false;
                    btnCancel.Focus();
                }
            }
            catch (Exception ex)
            {
                SetInstalling(false);
                btnInstall.Text = "Повторить";
                lblStatus.Text = "Ошибка настройки.";
                Log("ERROR: post-install: " + ex.Message);
                if (silent) { Environment.ExitCode = 1; Close(); return; }
                MessageBox.Show(this, "Файлы распакованы, но настройка не завершилась:\r\n" + ex.Message + "\r\n\r\nПапка: " + dir + "\r\nМожно запустить вручную: ege-tutor.exe или launcher\\start.vbs", AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        private void FinishInstall(string dir)
        {
            // 1) перенастраиваем venv на встроенный Python
            string venvCfg = Path.Combine(dir, "tts", "ov.venv", "pyvenv.cfg");
            string pyDir = Path.Combine(dir, "runtime", "python");
            if (File.Exists(venvCfg) && Directory.Exists(pyDir))
            {
                string[] lines = File.ReadAllLines(venvCfg);
                bool found = false;
                for (int i = 0; i < lines.Length; i++)
                {
                    if (lines[i].TrimStart().StartsWith("home", StringComparison.OrdinalIgnoreCase))
                    {
                        lines[i] = "home = " + pyDir;
                        found = true;
                    }
                }
                if (!found)
                {
                    string[] more = new string[lines.Length + 1];
                    Array.Copy(lines, more, lines.Length);
                    more[lines.Length] = "home = " + pyDir;
                    lines = more;
                }
                File.WriteAllLines(venvCfg, lines, new UTF8Encoding(false));
            }

            // 2) ярлыки: нативный ege-tutor.exe (Rust/Tauri), иначе старый запуск через start.vbs
            string wscript = Path.Combine(Environment.SystemDirectory, "wscript.exe");
            string exe = Path.Combine(dir, "ege-tutor.exe");
            string vbs = Path.Combine(dir, "launcher", "start.vbs");
            bool hasExe = File.Exists(exe);
            string lnkTarget = hasExe ? exe : wscript;
            string lnkArgs = hasExe ? "" : "\"" + vbs + "\"";
            string icon = Path.Combine(dir, "public", "app.ico");
            string desc = "ЕГЭ-репетитор: голосовой разбор задач по профильной математике, информатике и русскому";
            if (chkDesktop.Checked)
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                CreateShortcut(Path.Combine(desktop, "ЕГЭ-репетитор.lnk"), lnkTarget, lnkArgs, dir, icon, desc);
            }
            if (chkStart.Checked)
            {
                string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                CreateShortcut(Path.Combine(programs, "ЕГЭ-репетитор.lnk"), lnkTarget, lnkArgs, dir, icon, desc);
                string unins = Path.Combine(dir, "uninstall.exe");
                if (File.Exists(unins))
                    CreateShortcut(Path.Combine(programs, "Удалить ЕГЭ-репетитор.lnk"), unins, "", dir, icon, "Удалить ЕГЭ-репетитор");
            }

            // 3) запись в «Установка и удаление программ»
            using (Microsoft.Win32.RegistryKey k = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\EGETutor"))
            {
                if (k != null)
                {
                    k.SetValue("DisplayName", "ЕГЭ-репетитор");
                    k.SetValue("DisplayVersion", AppVersion);
                    k.SetValue("Publisher", "ege-tutor");
                    k.SetValue("InstallLocation", dir);
                    k.SetValue("DisplayIcon", icon + ",0");
                    k.SetValue("UninstallString", "\"" + Path.Combine(dir, "uninstall.exe") + "\"");
                    k.SetValue("NoModify", 1, Microsoft.Win32.RegistryValueKind.DWord);
                    k.SetValue("NoRepair", 1, Microsoft.Win32.RegistryValueKind.DWord);
                    try { k.SetValue("EstimatedSize", (int)Math.Min(int.MaxValue, PayloadBytes / 1024L), Microsoft.Win32.RegistryValueKind.DWord); } catch { }
                }
            }
        }

        private static void CreateShortcut(string lnkPath, string target, string args, string workDir, string icon, string desc)
        {
            try
            {
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                object shell = Activator.CreateInstance(shellType);
                object sc = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type scType = sc.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { target });
                scType.InvokeMember("Arguments", BindingFlags.SetProperty, null, sc, new object[] { args });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { workDir });
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { icon + ",0" });
                scType.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { desc });
                scType.InvokeMember("WindowStyle", BindingFlags.SetProperty, null, sc, new object[] { 7 });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, new object[0]);
            }
            catch { }
        }

        private static void TryDeleteDir(string dir)
        {
            try { if (dir != null && Directory.Exists(dir)) Directory.Delete(dir, true); } catch { }
        }
    }
}
