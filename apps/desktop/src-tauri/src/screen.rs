//! Screen sharing commands, backed by the native engine: the ScreenCast
//! portal plus PipeWire on Linux, Windows.Graphics.Capture on Windows,
//! ScreenCaptureKit on macOS 14+. Other platforms report that the feature is
//! unavailable.

/// Whether native screen capture exists on this platform.
#[tauri::command]
pub fn screen_native() -> bool {
    #[cfg(target_os = "macos")]
    return disc_video::sck::supported();
    #[cfg(not(target_os = "macos"))]
    cfg!(any(windows, target_os = "linux"))
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
pub mod native {
    use disc_video::{ScreenEngine, ScreenInfo, ScreenRequest};
    use std::time::Duration;
    use tauri::{
        ipc::{Channel, InvokeResponseBody, Response},
        State,
    };

    /// Long enough to avoid busy polling, short enough to notice a stop.
    const FRAME_WAIT: Duration = Duration::from_millis(250);

    async fn blocking<T: Send + 'static>(
        engine: &State<'_, ScreenEngine>,
        work: impl FnOnce(ScreenEngine) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let engine = engine.inner().clone();
        tauri::async_runtime::spawn_blocking(move || work(engine))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Opens the system picker; resolves once the user chose (the capture
    /// info) or dismissed it (`null`). `screen_stop` cancels a pending call.
    #[tauri::command]
    pub async fn screen_start(
        engine: State<'_, ScreenEngine>,
        request: ScreenRequest,
    ) -> Result<Option<ScreenInfo>, String> {
        blocking(&engine, move |engine| engine.start(request)).await
    }

    #[tauri::command]
    pub async fn screen_stop(engine: State<'_, ScreenEngine>) -> Result<(), String> {
        blocking(&engine, |engine| {
            engine.stop();
            Ok(())
        })
        .await
    }

    /// The next JPEG frame as raw bytes (an `ArrayBuffer` in JavaScript),
    /// or an empty buffer when none arrived in time (screens only send
    /// frames when their content changes).
    #[tauri::command]
    pub async fn screen_frame(engine: State<'_, ScreenEngine>) -> Result<Response, String> {
        let frame = blocking(&engine, |engine| engine.next_frame(FRAME_WAIT)).await?;
        Ok(Response::new(
            frame.map(|frame| frame.to_vec()).unwrap_or_default(),
        ))
    }

    /// The computer's audio being shared with the screen (WebView2 calls;
    /// the Linux call engine captures its own).
    #[cfg(any(windows, target_os = "linux"))]
    #[derive(Default)]
    pub struct ScreenAudio(pub(super) std::sync::Mutex<Option<disc_audio::SystemAudio>>);

    /// 20 ms per message: two capture chunks.
    const AUDIO_MESSAGE: usize = disc_audio::system::CHUNK_SAMPLES * 2;

    /// Starts capturing the computer's audio, leaving out this app's (so
    /// the call is never sent back). Each message on `on_audio` is 20 ms of
    /// 48 kHz stereo, interleaved little-endian `f32`.
    #[cfg(any(windows, target_os = "linux"))]
    #[tauri::command]
    pub async fn screen_audio_start(
        audio: State<'_, ScreenAudio>,
        on_audio: Channel<InvokeResponseBody>,
    ) -> Result<(), String> {
        let mut pending: Vec<u8> = Vec::with_capacity(AUDIO_MESSAGE * 4);
        let capture = tauri::async_runtime::spawn_blocking(move || {
            disc_audio::SystemAudio::start(move |chunk| {
                pending.extend(chunk.iter().flat_map(|sample| sample.to_le_bytes()));
                if pending.len() >= AUDIO_MESSAGE * 4 {
                    let _ = on_audio.send(InvokeResponseBody::Raw(std::mem::take(&mut pending)));
                    pending.reserve(AUDIO_MESSAGE * 4);
                }
            })
        })
        .await
        .map_err(|error| error.to_string())??;
        // Replacing an older capture stops it.
        *audio.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(capture);
        Ok(())
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[tauri::command]
    pub async fn screen_audio_stop(audio: State<'_, ScreenAudio>) -> Result<(), String> {
        let capture = audio.0.lock().unwrap_or_else(|e| e.into_inner()).take();
        // Joins the capture thread off the IPC thread.
        tauri::async_runtime::spawn_blocking(move || drop(capture))
            .await
            .map_err(|error| error.to_string())
    }

    /// On macOS the screen's own ScreenCaptureKit stream carries the
    /// computer's audio (without this app's); this sends it on `on_audio`,
    /// in the same 20 ms messages as the other platforms.
    #[cfg(target_os = "macos")]
    #[tauri::command]
    pub fn screen_audio_start(on_audio: Channel<InvokeResponseBody>) {
        const MESSAGE_BYTES: usize = AUDIO_MESSAGE * 4;
        let mut pending: Vec<u8> = Vec::with_capacity(MESSAGE_BYTES * 2);
        disc_video::sck::set_audio_sink(Some(Box::new(move |samples: &[f32]| {
            pending.extend(samples.iter().flat_map(|sample| sample.to_le_bytes()));
            while pending.len() >= MESSAGE_BYTES {
                let rest = pending.split_off(MESSAGE_BYTES);
                let message = std::mem::replace(&mut pending, rest);
                let _ = on_audio.send(InvokeResponseBody::Raw(message));
            }
        })));
    }

    #[cfg(target_os = "macos")]
    #[tauri::command]
    pub fn screen_audio_stop() {
        disc_video::sck::set_audio_sink(None);
    }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub mod native {
    const UNSUPPORTED: &str =
        "O compartilhamento de tela ainda não está disponível nesta plataforma.";

    /// Extra IPC arguments (the request) are ignored by Tauri.
    #[tauri::command]
    pub fn screen_start() -> Result<(), String> {
        Err(UNSUPPORTED.into())
    }

    #[tauri::command]
    pub fn screen_stop() -> Result<(), String> {
        Ok(())
    }

    #[tauri::command]
    pub fn screen_frame() -> Result<Vec<u8>, String> {
        Err(UNSUPPORTED.into())
    }

    #[tauri::command]
    pub fn screen_audio_start() -> Result<(), String> {
        Err("A captura do áudio do computador não está disponível nesta plataforma.".into())
    }

    #[tauri::command]
    pub fn screen_audio_stop() {}
}

/// Registers the native engine.
pub fn manage(app: &tauri::App) -> Result<(), String> {
    use tauri::Manager;
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    app.manage(disc_video::ScreenEngine::new()?);
    #[cfg(windows)]
    {
        // The Windows picker is a dialog owned by the main window.
        let window = app
            .get_webview_window("main")
            .ok_or("A janela principal não foi encontrada.")?;
        let hwnd = window.hwnd().map_err(|error| error.to_string())?;
        app.manage(disc_video::ScreenEngine::new_for_window(hwnd.0 as isize)?);
    }
    #[cfg(any(windows, target_os = "linux"))]
    app.manage(native::ScreenAudio::default());
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    let _ = app;
    Ok(())
}

/// Ends any sharing (and closes an open picker) when the window closes.
pub fn shutdown(window: &tauri::Window) {
    use tauri::Manager;
    if let Some(engine) = window.try_state::<disc_video::ScreenEngine>() {
        engine.shutdown();
    }
    #[cfg(any(windows, target_os = "linux"))]
    if let Some(audio) = window.try_state::<native::ScreenAudio>() {
        audio.0.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
    #[cfg(target_os = "macos")]
    disc_video::sck::set_audio_sink(None);
}
