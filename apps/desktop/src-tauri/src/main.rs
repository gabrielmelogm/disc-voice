#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod app;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod browser;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod call;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod camera;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod discord_rpc;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod game_overlay;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(any(windows, target_os = "linux"))]
mod migrate;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod notify;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod overlay;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod pip;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod ptt;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod room_chat;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod screen;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod sounds;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod tray;
#[cfg(windows)]
mod webview2;

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
fn main() {
    #[cfg(target_os = "linux")]
    linux::use_bundled_fonts();
    // The app never shipped for macOS as Disc Voice: there is nothing to move there.
    #[cfg(any(windows, target_os = "linux"))]
    migrate::legacy_data();
    app::run();
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn main() {
    eprintln!("noxxie está disponível somente para Windows, Linux e macOS.");
    std::process::exit(1);
}
