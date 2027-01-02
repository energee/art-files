//! A marker blocks older O_EXCL writers. The OS releases the actual lock on
//! process exit, so only an abandoned Captiva marker can be reused.
use same_file::Handle;
use std::{
    fs::{self, OpenOptions, TryLockError},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use tauri::Manager;
use tauri_plugin_fs::FsExt;

const MARKER: &[u8] = b"Captiva document save lock v1\n";

fn lock_name_parts(name: &str) -> Option<(&str, &str)> {
    let at = name
        .rfind(".saving-lock.")
        .or_else(|| name.strip_suffix(".saving-lock").map(str::len))?;
    let suffix = &name[at + ".saving-lock".len()..];
    if !suffix.is_empty() && suffix[1..].contains('.') {
        return None;
    }
    Some((&name[..at], suffix))
}

fn destination_for_lock(path: &Path) -> io::Result<PathBuf> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "Invalid save lock path");
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err(invalid());
    }
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(invalid)?;
    let (stem, suffix) = lock_name_parts(name).ok_or_else(invalid)?;
    if stem.is_empty() && suffix.is_empty() {
        return Err(invalid());
    }
    Ok(path.with_file_name(format!("{stem}{suffix}")))
}

fn is_staged_sibling(lock: &Path, staged: &Path) -> bool {
    if staged.parent() != lock.parent() {
        return false;
    }
    let Some((stem, suffix)) = lock
        .file_name()
        .and_then(|s| s.to_str())
        .and_then(lock_name_parts)
    else {
        return false;
    };
    let Some(name) = staged.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let prefix = format!("{stem}.saving-");
    let Some(uuid) = name
        .strip_prefix(&prefix)
        .and_then(|s| s.strip_suffix(suffix))
    else {
        return false;
    };
    uuid.len() == 36
        && uuid.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

// An export may touch only a dialog-authorized file, or the exact PDF/PSD
// mask sibling of its dialog-authorized art file. Never authorize a directory.
fn export_destination_allowed(
    path: &Path,
    paired_with: Option<&Path>,
    allowed: impl Fn(&Path) -> bool,
) -> bool {
    if allowed(path) {
        return true;
    }
    let Some(art) = paired_with else {
        return false;
    };
    if !allowed(art) || path.parent() != art.parent() {
        return false;
    }
    let Some(extension) = path.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    if !extension.eq_ignore_ascii_case("pdf") && !extension.eq_ignore_ascii_case("psd") {
        return false;
    }
    let Some(stem) = art.file_stem().and_then(|s| s.to_str()) else {
        return false;
    };
    path == art.with_file_name(format!("{stem}-mask.{extension}"))
}

struct SavePaths {
    lock: PathBuf,
    staged: PathBuf,
    destination: PathBuf,
}

fn canonical_save_path(path: &Path) -> io::Result<PathBuf> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "Invalid save path");
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err(invalid());
    }
    let parent = path.parent().ok_or_else(invalid)?;
    let name = path.file_name().ok_or_else(invalid)?;
    Ok(fs::canonicalize(parent)?.join(name))
}

fn prepare_paths(lock: &Path, staged: &Path) -> io::Result<SavePaths> {
    destination_for_lock(lock)?;
    if !is_staged_sibling(lock, staged) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid staged save path",
        ));
    }
    // Pin permission grants and the native lock to the same real directory.
    // Swapping a symlinked parent later cannot redirect the authorized helper.
    let lock = canonical_save_path(lock)?;
    let staged = lock.parent().unwrap().join(staged.file_name().unwrap());
    match fs::symlink_metadata(&staged) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(error),
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "Staged save path already exists",
            ))
        }
    }
    let destination = destination_for_lock(&lock)?;
    Ok(SavePaths {
        lock,
        staged,
        destination,
    })
}

struct SaveLock {
    path: PathBuf,
    handle: Handle,
    remove_on_drop: bool,
}

impl tauri::Resource for SaveLock {}

impl SaveLock {
    // A contender can open the old inode just before another writer removes
    // it. Never treat that detached handle as ownership of a replacement.
    fn owns_path(&self) -> bool {
        fs::symlink_metadata(&self.path).is_ok_and(|m| m.is_file())
            && Handle::from_path(&self.path).is_ok_and(|other| other == self.handle)
    }

    fn sync(&self, path: &Path) -> io::Result<()> {
        let invalid =
            || io::Error::new(io::ErrorKind::PermissionDenied, "Invalid staged save path");
        if !self.owns_path()
            || !is_staged_sibling(&self.path, path)
            || !fs::symlink_metadata(path)?.is_file()
        {
            return Err(invalid());
        }
        let mut options = OpenOptions::new();
        options.write(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NOFOLLOW);
        #[cfg(windows)]
        std::os::windows::fs::OpenOptionsExt::custom_flags(&mut options, 0x00200000); // OPEN_REPARSE_POINT
        let file = options.open(path)?;
        if !file.metadata()?.is_file() {
            return Err(invalid());
        }
        file.sync_all()
    }
}

impl Drop for SaveLock {
    fn drop(&mut self) {
        // Unlink before releasing the OS guard. A failed unlink leaves a
        // recognized orphan, not an invitation to break another writer's lock.
        if self.remove_on_drop && self.owns_path() {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn acquire(path: PathBuf) -> io::Result<Option<(SaveLock, bool)>> {
    acquire_with(path, |file| file.write_all(MARKER))
}

fn acquire_with(
    path: PathBuf,
    initialize: impl FnOnce(&mut fs::File) -> io::Result<()>,
) -> io::Result<Option<(SaveLock, bool)>> {
    destination_for_lock(&path)?;
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    let (mut file, interrupted) = match options.create_new(true).open(&path) {
        Ok(created) => (created, false),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
            let meta = fs::symlink_metadata(&path)?;
            if !meta.is_file() || meta.len() != MARKER.len() as u64 {
                return Ok(None);
            }
            // Never truncate or write an existing marker. Opening read/write
            // permits exclusive locking on network filesystems that require it.
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NOFOLLOW);
            #[cfg(windows)]
            std::os::windows::fs::OpenOptionsExt::custom_flags(&mut options, 0x00200000); // OPEN_REPARSE_POINT
            (options.create_new(false).open(&path)?, true)
        }
        Err(err) => return Err(err),
    };
    let initialized = (|| {
        match file.try_lock() {
            Ok(()) => (),
            Err(TryLockError::WouldBlock) => return Ok(false),
            Err(TryLockError::Error(err)) => return Err(err),
        }
        if interrupted {
            let mut bytes = [0; MARKER.len()];
            file.read_exact(&mut bytes)?;
            return Ok(bytes == MARKER);
        }
        initialize(&mut file)?;
        Ok(true)
    })();
    // Construct the owner even when marker initialization failed: ENOSPC or
    // a failed OS lock must not strand our own empty/partial marker forever.
    // A foreign or active marker, however, is never ours to remove.
    let mut lock = SaveLock {
        path,
        handle: Handle::from_file(file)?,
        remove_on_drop: !interrupted,
    };
    if !initialized? {
        return Ok(None);
    }
    lock.remove_on_drop = true;
    Ok(lock.owns_path().then_some((lock, interrupted)))
}

#[derive(serde::Serialize)]
pub struct Lease {
    rid: tauri::ResourceId,
    interrupted: bool,
}

#[tauri::command]
pub async fn acquire_save_lock(
    webview: tauri::Webview,
    path: PathBuf,
    staged_path: PathBuf,
    paired_with: Option<PathBuf>,
) -> Result<Option<Lease>, String> {
    let paths = prepare_paths(&path, &staged_path).map_err(|err| err.to_string())?;
    let paired_with = paired_with
        .as_deref()
        .map(canonical_save_path)
        .transpose()
        .map_err(|err| err.to_string())?;
    let scope = webview.fs_scope();
    let document = paths
        .destination
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("label") || ext.eq_ignore_ascii_case("master"));
    if !document {
        if !export_destination_allowed(&paths.destination, paired_with.as_deref(), |p| {
            scope.is_allowed(p)
        }) {
            return Err("Export destination is outside the filesystem scope".into());
        }
        // Never add a derived mask to the runtime scope: it must not become
        // permission to derive a further "-mask" sibling on a later call.
        // Existing mask-only capability paths cover its final replacement.
    }
    scope
        .allow_file(&paths.staged)
        .map_err(|err| err.to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || acquire(paths.lock))
        .await
        .map_err(|err| err.to_string())?
        .map_err(|err| err.to_string())?;
    Ok(result.map(|(lock, interrupted)| Lease {
        rid: webview.resources_table().add(lock),
        interrupted,
    }))
}

/** Flush only a writer's exact staged sibling, inside its filesystem scope.
 * The resource belongs to this webview and must still own its lock path. */
#[tauri::command]
pub async fn sync_save_file(
    webview: tauri::Webview,
    rid: tauri::ResourceId,
    path: PathBuf,
) -> Result<(), String> {
    // Resolve only the parent, preserving a final symlink for sync to reject.
    let path = canonical_save_path(&path).map_err(|err| err.to_string())?;
    if !webview.fs_scope().is_allowed(&path) {
        return Err("Staged save path is outside the filesystem scope".into());
    }
    let lock = webview
        .resources_table()
        .get::<SaveLock>(rid)
        .map_err(|err| err.to_string())?;
    tauri::async_runtime::spawn_blocking(move || lock.sync(&path))
        .await
        .map_err(|err| err.to_string())?
        .map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exclusive_until_drop_and_abandoned_markers_are_recoverable() {
        let root = std::env::temp_dir().join(format!("captiva-lock-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        for ext in ["label", "MASTER", "pdf", "PSD", "ai", "zip"] {
            let path = root.join(format!("Bière.saving-lock.{ext}"));
            let (first, interrupted) = acquire(path.clone()).unwrap().unwrap();
            assert!(!interrupted);
            assert!(acquire(path.clone()).unwrap().is_none());
            drop(first);
            assert!(!path.exists());
            fs::write(&path, MARKER).unwrap();
            let (resumed, interrupted) = acquire(path.clone()).unwrap().unwrap();
            assert!(interrupted);
            assert!(acquire(path.clone()).unwrap().is_none());
            drop(resumed);
            assert!(!path.exists());
        }
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn failed_marker_initialization_removes_only_the_owned_partial_file() {
        let root = std::env::temp_dir().join(format!("captiva-init-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let path = root.join("x.saving-lock.label");
        for kind in [
            io::ErrorKind::StorageFull,
            io::ErrorKind::PermissionDenied,
            io::ErrorKind::BrokenPipe,
        ] {
            let result = acquire_with(path.clone(), |file| {
                file.write_all(&MARKER[..4])?;
                Err(io::Error::new(kind, "injected storage failure"))
            });
            assert!(result.is_err_and(|error| error.kind() == kind));
            assert!(!path.exists());
            let (retry, interrupted) = acquire(path.clone()).unwrap().unwrap();
            assert!(!interrupted);
            drop(retry);
        }
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn sync_is_limited_to_the_owned_staged_sibling_and_rejects_links() {
        let root = std::env::temp_dir().join(format!("captiva-sync-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let uuid = "11111111-1111-4111-8111-111111111111";
        for ext in ["label", "MASTER", "pdf", "PSD", "ai", "zip"] {
            let path = root.join(format!("Bière.saving-lock.{ext}"));
            let staged = root.join(format!("Bière.saving-{uuid}.{ext}"));
            let original = root.join(format!("Bière.{ext}"));
            fs::write(&original, b"original").unwrap();
            fs::write(&staged, b"new staged bytes").unwrap();
            let (lock, _) = acquire(path.clone()).unwrap().unwrap();
            lock.sync(&staged).unwrap();
            assert!(lock.sync(&original).is_err());
            assert!(lock.sync(&path).is_err());
            let other = root.join(format!("other.saving-{uuid}.{ext}"));
            fs::write(&other, b"unrelated").unwrap();
            assert!(lock.sync(&other).is_err());
            #[cfg(unix)]
            {
                fs::remove_file(&staged).unwrap();
                std::os::unix::fs::symlink(&original, &staged).unwrap();
                assert!(lock.sync(&staged).is_err());
                assert!(staged.is_symlink());
                fs::remove_file(&staged).unwrap();
                fs::write(&staged, b"new staged bytes").unwrap();
            }
            let moved = root.join(format!("detached.{ext}"));
            fs::rename(&path, &moved).unwrap();
            fs::write(&path, MARKER).unwrap();
            assert!(lock.sync(&staged).is_err());
            drop(lock);
            assert_eq!(fs::read(&original).unwrap(), b"original");
            assert_eq!(fs::read(&path).unwrap(), MARKER);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "subprocess fixture for abrupt_writer_exit_preserves_original_and_releases_lock"]
    fn interrupted_writer_child() {
        let root = PathBuf::from(std::env::var_os("CAPTIVA_SAVE_TEST_ROOT").unwrap());
        let extension = std::env::var("CAPTIVA_SAVE_TEST_EXTENSION").unwrap();
        let (lock, _) = acquire(root.join(format!("art.saving-lock.{extension}")))
            .unwrap()
            .unwrap();
        let staged = root.join(format!(
            "art.saving-11111111-1111-4111-8111-111111111111.{extension}"
        ));
        fs::write(&staged, b"partial staged archive").unwrap();
        lock.sync(&staged).unwrap();
        println!("CAPTIVA_SAVE_READY");
        io::stdout().flush().unwrap();
        loop {
            std::thread::park();
        }
    }

    #[test]
    fn abrupt_writer_exit_preserves_original_and_releases_lock() {
        use std::io::BufRead;
        use std::process::{Command, Stdio};

        let root = std::env::temp_dir().join(format!("captiva-abrupt-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        for extension in ["label", "pdf", "psd", "ai", "zip"] {
            let original = root.join(format!("art.{extension}"));
            let lock_path = root.join(format!("art.saving-lock.{extension}"));
            fs::write(&original, b"original archive").unwrap();
            let mut child = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--ignored",
                    "--exact",
                    "save_lock::tests::interrupted_writer_child",
                    "--nocapture",
                ])
                .env("CAPTIVA_SAVE_TEST_ROOT", &root)
                .env("CAPTIVA_SAVE_TEST_EXTENSION", extension)
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let stdout = child.stdout.take().unwrap();
            let ready = io::BufReader::new(stdout)
                .lines()
                .any(|line| line.unwrap().contains("CAPTIVA_SAVE_READY"));
            let held = acquire(lock_path.clone()).unwrap().is_none();
            child.kill().unwrap();
            child.wait().unwrap();
            assert!(ready);
            assert!(held);
            assert_eq!(fs::read(&original).unwrap(), b"original archive");
            let (resumed, interrupted) = acquire(lock_path).unwrap().unwrap();
            assert!(interrupted);
            assert_eq!(fs::read(&original).unwrap(), b"original archive");
            drop(resumed);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn export_scope_never_grants_unselected_files_directories_or_unrelated_siblings() {
        let root = std::env::temp_dir().join("captiva-export-scope");
        let chosen = root.join("Été [print].pdf");
        let allowed = |p: &Path| p == chosen;
        assert!(export_destination_allowed(&chosen, None, allowed));
        assert!(export_destination_allowed(
            &root.join("Été [print]-mask.pdf"),
            Some(&chosen),
            allowed
        ));
        assert!(!export_destination_allowed(
            &root.join("Été [print]-mask.pdf"),
            None,
            allowed
        ));
        assert!(export_destination_allowed(
            &root.join("Été [print]-mask.psd"),
            Some(&chosen),
            allowed
        ));
        for rejected in [
            "other.pdf",
            "Été [print]-mask.zip",
            "Été [print]-mask.ai",
            "Été [print]-mask-mask.pdf",
            "sub/Été [print]-mask.pdf",
        ] {
            assert!(!export_destination_allowed(
                &root.join(rejected),
                Some(&chosen),
                allowed
            ));
        }
        assert!(!export_destination_allowed(&root, Some(&chosen), allowed));
        for art in ["Été [print].PDF", "Été [print].unusual", "Été [print]"] {
            let chosen = root.join(art);
            assert!(export_destination_allowed(
                &root.join("Été [print]-mask.pdf"),
                Some(&chosen),
                |p| p == chosen
            ));
        }
        for name in [
            "Été [print].pdf",
            "proof.zip",
            "art.PSD",
            "outline.ai",
            "no-extension",
            "art.saving-lock",
        ] {
            let target = root.join(name);
            let (stem, suffix) = name
                .rsplit_once('.')
                .map_or((name, String::new()), |(stem, ext)| {
                    (stem, format!(".{ext}"))
                });
            let lock = root.join(format!("{stem}.saving-lock{suffix}"));
            let staged = root.join(format!(
                "{stem}.saving-11111111-1111-4111-8111-111111111111{suffix}"
            ));
            assert_eq!(destination_for_lock(&lock).unwrap(), target);
            assert!(is_staged_sibling(&lock, &staged));
            assert!(!is_staged_sibling(
                &lock,
                &root.join("other.saving-11111111-1111-4111-8111-111111111111.pdf")
            ));
            assert!(!is_staged_sibling(
                &lock,
                &root.join("sub").join(staged.file_name().unwrap())
            ));
            assert!(!is_staged_sibling(&lock, &target));
        }
        assert!(destination_for_lock(&root.join("sub/../art.saving-lock.pdf")).is_err());
    }

    #[test]
    fn staged_permissions_pin_the_real_parent_and_never_follow_existing_files_or_links() {
        let root = std::env::temp_dir().join(format!("captiva-paths-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let lock = root.join("art.saving-lock.pdf");
        let staged = root.join("art.saving-11111111-1111-4111-8111-111111111111.pdf");
        let prepared = prepare_paths(&lock, &staged).unwrap();
        assert_eq!(
            prepared.destination,
            fs::canonicalize(&root).unwrap().join("art.pdf")
        );
        assert!(!prepared.staged.exists());
        fs::write(&staged, b"foreign file").unwrap();
        assert!(prepare_paths(&lock, &staged).is_err());
        assert_eq!(fs::read(&staged).unwrap(), b"foreign file");
        #[cfg(unix)]
        {
            fs::remove_file(&staged).unwrap();
            let foreign = root.join("foreign");
            fs::write(&foreign, b"foreign bytes").unwrap();
            std::os::unix::fs::symlink(&foreign, &staged).unwrap();
            assert!(prepare_paths(&lock, &staged).is_err());
            assert_eq!(fs::read(&foreign).unwrap(), b"foreign bytes");
            fs::remove_file(&staged).unwrap();
            let linked = root.with_extension("link");
            std::os::unix::fs::symlink(&root, &linked).unwrap();
            let pinned = prepare_paths(
                &linked.join(lock.file_name().unwrap()),
                &linked.join(staged.file_name().unwrap()),
            )
            .unwrap();
            assert_eq!(pinned.lock, prepared.lock);
            assert_eq!(pinned.staged, prepared.staged);
            fs::remove_file(linked).unwrap();
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn foreign_empty_and_replaced_markers_are_not_removed() {
        let root = std::env::temp_dir().join(format!("captiva-foreign-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let path = root.join("x.saving-lock.label");
        assert!(acquire(root.join("x.label")).is_err());
        assert!(acquire(PathBuf::from("x.saving-lock.label")).is_err());
        for bytes in [b"".as_slice(), &[42; MARKER.len()]] {
            fs::write(&path, bytes).unwrap();
            assert!(acquire(path.clone()).unwrap().is_none());
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
        fs::remove_file(&path).unwrap();
        let (held, _) = acquire(path.clone()).unwrap().unwrap();
        let moved = root.join("moved");
        fs::rename(&path, &moved).unwrap();
        fs::write(&path, MARKER).unwrap();
        drop(held);
        assert_eq!(fs::read(&path).unwrap(), MARKER);
        #[cfg(unix)]
        {
            fs::remove_file(&path).unwrap();
            std::os::unix::fs::symlink(&moved, &path).unwrap();
            assert!(acquire(path.clone()).unwrap().is_none());
            assert!(path.is_symlink());
        }
        fs::remove_dir_all(root).unwrap();
    }
}
