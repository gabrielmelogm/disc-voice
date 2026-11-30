//! The app was called Disc Voice, with the identifier `dev.discvoice.desktop`.
//! Tauri keeps the data of each identifier apart (the webview's localStorage,
//! with the session and settings, lives there too), so on the first start as
//! noxxie the old folders are copied to the new ones. The frontend then renames
//! the `discvoice.*` keys (src/lib/storageMigration.ts).

use std::{
    fs, io,
    path::{Path, PathBuf},
};

const OLD_IDENTIFIER: &str = "dev.discvoice.desktop";
const IDENTIFIER: &str = "dev.noxxie.desktop";

/// Runs before the webview starts, so its data folder is not in use yet.
pub fn legacy_data() {
    for base in bases() {
        let (old, new) = (base.join(OLD_IDENTIFIER), base.join(IDENTIFIER));
        if new.exists() || !old.is_dir() {
            continue;
        }
        if let Err(error) = copy_dir(&old, &new) {
            eprintln!(
                "noxxie: não foi possível copiar os dados de {}: {error}",
                old.display()
            );
            // A half copy would hide the old data from the next attempt.
            let _ = fs::remove_dir_all(&new);
        }
    }
}

/// The folders Tauri and the webview use for app data, per platform.
fn bases() -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        ["LOCALAPPDATA", "APPDATA"]
            .iter()
            .filter_map(|name| std::env::var_os(name).map(PathBuf::from))
            .collect()
    }
    #[cfg(not(windows))]
    {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let xdg = |name: &str, fallback: &str| {
            std::env::var_os(name)
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .or_else(|| home.as_ref().map(|home| home.join(fallback)))
        };
        [
            xdg("XDG_DATA_HOME", ".local/share"),
            xdg("XDG_CONFIG_HOME", ".config"),
        ]
        .into_iter()
        .flatten()
        .collect()
    }
}

fn copy_dir(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let target = to.join(entry.file_name());
        if kind.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else if kind.is_file() {
            // Lock files of a webview that is still open fail to copy; skip them.
            if let Err(error) = fs::copy(entry.path(), &target) {
                if error.kind() != io::ErrorKind::PermissionDenied {
                    return Err(error);
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_nested_folders() {
        let root = std::env::temp_dir().join(format!("noxxie-migrate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let old = root.join("old");
        fs::create_dir_all(old.join("EBWebView/Default")).unwrap();
        fs::write(old.join("EBWebView/Default/Local State"), "session").unwrap();
        copy_dir(&old, &root.join("new")).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("new/EBWebView/Default/Local State")).unwrap(),
            "session"
        );
        fs::remove_dir_all(&root).unwrap();
    }
}
