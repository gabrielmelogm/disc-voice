#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(any(windows, target_os = "linux"))]
mod app;
#[cfg(any(windows, target_os = "linux"))]
mod browser;
#[cfg(any(windows, target_os = "linux"))]
mod call;
#[cfg(any(windows, target_os = "linux"))]
mod camera;
#[cfg(any(windows, target_os = "linux"))]
mod discord_rpc;
#[cfg(any(windows, target_os = "linux"))]
mod game_overlay;
#[cfg(target_os = "linux")]
mod gnome_shell;
#[cfg(target_os = "linux")]
mod kwin;
#[cfg(target_os = "linux")]
mod layer_shell;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(any(windows, target_os = "linux"))]
mod migrate;
#[cfg(any(windows, target_os = "linux"))]
mod notify;
#[cfg(any(windows, target_os = "linux"))]
mod overlay;
#[cfg(any(windows, target_os = "linux"))]
mod pip;
#[cfg(any(windows, target_os = "linux"))]
mod ptt;
#[cfg(any(windows, target_os = "linux"))]
mod room_chat;
#[cfg(any(windows, target_os = "linux"))]
mod screen;
#[cfg(any(windows, target_os = "linux"))]
mod sounds;
#[cfg(any(windows, target_os = "linux"))]
mod tray;
#[cfg(windows)]
mod webview2;
#[cfg(target_os = "linux")]
mod x11_windows;
#[cfg(target_os = "linux")]
mod xwayland_overlay;

#[cfg(any(windows, target_os = "linux"))]
fn main() {
    #[cfg(target_os = "linux")]
    linux::use_bundled_fonts();
    // The overlay over games in GNOME through XWayland: a helper of the app (xwayland_overlay.rs).
    #[cfg(target_os = "linux")]
    if std::env::args().any(|arg| arg == xwayland_overlay::ARG) {
        xwayland_overlay::run_helper();
        return;
    }
    migrate::legacy_data();
    app::run();
}

#[cfg(not(any(windows, target_os = "linux")))]
fn main() {
    eprintln!("noxxie está disponível somente para Windows e Linux.");
    std::process::exit(1);
}
