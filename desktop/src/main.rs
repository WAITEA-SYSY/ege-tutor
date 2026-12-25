#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Deserialize;
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

struct DesktopState {
    app_dir: PathBuf,
    port: u16,
    tts_port: u16,
    server: Option<Child>,
    tts_child: Option<Child>,
    tts_adopted: bool,
    shortcut_actions: HashMap<u32, String>,
    registered_shortcuts: Vec<String>,
    shutting_down: bool,
}

fn env_port(name: &str, default: u16) -> u16 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .filter(|v| *v > 0)
        .unwrap_or(default)
}

fn hide_window(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn now_stamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{}", secs)
}

fn log_line(app_dir: &Path, msg: &str) {
    let dir = app_dir.join("data");
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut f) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("desktop.log"))
    {
        let _ = writeln!(f, "[{}] {}", now_stamp(), msg);
    }
}

fn port_open(port: u16, timeout_ms: u64) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms)).is_ok()
}

fn http_get(port: u16, path: &str) -> Option<String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(500)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(900)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    write!(
        stream,
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
        path
    )
    .ok()?;
    let mut raw = String::new();
    let _ = stream.read_to_string(&mut raw);
    Some(raw)
}

fn is_omnivoice(port: u16) -> bool {
    let Some(raw) = http_get(port, "/health") else {
        return false;
    };
    let body = raw.split("\r\n\r\n").nth(1).unwrap_or(&raw);
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body.trim()) else {
        return false;
    };
    let ok = v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false);
    let engine = v
        .get("engine")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_lowercase();
    ok && engine.contains("omnivoice")
}

fn find_app_dir() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent().map(|p| p.to_path_buf());
        for _ in 0..7 {
            let Some(dir) = cur else { break };
            if dir.join("server.mjs").is_file() && dir.join("tts").is_dir() {
                return Some(dir);
            }
            cur = dir.parent().map(|p| p.to_path_buf());
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        if cwd.join("server.mjs").is_file() && cwd.join("tts").is_dir() {
            return Some(cwd);
        }
    }
    None
}

fn find_node(app_dir: &Path) -> String {
    if let Ok(v) = std::env::var("EGE_NODE") {
        if !v.trim().is_empty() {
            return v;
        }
    }
    let local = app_dir.join("node.exe");
    if local.is_file() {
        return local.to_string_lossy().into_owned();
    }
    let known = r"C:\programs\node_js\node.exe";
    if Path::new(known).is_file() {
        return known.to_string();
    }
    "node".to_string()
}

fn spawn_logged(mut cmd: Command, log_path: &Path) -> std::io::Result<Child> {
    if let Some(parent) = log_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let out = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)?;
    let err = out.try_clone()?;
    cmd.stdin(Stdio::null())
        .stdout(Stdio::from(out))
        .stderr(Stdio::from(err));
    hide_window(&mut cmd);
    cmd.spawn()
}

fn start_server(app_dir: &Path, port: u16, tts_port: u16) -> Option<Child> {
    if port_open(port, 350) {
        log_line(app_dir, "сервер уже работает — переиспользую");
        return None;
    }
    log_line(app_dir, "сервер не запущен — стартую");
    let node = find_node(app_dir);
    let mut cmd = Command::new(&node);
    cmd.arg(app_dir.join("server.mjs"))
        .current_dir(app_dir)
        .env("PORT", port.to_string())
        .env("TTS_PORT", tts_port.to_string());
    match spawn_logged(cmd, &app_dir.join("data").join("server.log")) {
        Ok(child) => {
            let mut ok = false;
            for _ in 0..100 {
                std::thread::sleep(Duration::from_millis(200));
                if port_open(port, 400) {
                    ok = true;
                    break;
                }
            }
            if !ok {
                log_line(app_dir, "сервер не поднялся за 20 с — открываю окно всё равно");
            }
            Some(child)
        }
        Err(e) => {
            log_line(app_dir, &format!("не удалось запустить сервер ({}): {}", node, e));
            None
        }
    }
}

fn start_tts(app_dir: &Path, tts_port: u16) -> (Option<Child>, bool) {
    if port_open(tts_port, 400) {
        if is_omnivoice(tts_port) {
            log_line(
                app_dir,
                "TTS уже запущен (OmniVoice) — остановлю его при закрытии окна",
            );
            return (None, true);
        }
        log_line(app_dir, "порт TTS занят другим сервисом — не трогаю его");
        return (None, false);
    }
    let py = app_dir.join("tts").join("ov.venv").join("Scripts").join("python.exe");
    let svc = app_dir.join("tts").join("ov_service.py");
    if !py.is_file() || !svc.is_file() {
        log_line(app_dir, "TTS-окружение не найдено (tts/ov.venv) — работаем на браузерном голосе");
        return (None, false);
    }
    log_line(app_dir, "TTS не запущен — стартую OmniVoice");
    let mut cmd = Command::new(&py);
    cmd.args(["-u", "-W", "ignore"])
        .arg(&svc)
        .current_dir(app_dir)
        .env("OV_PORT", tts_port.to_string())
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .env("HF_HUB_DISABLE_PROGRESS_BARS", "1")
        .env("TQDM_DISABLE", "1");
    match spawn_logged(cmd, &app_dir.join("data").join("tts.log")) {
        Ok(child) => (Some(child), false),
        Err(e) => {
            log_line(app_dir, &format!("не удалось запустить TTS: {}", e));
            (None, false)
        }
    }
}

fn kill_pid_tree(pid: u32) {
    let mut cmd = Command::new("taskkill.exe");
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    hide_window(&mut cmd);
    let _ = cmd.status();
}

fn kill_by_port(port: u16) {
    let ps = format!(
        "Get-NetTCPConnection -LocalPort {} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object {{ Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }}",
        port
    );
    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", &ps])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    hide_window(&mut cmd);
    let _ = cmd.status();
}

fn stop_tts(app_dir: &Path, tts_port: u16, child: Option<Child>, adopted: bool) {
    if child.is_none() && !adopted {
        return;
    }
    if child.is_some() {
        log_line(app_dir, "останавливаю TTS, запущенный приложением");
    } else {
        log_line(app_dir, "останавливаю TTS, работавший до запуска окна");
    }
    if let Some(mut c) = child {
        let pid = c.id();
        kill_pid_tree(pid);
        let _ = c.wait();
    }
    let mut closed = false;
    for _ in 0..8 {
        if !port_open(tts_port, 250) {
            closed = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    if !closed && port_open(tts_port, 300) {
        log_line(app_dir, "TTS всё ещё слушает порт — останавливаю процесс на порту");
        kill_by_port(tts_port);
        std::thread::sleep(Duration::from_millis(500));
    }
    if port_open(tts_port, 250) {
        log_line(app_dir, "не удалось остановить TTS — порт всё ещё занят");
    } else {
        log_line(app_dir, "TTS остановлен");
    }
}

fn stop_server(app_dir: &Path, port: u16, child: Option<Child>) {
    let Some(mut c) = child else {
        return;
    };
    log_line(app_dir, "останавливаю сервер, запущенный приложением");
    let pid = c.id();
    kill_pid_tree(pid);
    let _ = c.wait();
    for _ in 0..6 {
        if !port_open(port, 250) {
            return;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    if port_open(port, 300) {
        kill_by_port(port);
    }
}

fn cleanup(app: &AppHandle) {
    let Some(state) = app.try_state::<Mutex<DesktopState>>() else {
        return;
    };
    let (app_dir, port, tts_port, server, tts_child, tts_adopted) = {
        let Ok(mut st) = state.lock() else {
            return;
        };
        if st.shutting_down {
            return;
        }
        st.shutting_down = true;
        let vals = (
            st.app_dir.clone(),
            st.port,
            st.tts_port,
            st.server.take(),
            st.tts_child.take(),
            st.tts_adopted,
        );
        st.tts_adopted = false;
        st.shortcut_actions.clear();
        vals
    };
    log_line(&app_dir, "окно закрыто — останавливаю TTS и сервер");
    stop_tts(&app_dir, tts_port, tts_child, tts_adopted);
    stop_server(&app_dir, port, server);
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn on_global_shortcut(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    let pressed = event.state == ShortcutState::Pressed;
    let released = event.state == ShortcutState::Released;
    if !pressed && !released {
        return;
    }
    let action = {
        let Some(state) = app.try_state::<Mutex<DesktopState>>() else {
            return;
        };
        let Ok(st) = state.lock() else {
            return;
        };
        st.shortcut_actions.get(&shortcut.id()).cloned()
    };
    let Some(action) = action else {
        return;
    };
    if pressed {
        if let Some(state) = app.try_state::<Mutex<DesktopState>>() {
            if let Ok(st) = state.lock() {
                log_line(&st.app_dir, &format!("глобальный хоткей: {} (нажата)", action));
            }
        }
        show_main(app);
    }
    if let Some(w) = app.get_webview_window("main") {
        let id_js = serde_json::to_string(&action).unwrap_or_else(|_| "\"mic\"".into());
        let phase = if pressed { "down" } else { "up" };
        let _ = w.eval(&format!(
            "window.__egeGlobalHotkey && window.__egeGlobalHotkey({}, \"{}\");",
            id_js, phase
        ));
    }
}

/// Наши сочетания хранятся как `Ctrl+Alt+KeyM` / `Ctrl+Space`.
/// Tauri/global-hotkey ждёт `Control+Alt+M` / `Control+Space`.
fn combo_to_accel(combo: &str) -> String {
    let combo = combo.trim();
    if combo.is_empty() {
        return String::new();
    }
    let parts: Vec<&str> = combo.split('+').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        return String::new();
    }
    let mut mods: Vec<&str> = Vec::new();
    for &p in &parts[..parts.len() - 1] {
        match p {
            "Ctrl" | "Control" => mods.push("Control"),
            "Alt" => mods.push("Alt"),
            "Shift" => mods.push("Shift"),
            "Meta" | "Super" | "Cmd" | "Command" => mods.push("Super"),
            _ => {}
        }
    }
    let raw = parts[parts.len() - 1];
    let key: String = if let Some(rest) = raw.strip_prefix("Key") {
        rest.to_string()
    } else if let Some(rest) = raw.strip_prefix("Digit") {
        rest.to_string()
    } else {
        match raw {
            "Space" => "Space".into(),
            "Enter" | "NumpadEnter" => "Enter".into(),
            "Escape" => "Escape".into(),
            "Backspace" => "Backspace".into(),
            "Delete" => "Delete".into(),
            "Tab" => "Tab".into(),
            "Comma" => "Comma".into(),
            "Period" => "Period".into(),
            "Slash" => "Slash".into(),
            "Backslash" => "Backslash".into(),
            "Minus" => "Minus".into(),
            "Equal" => "Equal".into(),
            "BracketLeft" => "BracketLeft".into(),
            "BracketRight" => "BracketRight".into(),
            "Semicolon" => "Semicolon".into(),
            "Quote" => "Quote".into(),
            "Backquote" => "Backquote".into(),
            "ArrowUp" => "ArrowUp".into(),
            "ArrowDown" => "ArrowDown".into(),
            "ArrowLeft" => "ArrowLeft".into(),
            "ArrowRight" => "ArrowRight".into(),
            other => other.to_string(),
        }
    };
    if mods.is_empty() {
        key
    } else {
        format!("{}+{}", mods.join("+"), key)
    }
}

#[derive(Deserialize)]
struct HotkeyDef {
    id: String,
    combo: String,
}

#[tauri::command]
fn set_global_hotkeys(
    app: AppHandle,
    state: State<'_, Mutex<DesktopState>>,
    hotkeys: Vec<HotkeyDef>,
) -> Result<Vec<String>, String> {
    let _ = app.global_shortcut().unregister_all();
    let mut new_map: HashMap<u32, String> = HashMap::new();
    let mut registered: Vec<String> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    for hk in hotkeys {
        let accel = combo_to_accel(&hk.combo);
        if accel.is_empty() {
            continue;
        }
        match accel.parse::<Shortcut>() {
            Ok(shortcut) => match app.global_shortcut().register(shortcut) {
                Ok(()) => {
                    new_map.insert(shortcut.id(), hk.id.clone());
                    registered.push(accel);
                }
                Err(e) => errors.push(format!("{}: {}", accel, e)),
            },
            Err(e) => errors.push(format!("{}: {}", accel, e)),
        }
    }
    if let Ok(mut st) = state.lock() {
        st.shortcut_actions = new_map;
        st.registered_shortcuts = registered;
        log_line(&st.app_dir, &format!("глобальные хоткеи: {:?}", st.registered_shortcuts));
        for err in &errors {
            log_line(&st.app_dir, &format!("глобальный хоткей не зарегистрирован: {}", err));
        }
    }
    Ok(errors)
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(on_global_shortcut)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![set_global_hotkeys])
        .setup(|app| {
            let app_dir = find_app_dir().ok_or("не найден каталог приложения (server.mjs рядом с exe)")?;
            let _ = fs::create_dir_all(app_dir.join("data"));
            let port = env_port("PORT", 7777);
            let tts_port = env_port("TTS_PORT", 7788);
            log_line(&app_dir, "запуск нативного приложения");

            let server = start_server(&app_dir, port, tts_port);
            let (tts_child, tts_adopted) = start_tts(&app_dir, tts_port);

            app.manage(Mutex::new(DesktopState {
                app_dir: app_dir.clone(),
                port,
                tts_port,
                server,
                tts_child,
                tts_adopted,
                shortcut_actions: HashMap::new(),
                registered_shortcuts: Vec::new(),
                shutting_down: false,
            }));

            let url = format!("http://127.0.0.1:{}", port);
            let parsed = url
                .parse()
                .map_err(|e| format!("неверный адрес {}: {}", url, e))?;
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed))
                .title("ЕГЭ-репетитор")
                .inner_size(1280.0, 900.0)
                .min_inner_size(880.0, 600.0)
                .center()
                .build()?;

            // иконка в трее + меню «Открыть» / «Выход»
            let show_item = MenuItem::with_id(app, "tray_show", "Открыть ЕГЭ-репетитор", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "tray_quit", "Выход (остановить TTS)", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&show_item, &sep, &quit_item])?;
            let mut tray = TrayIconBuilder::new()
                .tooltip("ЕГЭ-репетитор")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "tray_show" => show_main(app),
                    "tray_quit" => {
                        cleanup(app);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            log_line(&app_dir, "окно и трей готовы");
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let app = window.app_handle();
                cleanup(app);
                app.exit(0);
            }
        })
        .build(tauri::generate_context!())
        .expect("ошибка сборки Tauri-приложения");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { .. } | RunEvent::Exit => {
            cleanup(app_handle);
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn combos_convert_to_valid_accelerators() {
        assert_eq!(combo_to_accel("Alt+KeyM"), "Alt+M");
        assert_eq!(combo_to_accel("Ctrl+Space"), "Control+Space");
        assert_eq!(combo_to_accel("Ctrl+Enter"), "Control+Enter");
        assert_eq!(combo_to_accel("Meta+Shift+KeyK"), "Super+Shift+K");
        assert_eq!(combo_to_accel(""), "");
        for accel in ["Alt+M", "Control+Space", "Control+Enter", "Super+Shift+K"] {
            assert!(accel.parse::<Shortcut>().is_ok(), "не парсится {}", accel);
        }
    }
}
