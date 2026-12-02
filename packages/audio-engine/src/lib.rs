pub mod backend;
mod engine;
pub mod signal;
pub mod system;

#[cfg(any(windows, target_os = "macos"))]
mod cpal_host;
#[cfg(target_os = "linux")]
mod pulse;
#[cfg(target_os = "linux")]
mod system_pulse;
#[cfg(windows)]
mod system_windows;

#[cfg(any(windows, target_os = "macos"))]
pub use cpal_host::CpalBackend;
pub use engine::*;
#[cfg(target_os = "linux")]
pub use pulse::{PulseBackend, PulseDevice};
pub use system::SystemAudio;
