pub mod backend;
mod engine;
pub mod format;
pub mod screen;
mod worker;

#[cfg(target_os = "linux")]
mod pipewire;
#[cfg(target_os = "linux")]
pub mod portal;
#[cfg(target_os = "linux")]
mod pw_stream;
#[cfg(target_os = "linux")]
mod screencast;
#[cfg(windows)]
mod wgc;

pub use backend::{RawFrame, RawSize};
pub use engine::*;
#[cfg(target_os = "linux")]
pub use pipewire::PipeWireBackend;
pub use screen::{
    CancelToken, ScreenBackend, ScreenEngine, ScreenInfo, ScreenRequest, ScreenSource, SourceKind,
};
#[cfg(target_os = "linux")]
pub use screencast::ScreenCastBackend;
#[cfg(windows)]
pub use wgc::WgcBackend;
