#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{Manager, RunEvent};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

struct EngineChild(Mutex<Option<Child>>);

fn resolve_guard_root() -> PathBuf {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(parent) = manifest_dir.parent() {
        if parent.join("bin").join("aura-guard.mjs").exists() {
            return parent.to_path_buf();
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn extract_url(line: &str) -> Option<String> {
    let idx = line.find("http://127.0.0.1:")?;
    let rest = &line[idx..];
    let url = rest.split_whitespace().next()?.trim();
    if url.contains("?t=") {
        Some(url.to_string())
    } else {
        None
    }
}

/// An installed build keeps its own Node and app files next to the exe. Returns (node, entry, home).
fn installed_layout() -> Option<(PathBuf, PathBuf, PathBuf)> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let node = dir.join("node").join("node.exe");
    let entry = dir.join("app").join("bin").join("reo-installed.mjs");
    if !(node.exists() && entry.exists()) {
        return None;
    }
    // Per-user data lives outside the (possibly read-only) install folder.
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from)?;
    Some((node, entry, base.join("SPIL REO").join("home")))
}

fn main() {
    let mut cmd;
    if let Some((node, entry, home)) = installed_layout() {
        let _ = std::fs::create_dir_all(&home);
        cmd = Command::new(node);
        cmd.arg("--experimental-strip-types")
            .arg("--disable-warning=ExperimentalWarning")
            .arg(&entry)
            .arg("ui")
            .arg("--no-open")
            .env("REO_HOME", &home)
            .current_dir(&home)
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
    } else {
        let root = resolve_guard_root();
        let entry = root.join("bin").join("aura-guard.mjs");
        cmd = Command::new("node");
        cmd.arg(&entry)
            .arg("ui")
            .arg("--no-open")
            .current_dir(&root)
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
    }

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().expect("Failed to start SPIL REO Node engine");
    let stdout = child.stdout.take().expect("Missing engine stdout");

    let mut launch_url: Option<String> = None;
    let mut reader = BufReader::new(stdout);
    for line in (&mut reader).lines().map_while(Result::ok) {
        if let Some(u) = extract_url(&line) {
            launch_url = Some(u);
            break;
        }
    }
    std::thread::spawn(move || for _ in reader.lines() {});

    let app = tauri::Builder::default()
        .manage(EngineChild(Mutex::new(Some(child))))
        .setup(move |app| {
            if let (Some(win), Some(url)) = (app.get_webview_window("main"), launch_url.clone()) {
                let parsed: tauri::Url = url.parse()?;
                win.navigate(parsed)?;
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Failed to build SPIL REO desktop app");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            if let Some(state) = app_handle.try_state::<EngineChild>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(mut c) = guard.take() {
                        let _ = c.kill();
                    }
                }
            }
        }
    });
}
