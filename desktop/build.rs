fn main() {
    let attrs = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(&["set_global_hotkeys"]));
    tauri_build::try_build(attrs).expect("failed to run tauri-build");
}
