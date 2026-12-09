use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{RecursiveMode, Watcher as NotifyWatcher};
use notify_debouncer_full::{new_debouncer, DebounceEventResult, Debouncer, FileIdMap};

use crate::app::error::{AppError, AppResult};
use crate::app::paths::{display_path, is_audio_file, is_audio_file_with_exclusions, path_key};
use crate::app::state::lock;
use crate::library::db::Pool;
use crate::library::import;

// The debouncer itself batches events over 2s, and Windows commonly splits
// one save into multiple events (Modify(Data) + Modify(Metadata)) that can
// land in different debounce batches — so the real budget is
// write_duration + one debounce cycle + slack, not just "how long a write
// takes." A large embedded-art FLAC on a slow disk or network share can
// eat a couple of those seconds on its own. There's no real cost to a
// generous window (worst case: one genuine external edit within 30s of the
// app's own edit to the same file is missed), so this errs long.
const SELF_WRITE_SUPPRESS: Duration = Duration::from_secs(30);

fn is_hidden(path: &Path) -> bool {
    let dotfile = path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.starts_with('.'))
        .unwrap_or(false);
    if dotfile {
        return true;
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        if let Ok(meta) = std::fs::metadata(path) {
            if meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 {
                return true;
            }
        }
    }
    false
}

/// Same "missing row == default true" ui_state read as
/// `import::ignore_hidden_files` — kept as its own copy here since the
/// watcher's `handle_events` only has a `Pool`, not the library module's
/// private helper, and this is a single cheap indexed lookup per debounced
/// event batch, not a hot per-sample path.
fn ignore_hidden_files(pool: &Pool) -> bool {
    pool.get()
        .ok()
        .and_then(|conn| {
            conn.query_row("SELECT value FROM ui_state WHERE key = 'ignore_hidden_files'", [], |r| r.get::<_, String>(0))
                .ok()
        })
        .map(|v| v == "1")
        .unwrap_or(true)
}

fn get_excluded_extensions(pool: &Pool) -> HashSet<String> {
    pool.get()
        .ok()
        .map(|conn| import::get_excluded_extensions(&conn))
        .unwrap_or_default()
}

fn scan_subfolders(pool: &Pool) -> bool {
    pool.get()
        .ok()
        .and_then(|conn| {
            conn.query_row("SELECT value FROM ui_state WHERE key = 'scan_subfolders'", [], |r| r.get::<_, String>(0))
                .ok()
        })
        .map(|v| v != "0")
        .unwrap_or(true)
}

fn get_watched_roots(pool: &Pool) -> Vec<String> {
    pool.get()
        .ok()
        .and_then(|conn| {
            let mut stmt = conn.prepare("SELECT path FROM watched_roots").ok()?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0)).ok()?;
            Some(rows.filter_map(|r| r.ok()).map(|s| path_key(Path::new(&s))).collect())
        })
        .unwrap_or_default()
}

fn is_immediate_child(path: &Path, roots: &[String]) -> bool {
    if let Some(parent) = path.parent() {
        let parent_key = path_key(parent);
        roots.iter().any(|r| &parent_key == r)
    } else {
        false
    }
}


/// One `notify` watcher instance covering every registered root (not one
/// watcher per folder — see tauri-devtools/window notes elsewhere in this
/// codebase for why "one thing owning N resources" beats N independent
/// copies: here it means one event-ordering domain and one debounce
/// timeline instead of a race between several).
/// Lock order convention across this whole struct: `roots` before
/// `debouncer` if you ever need both at once. `add_root` follows it;
/// `remove_root` only looks like it doesn't (debouncer first) because its
/// debouncer guard is a temporary dropped at the end of that statement,
/// before `roots` is locked — safe today, but a refactor that holds both
/// guards at once must respect this order or it deadlocks against
/// `add_root`.
pub struct Watcher {
    debouncer: Mutex<Debouncer<notify::RecommendedWatcher, FileIdMap>>,
    roots: Mutex<HashSet<PathBuf>>,
    // paths the app itself just wrote (tag edits) — the watcher would
    // otherwise immediately re-import its own write as if it were an
    // external change, which is at best redundant and at worst a race
    // against the DB update `tags_write` is about to make right after.
    // Shared (not owned) with the debouncer's callback closure below.
    self_writes: Arc<Mutex<HashMap<String, Instant>>>,
}

impl Watcher {
    pub fn start(pool: Pool, on_change: impl Fn() + Send + Sync + 'static) -> AppResult<Arc<Self>> {
        let self_writes: Arc<Mutex<HashMap<String, Instant>>> = Arc::new(Mutex::new(HashMap::new()));
        let self_writes_cb = self_writes.clone();
        let debouncer = new_debouncer(Duration::from_secs(2), None, move |result: DebounceEventResult| {
            match result {
                Ok(events) => handle_events(&pool, events, &self_writes_cb, &on_change),
                Err(errors) => {
                    for e in errors {
                        log::warn!("watch error: {e:?}");
                    }
                }
            }
        })
        .map_err(|e| AppError::io(e.to_string()))?;

        Ok(Arc::new(Self { debouncer: Mutex::new(debouncer), roots: Mutex::new(HashSet::new()), self_writes }))
    }

    /// Call right after writing tags to `path` so the next watcher event
    /// for it gets ignored instead of triggering a redundant (and
    /// potentially racy) re-import of the write we just made ourselves.
    pub fn suppress_self_write(&self, path: &Path) {
        lock(&self.self_writes).insert(path_key(path), Instant::now());
    }

    /// Rejects a root that is a subpath of (or a parent of) one already
    /// watched — nested roots would otherwise double-fire every event
    /// under the overlap.
    pub fn add_root(&self, path: &Path) -> AppResult<()> {
        let canon = display_path(path);
        guard_root(&canon)?;
        let mut roots = lock(&self.roots);
        if roots.iter().any(|r| canon.starts_with(r) || r.starts_with(&canon)) {
            return Err(AppError::invalid("this folder overlaps an already-watched one"));
        }
        lock(&self.debouncer)
            .watcher()
            .watch(&canon, RecursiveMode::Recursive)
            .map_err(|e| AppError::io(e.to_string()))?;
        roots.insert(canon);
        Ok(())
    }

    pub fn remove_root(&self, path: &Path) -> AppResult<()> {
        let canon = display_path(path);
        let _ = lock(&self.debouncer).watcher().unwatch(&canon);
        lock(&self.roots).remove(&canon);
        Ok(())
    }

    pub fn roots(&self) -> Vec<PathBuf> {
        lock(&self.roots).iter().cloned().collect()
    }
}

/// Direct backend enforcement of "selective folders, never the whole PC" —
/// belongs here, not only as a UI suggestion, since the UI layer can always
/// be bypassed.
fn guard_root(path: &Path) -> AppResult<()> {
    let s = path.to_string_lossy().to_lowercase();
    let is_drive_root = path.parent().is_none();
    let is_system_dir = s.starts_with(r"c:\windows") || s.starts_with(r"c:\program files");
    if is_drive_root || is_system_dir {
        return Err(AppError::invalid(
            "refusing to watch a drive root or system directory — pick a specific music folder",
        ));
    }
    Ok(())
}

fn handle_events(
    pool: &Pool,
    events: Vec<notify_debouncer_full::DebouncedEvent>,
    self_writes: &Mutex<HashMap<String, Instant>>,
    on_change: &(impl Fn() + Send + Sync),
) {
    let skip_hidden = ignore_hidden_files(pool);
    let excluded = get_excluded_extensions(pool);
    let recursive = scan_subfolders(pool);
    let watched_roots = if !recursive { get_watched_roots(pool) } else { Vec::new() };
    let mut changed = false;
    for ev in events {
        match ev.kind {
            notify::EventKind::Modify(notify::event::ModifyKind::Name(notify::event::RenameMode::Both)) => {
                if ev.paths.len() >= 2 {
                    let old_path = &ev.paths[0];
                    let new_path = &ev.paths[1];
                    if skip_hidden && is_hidden(new_path) {
                        continue;
                    }
                    {
                        let mut sw = lock(self_writes);
                        sw.retain(|_, t| t.elapsed() < SELF_WRITE_SUPPRESS);
                        if sw.contains_key(&path_key(old_path)) || sw.contains_key(&path_key(new_path)) {
                            continue;
                        }
                    }
                    if !recursive {
                        let old_in_root = is_immediate_child(old_path, &watched_roots);
                        let new_in_root = is_immediate_child(new_path, &watched_roots);
                        if !old_in_root && !new_in_root {
                            continue;
                        }
                        if old_in_root && new_in_root {
                            if is_audio_file(old_path) || is_audio_file_with_exclusions(new_path, &excluded) {
                                if is_audio_file_with_exclusions(new_path, &excluded) && new_path.exists() && wait_stable(new_path) {
                                    if let Ok(conn) = pool.get() {
                                        let _ = import::move_track(&conn, old_path, new_path);
                                        changed = true;
                                    }
                                } else if is_audio_file(old_path) {
                                    if let Ok(conn) = pool.get() {
                                        let _ = import::mark_missing(&conn, old_path);
                                        changed = true;
                                    }
                                }
                            }
                        } else if old_in_root && !new_in_root {
                            if is_audio_file(old_path) {
                                if let Ok(conn) = pool.get() {
                                    let _ = import::mark_missing(&conn, old_path);
                                    changed = true;
                                }
                            }
                        } else if !old_in_root && new_in_root {
                            if is_audio_file_with_exclusions(new_path, &excluded) && new_path.exists() && wait_stable(new_path) {
                                if let Ok(conn) = pool.get() {
                                    let _ = import::import_one(&conn, new_path);
                                    changed = true;
                                }
                            }
                        }
                        continue;
                    }
                    if is_audio_file(old_path) || is_audio_file_with_exclusions(new_path, &excluded) {
                        if is_audio_file_with_exclusions(new_path, &excluded) && new_path.exists() && wait_stable(new_path) {
                            if let Ok(conn) = pool.get() {
                                let _ = import::move_track(&conn, old_path, new_path);
                                changed = true;
                            }
                        } else if is_audio_file(old_path) {
                            if let Ok(conn) = pool.get() {
                                let _ = import::mark_missing(&conn, old_path);
                                changed = true;
                            }
                        }
                    } else if new_path.exists() && wait_stable(new_path) {
                        if let Ok(conn) = pool.get() {
                            if let Ok(count) = import::move_directory(&conn, old_path, new_path) {
                                if count > 0 {
                                    changed = true;
                                }
                            }
                        }
                    } else if let Ok(conn) = pool.get() {
                        if let Ok(count) = import::mark_directory_missing(&conn, old_path) {
                            if count > 0 {
                                changed = true;
                            }
                        }
                    }
                }
            }
            notify::EventKind::Modify(notify::event::ModifyKind::Name(notify::event::RenameMode::From)) => {
                for path in &ev.paths {
                    if !recursive && !is_immediate_child(path, &watched_roots) {
                        continue;
                    }
                    if skip_hidden && is_hidden(path) {
                        continue;
                    }
                    if let Ok(conn) = pool.get() {
                        if is_audio_file(path) {
                            let _ = import::mark_missing(&conn, path);
                            changed = true;
                        } else if recursive {
                            if let Ok(count) = import::mark_directory_missing(&conn, path) {
                                if count > 0 {
                                    changed = true;
                                }
                            }
                        }
                    }
                }
            }
            notify::EventKind::Modify(notify::event::ModifyKind::Name(notify::event::RenameMode::To)) => {
                for path in &ev.paths {
                    if !recursive && !is_immediate_child(path, &watched_roots) {
                        continue;
                    }
                    if skip_hidden && is_hidden(path) {
                        continue;
                    }
                    if is_audio_file_with_exclusions(path, &excluded) && path.exists() && wait_stable(path) {
                        if let Ok(conn) = pool.get() {
                            let _ = import::import_one(&conn, path);
                            changed = true;
                        }
                    } else if recursive && path.is_dir() && path.exists() {
                        if !import::is_scanning_in_progress() {
                            if let Ok(mut conn) = pool.get() {
                                if let Ok(stats) = import::scan_root(&mut conn, path, |_, _| {}) {
                                    if stats.added > 0 || stats.updated > 0 || stats.removed > 0 {
                                        changed = true;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            notify::EventKind::Remove(_) => {
                for path in &ev.paths {
                    if !recursive && !is_immediate_child(path, &watched_roots) {
                        continue;
                    }
                    if skip_hidden && is_hidden(path) {
                        continue;
                    }
                    if let Ok(conn) = pool.get() {
                        if is_audio_file(path) {
                            let _ = import::mark_missing(&conn, path);
                            changed = true;
                        } else if recursive {
                            if let Ok(count) = import::mark_directory_missing(&conn, path) {
                                if count > 0 {
                                    changed = true;
                                }
                            }
                        }
                    }
                }
            }
            notify::EventKind::Create(_) => {
                for path in &ev.paths {
                    if !recursive && !is_immediate_child(path, &watched_roots) {
                        continue;
                    }
                    if skip_hidden && is_hidden(path) {
                        continue;
                    }
                    if path.is_dir() {
                        if recursive && path.exists() && !import::is_scanning_in_progress() {
                            if let Ok(mut conn) = pool.get() {
                                if let Ok(stats) = import::scan_root(&mut conn, path, |_, _| {}) {
                                    if stats.added > 0 || stats.updated > 0 || stats.removed > 0 {
                                        changed = true;
                                    }
                                }
                            }
                        }
                        continue;
                    }
                    if !is_audio_file_with_exclusions(path, &excluded) {
                        continue;
                    }
                    {
                        let mut sw = lock(self_writes);
                        sw.retain(|_, t| t.elapsed() < SELF_WRITE_SUPPRESS);
                        if sw.contains_key(&path_key(path)) {
                            continue;
                        }
                    }
                    if path.exists() && wait_stable(path) {
                        if let Ok(conn) = pool.get() {
                            let _ = import::import_one(&conn, path);
                            changed = true;
                        }
                    }
                }
            }
            notify::EventKind::Modify(_) => {
                for path in &ev.paths {
                    if !recursive && !is_immediate_child(path, &watched_roots) {
                        continue;
                    }
                    // Windows NTFS emits Modify events for parent directories whenever any child file
                    // is created, written, or updated. Never run scan_root on directory Modify events,
                    // as doing so causes a full WalkDir tree traversal and disk thrashing on every touched folder.
                    // Added/modified/removed child files will fire their own separate events.
                    if (skip_hidden && is_hidden(path)) || path.is_dir() {
                        continue;
                    }
                    if !is_audio_file_with_exclusions(path, &excluded) {
                        continue;
                    }
                    {
                        let mut sw = lock(self_writes);
                        sw.retain(|_, t| t.elapsed() < SELF_WRITE_SUPPRESS);
                        if sw.contains_key(&path_key(path)) {
                            continue;
                        }
                    }
                    if !path.exists() {
                        if let Ok(conn) = pool.get() {
                            let _ = import::mark_missing(&conn, path);
                            changed = true;
                        }
                    } else if wait_stable(path) {
                        if let Ok(conn) = pool.get() {
                            let _ = import::import_one(&conn, path);
                            changed = true;
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if changed {
        on_change();
    }
}

/// A file mid-copy fires Create then a long tail of Modify events, and
/// reading tags mid-copy gives garbage or a sharing violation. Require the
/// size to be stable across two stats ~300ms apart (a failed open is the
/// retry signal for "still exclusively held by the copier") before treating
/// a file as ready to import.
fn wait_stable(path: &Path) -> bool {
    let mut last_size = None;
    for _ in 0..8 {
        let Ok(meta) = std::fs::metadata(path) else {
            std::thread::sleep(Duration::from_millis(300));
            continue;
        };
        let size = meta.len();
        if Some(size) == last_size {
            return std::fs::File::open(path).is_ok();
        }
        last_size = Some(size);
        std::thread::sleep(Duration::from_millis(300));
    }
    false
}
