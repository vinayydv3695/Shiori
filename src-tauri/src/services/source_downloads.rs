use crate::{
    error::{Result, ShioriError},
    sources::{serial::*, Source},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{Emitter, Manager};
use tokio::sync::{watch, Mutex, Semaphore};

const CHAPTER_LIMIT: usize = 8 * 1024 * 1024;
const DISK_LIMIT: u64 = 512 * 1024 * 1024;
const IMAGE_LIMIT: usize = 25 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChapterAsset {
    url: String,
    source_url: String,
    hash: String,
    filename: String,
    mime: String,
    size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DownloadStatus {
    Queued,
    Downloading,
    Paused,
    Assembling,
    Importing,
    Completed,
    Error,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DownloadJob {
    pub job_id: String,
    pub source_id: String,
    pub content_id: String,
    pub title: String,
    pub status: DownloadStatus,
    pub completed_units: u32,
    pub total_units: Option<u32>,
    pub unit: String,
    pub reason: Option<String>,
    pub blocked_chapter_id: Option<String>,
    pub verification_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub library_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StartSourceDownloadRequest {
    #[serde(rename_all = "camelCase")]
    SerialEpub {
        source_id: String,
        content_id: String,
    },
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Checkpoint {
    version: u32,
    job: DownloadJob,
    manifest: Option<SerialManifest>,
    hashes: BTreeMap<u32, String>,
    #[serde(default)]
    assets: BTreeMap<String, ChapterAsset>,
}

struct Jobs {
    checkpoints: HashMap<String, Checkpoint>,
    running: HashMap<String, RunningJob>,
}
struct RunningJob {
    cancel: watch::Sender<bool>,
    finished: watch::Receiver<bool>,
}

async fn cancellable<T>(
    cancel: &mut watch::Receiver<bool>,
    future: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    tokio::select! {
        biased;
        _ = cancel.wait_for(|stopped| *stopped) => Err(invalid("Download stopped")),
        result = future => result,
    }
}
pub struct SourceDownloads {
    root: PathBuf,
    jobs: Mutex<Jobs>,
    permits: Arc<Semaphore>,
}

fn is_recoverable_download_error(err: &ShioriError) -> bool {
    match err {
        ShioriError::Source(
            crate::sources::SourceError::CloudflareChallenge
            | crate::sources::SourceError::RateLimited
            | crate::sources::SourceError::Network
            | crate::sources::SourceError::Timeout,
        )
        | ShioriError::Io(_) => true,
        ShioriError::Validation(_)
        | ShioriError::BookNotFound(_)
        | ShioriError::FileNotFound { .. }
        | ShioriError::TombstonedBook(_)
        | ShioriError::UnsupportedFeature(_)
        | ShioriError::InvalidOperation(_)
        | ShioriError::Source(_) => false,
        _ => {
            let msg = err.to_string().to_ascii_lowercase();
            msg.contains("cloudflare")
                || msg.contains("blocking")
                || msg.contains("rate limit")
                || msg.contains("429")
                || msg.contains("timed out")
                || msg.contains("timeout")
                || msg.contains("network")
                || msg.contains("connection")
        }
    }
}

fn cached_chapter_assets(
    html: &str,
    assets: &BTreeMap<String, ChapterAsset>,
    dir: &Path,
) -> Option<Vec<String>> {
    let fragment = scraper::Html::parse_fragment(html);
    let sel = scraper::Selector::parse("img").ok()?;
    let mut used = Vec::new();
    for img in fragment.select(&sel) {
        let src = img.value().attr("src")?.trim();
        let filename = src.strip_prefix("../Images/")?;
        let (hash, _) = filename.split_once('.')?;
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let asset = assets.values().find(|a| a.filename == filename)?;
        let path = asset_path(dir, asset).ok()?;
        let meta = std::fs::symlink_metadata(&path).ok()?;
        if !meta.is_file() || meta.file_type().is_symlink() || meta.len() != asset.size {
            return None;
        }
        used.push(asset.filename.clone());
    }
    Some(used)
}

fn invalid(message: impl Into<String>) -> ShioriError {
    ShioriError::Validation(message.into())
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn valid_id(id: &str) -> Result<()> {
    let uuid = uuid::Uuid::parse_str(id).map_err(|_| invalid("Invalid download job UUID"))?;
    if uuid.to_string() != id {
        return Err(invalid("Non-canonical download job UUID"));
    }
    Ok(())
}
fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        std::fs::rename(&tmp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(tmp);
    }
    result
}

impl SourceDownloads {
    pub fn new(app_data: &Path, permits: Arc<Semaphore>) -> Result<Self> {
        let root = app_data.join("online_downloads");
        std::fs::create_dir_all(&root)?;
        let root = root.canonicalize()?;
        let mut checkpoints = HashMap::new();
        for entry in std::fs::read_dir(&root)? {
            let entry = entry?;
            let id = entry.file_name().to_string_lossy().into_owned();
            if valid_id(&id).is_err()
                || entry.file_type()?.is_symlink()
                || !entry.file_type()?.is_dir()
            {
                continue;
            }
            let loaded = (|| -> Result<Checkpoint> {
                let p = entry.path().join("checkpoint.json");
                if std::fs::symlink_metadata(&p)?.file_type().is_symlink()
                    || std::fs::metadata(&p)?.len() > 16 * 1024 * 1024
                {
                    return Err(invalid("Unsafe checkpoint"));
                }
                let mut cp: Checkpoint = serde_json::from_slice(&std::fs::read(p)?)
                    .map_err(|e| invalid(e.to_string()))?;
                if cp.version != 1 || cp.job.job_id != id || cp.job.unit != "chapters" {
                    return Err(invalid("Invalid checkpoint schema or identity"));
                }
                if let Some(m) = &cp.manifest {
                    validate_manifest(m, &cp.job)?;
                }
                if matches!(
                    cp.job.status,
                    DownloadStatus::Queued
                        | DownloadStatus::Downloading
                        | DownloadStatus::Assembling
                        | DownloadStatus::Importing
                ) {
                    cp.job.status = DownloadStatus::Paused;
                    cp.job.reason = Some("Interrupted; resume to continue".into());
                    atomic_write(
                        &entry.path().join("checkpoint.json"),
                        &serde_json::to_vec(&cp).map_err(|e| invalid(e.to_string()))?,
                    )?;
                }
                Ok(cp)
            })();
            match loaded {
                Ok(cp) => {
                    checkpoints.insert(id, cp);
                }
                Err(e) => log::error!("Rejected download checkpoint {id}: {e}"),
            }
        }
        Ok(Self {
            root,
            jobs: Mutex::new(Jobs {
                checkpoints,
                running: HashMap::new(),
            }),
            permits,
        })
    }
    fn dir(&self, id: &str) -> Result<PathBuf> {
        valid_id(id)?;
        let dir = self.root.join(id);
        if std::fs::symlink_metadata(&dir)?.file_type().is_symlink()
            || dir.canonicalize()?.parent() != Some(self.root.as_path())
        {
            return Err(invalid("Unsafe download path"));
        }
        Ok(dir)
    }
    fn persist(&self, cp: &Checkpoint) -> Result<()> {
        atomic_write(
            &self.dir(&cp.job.job_id)?.join("checkpoint.json"),
            &serde_json::to_vec(cp).map_err(|e| invalid(e.to_string()))?,
        )
    }
    pub async fn list(&self) -> Vec<DownloadJob> {
        self.jobs
            .lock()
            .await
            .checkpoints
            .values()
            .map(|c| c.job.clone())
            .collect()
    }
    pub async fn start(&self, source_id: String, content_id: String) -> Result<DownloadJob> {
        if source_id.trim().is_empty() || content_id.trim().is_empty() {
            return Err(invalid("Missing source/content identity"));
        }
        let mut jobs = self.jobs.lock().await;
        let existing_id = jobs
            .checkpoints
            .iter()
            .find(|(_, c)| {
                c.job.source_id == source_id
                    && c.job.content_id == content_id
                    && c.job.status != DownloadStatus::Cancelled
            })
            .map(|(k, _)| k.clone());
        if let Some(existing_id) = existing_id {
            let is_running = jobs.running.contains_key(&existing_id);
            let existing_cp = jobs.checkpoints.get_mut(&existing_id).unwrap();
            if !is_running
                && matches!(
                    existing_cp.job.status,
                    DownloadStatus::Paused | DownloadStatus::Error
                )
            {
                existing_cp.job.status = DownloadStatus::Queued;
                existing_cp.job.reason = None;
                existing_cp.job.blocked_chapter_id = None;
                existing_cp.job.verification_url = None;
                let updated = existing_cp.clone();
                self.persist(&updated)?;
                return Ok(updated.job);
            }
            return Ok(existing_cp.job.clone());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let dir = self.root.join(&id);
        std::fs::create_dir(&dir)?;
        std::fs::create_dir(dir.join("chapters"))?;
        std::fs::create_dir(dir.join("assets"))?;
        let cp = Checkpoint {
            version: 1,
            manifest: None,
            hashes: BTreeMap::new(),
            assets: BTreeMap::new(),
            job: DownloadJob {
                job_id: id.clone(),
                source_id,
                title: content_id.clone(),
                content_id,
                status: DownloadStatus::Queued,
                completed_units: 0,
                total_units: None,
                unit: "chapters".into(),
                reason: None,
                blocked_chapter_id: None,
                verification_url: None,
                library_path: None,
            },
        };
        self.persist(&cp)?;
        let job = cp.job.clone();
        jobs.checkpoints.insert(id, cp);
        Ok(job)
    }
    pub async fn stop(
        &self,
        id: &str,
        cancel: bool,
        app: &tauri::AppHandle,
    ) -> Result<DownloadJob> {
        let job = self.stop_job(id, cancel).await?;
        let _ = app.emit("online-download-job-progress", &job);
        Ok(job)
    }
    async fn stop_job(&self, id: &str, cancel: bool) -> Result<DownloadJob> {
        valid_id(id)?;
        let mut jobs = self.jobs.lock().await;
        let cp = jobs
            .checkpoints
            .get_mut(id)
            .ok_or_else(|| invalid("Unknown download job"))?;
        if matches!(
            cp.job.status,
            DownloadStatus::Completed | DownloadStatus::Cancelled | DownloadStatus::Importing
        ) {
            return Err(invalid("Job cannot be stopped at this stage"));
        }
        cp.job.status = if cancel {
            DownloadStatus::Cancelled
        } else {
            DownloadStatus::Paused
        };
        cp.job.reason = Some(
            if cancel {
                "Cancelled"
            } else {
                "Paused by user"
            }
            .into(),
        );
        self.persist(cp)?;
        let job = cp.job.clone();
        let finished = jobs.running.get(id).map(|run| {
            run.cancel.send_replace(true);
            run.finished.clone()
        });
        drop(jobs);
        if let Some(mut finished) = finished {
            let _ = finished.wait_for(|done| *done).await;
        }
        Ok(job)
    }
    pub async fn launch(
        self: &Arc<Self>,
        id: String,
        source: Arc<dyn Source>,
        app: tauri::AppHandle,
    ) -> Result<DownloadJob> {
        valid_id(&id)?;
        let mut jobs = self.jobs.lock().await;
        if jobs.running.contains_key(&id) {
            return Err(invalid("Download is already running"));
        }
        let cp = jobs
            .checkpoints
            .get_mut(&id)
            .ok_or_else(|| invalid("Unknown download job"))?;
        if matches!(
            cp.job.status,
            DownloadStatus::Completed | DownloadStatus::Cancelled
        ) {
            return Err(invalid("Download is terminal"));
        }
        cp.job.status = DownloadStatus::Queued;
        cp.job.reason = None;
        self.persist(cp)?;
        let job = cp.job.clone();
        let (cancel, mut cancelled) = watch::channel(false);
        let (finished, completion) = watch::channel(false);
        jobs.running.insert(
            id.clone(),
            RunningJob {
                cancel,
                finished: completion,
            },
        );
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            let result = service.execute(&id, source, &app, &mut cancelled).await;
            let mut jobs = service.jobs.lock().await;
            if let Some(cp) = jobs.checkpoints.get_mut(&id) {
                if let Err(e) = result {
                    if !matches!(
                        cp.job.status,
                        DownloadStatus::Paused | DownloadStatus::Cancelled
                    ) {
                        cp.job.status = if is_recoverable_download_error(&e) {
                            DownloadStatus::Paused
                        } else {
                            DownloadStatus::Error
                        };
                        cp.job.reason = Some(e.to_string());
                    }
                }
                if let Err(e) = service.persist(cp) {
                    cp.job.status = DownloadStatus::Error;
                    cp.job.reason = Some(format!("Checkpoint persistence failed: {e}"));
                }
                let _ = app.emit("online-download-job-progress", &cp.job);
            }
            jobs.running.remove(&id);
            finished.send_replace(true);
        });
        drop(jobs);
        Ok(job)
    }
    async fn update(
        &self,
        id: &str,
        app: &tauri::AppHandle,
        f: impl FnOnce(&mut Checkpoint),
    ) -> Result<Checkpoint> {
        let mut jobs = self.jobs.lock().await;
        let cp = jobs
            .checkpoints
            .get_mut(id)
            .ok_or_else(|| invalid("Unknown job"))?;
        ensure_running(&cp.job.status)?;
        f(cp);
        self.persist(cp)?;
        let _ = app.emit("online-download-job-progress", &cp.job);
        Ok(cp.clone())
    }
    async fn execute(
        &self,
        id: &str,
        source: Arc<dyn Source>,
        app: &tauri::AppHandle,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<()> {
        let _permit = cancellable(cancel, async {
            self.permits
                .acquire()
                .await
                .map_err(|_| invalid("Download executor closed"))
        })
        .await?;
        let mut cp = self
            .update(id, app, |c| {
                c.job.status = DownloadStatus::Downloading;
                c.job.verification_url = Some(source.meta().base_url);
            })
            .await?;
        if cp.manifest.is_none() {
            let manifest =
                cancellable(cancel, source.get_serial_manifest(&cp.job.content_id)).await?;
            validate_manifest(&manifest, &cp.job)?;
            cp = self
                .update(id, app, |c| {
                    c.job.title = manifest.title.clone();
                    c.job.total_units = Some(manifest.chapters.len() as u32);
                    c.manifest = Some(manifest);
                })
                .await?;
        }
        let manifest = cp
            .manifest
            .clone()
            .ok_or_else(|| invalid("Missing manifest"))?;
        let dir = self.dir(id)?;
        let chapters_dir = dir.join("chapters");
        if chapters_dir.canonicalize()?.parent() != Some(dir.as_path()) {
            return Err(invalid("Unsafe chapters path"));
        }
        let mut book = crate::conversion::oeb::OebBook::new(&manifest.title);
        book.authors = manifest.authors.clone();
        book.language = manifest.language.clone();
        let mut files = HashMap::new();
        let mut used_assets = HashSet::new();
        for chapter in &manifest.chapters {
            let path = chapters_dir.join(format!("{}.xhtml", chapter.ordinal));
            let cached = cached_chapter(&path, cp.hashes.get(&chapter.ordinal));
            let cached_assets = if let Some(bytes) = cached {
                let html = String::from_utf8(bytes).map_err(|e| invalid(e.to_string()))?;
                cached_chapter_assets(&html, &cp.assets, &dir)
            } else {
                None
            };
            if let Some(assets) = cached_assets {
                used_assets.extend(assets);
            } else {
                self.update(id, app, |c| {
                    c.job.blocked_chapter_id = Some(chapter.id.clone());
                    c.job.verification_url = Some(chapter.url.clone());
                })
                .await?;
                let body = cancellable(cancel, required_chapter(source.as_ref(), chapter)).await?;
                if body.chapter_id != chapter.id
                    || body.html.trim().is_empty()
                    || body.html.len() > CHAPTER_LIMIT
                {
                    return Err(invalid("Missing, mismatched or oversized required chapter"));
                }
                let staged = cancellable(
                    cancel,
                    stage_chapter_images(
                        &body.html,
                        &body.source_url,
                        &dir,
                        &mut cp.assets,
                        fetch_image,
                    ),
                )
                .await;
                let saved_assets = cp.assets.clone();
                self.update(id, app, |c| c.assets = saved_assets).await?;
                let (html, assets) = staged?;
                used_assets.extend(assets);
                let bytes = html.into_bytes();
                if bytes.len() > CHAPTER_LIMIT {
                    return Err(invalid("Chapter exceeds size limit"));
                }
                budgeted_write(&dir, &path, &bytes)?;
                let hash = digest(&bytes);
                let assets = cp.assets.clone();
                cp = self
                    .update(id, app, |c| {
                        c.hashes.insert(chapter.ordinal, hash);
                        c.assets = assets;
                        c.job.completed_units = c.hashes.len() as u32;
                    })
                    .await?;
            }
            let key = format!("chapter_{}", chapter.ordinal);
            book.chapters.push(crate::conversion::oeb::OebChapter {
                id: key.clone(),
                title: Some(chapter.title.clone()),
                html: String::new(),
            });
            files.insert(key, path);
        }
        for filename in used_assets {
            let asset = cp
                .assets
                .values()
                .find(|a| a.filename == filename)
                .ok_or_else(|| invalid("Missing chapter asset"))?;
            book.images.push(crate::conversion::oeb::OebImage {
                id: format!("img_{}", asset.hash),
                filename: asset.filename.clone(),
                mime_type: asset.mime.clone(),
                source: crate::conversion::oeb::ImageSource::Path(
                    dir.join("assets").join(&asset.filename),
                ),
            });
        }
        self.update(id, app, |c| {
            c.job.status = DownloadStatus::Assembling;
            c.job.blocked_chapter_id = None;
            c.job.verification_url = None;
        })
        .await?;
        let output = dir.join("book.epub");
        let options = serial_build_options(&manifest.source_id, &manifest.content_id);
        // Do not cancel this join: the blocking writer must finish before stop returns.
        let tmp =
            tokio::task::spawn_blocking(move || assemble_staging(&dir, &book, &files, &options))
                .await
                .map_err(|e| invalid(e.to_string()))??;
        // The import transition is serialized with pause/cancel; importing is non-cancellable.
        self.update(id, app, |c| c.job.status = DownloadStatus::Importing)
            .await?;
        if output.exists() {
            let meta = std::fs::symlink_metadata(&output)?;
            if !meta.is_file() || meta.file_type().is_symlink() {
                return Err(invalid("Unsafe existing EPUB output"));
            }
            validate_epub(&output, manifest.chapters.len())?;
            if crate::utils::file::file_identity(&output.to_string_lossy())?
                != crate::utils::file::file_identity(&tmp.path().to_string_lossy())?
            {
                return Err(invalid("Existing EPUB differs; refusing overwrite"));
            }
        } else {
            tmp.persist_noclobber(&output)
                .map_err(|e| invalid(format!("Cannot publish EPUB without overwriting: {e}")))?;
        }
        let state = app.state::<crate::AppState>();
        let db = state.db.clone();
        let covers = state.covers_dir.clone();
        let result = tokio::task::spawn_blocking(move || {
            crate::services::library_service::import_books(
                &db,
                vec![output.to_string_lossy().into_owned()],
                &covers,
            )
        })
        .await
        .map_err(|e| invalid(e.to_string()))??;
        if !result.previously_deleted.is_empty() {
            return Err(invalid(
                "Previously deleted book: deletion tombstone retained",
            ));
        }
        if !result.failed.is_empty() || result.success.len() + result.duplicates.len() != 1 {
            return Err(invalid(format!(
                "Library import failed: {:?}",
                result.failed
            )));
        }
        self.update(id, app, |c| {
            c.job.library_path = result.success.first().or(result.duplicates.first()).cloned();
            c.job.status = DownloadStatus::Completed;
            c.job.reason = None;
        })
        .await?;
        Ok(())
    }
}

fn ensure_running(status: &DownloadStatus) -> Result<()> {
    if matches!(status, DownloadStatus::Paused | DownloadStatus::Cancelled) {
        return Err(invalid("Download stopped"));
    }
    Ok(())
}

async fn required_chapter(
    source: &dyn Source,
    chapter: &SerialChapterRef,
) -> Result<SerialChapterHtml> {
    // Availability is a snapshot; login/verification may have changed since freezing.
    source.get_chapter_html(chapter).await
}

fn cached_chapter(path: &Path, expected: Option<&String>) -> Option<Vec<u8>> {
    std::fs::symlink_metadata(path)
        .ok()
        .filter(|m| m.is_file() && !m.file_type().is_symlink() && m.len() <= CHAPTER_LIMIT as u64)
        .and_then(|_| std::fs::read(path).ok())
        .filter(|bytes| expected == Some(&digest(bytes)))
}

fn serial_build_options(
    source_id: &str,
    content_id: &str,
) -> crate::conversion::epub_builder::BuildOptions {
    let mut hash = Sha256::new();
    for part in [source_id, content_id] {
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    }
    crate::conversion::epub_builder::BuildOptions {
        source_sha256: Some(hash.finalize().into()),
        modified: None,
    }
}

fn assemble_staging(
    dir: &Path,
    book: &crate::conversion::oeb::OebBook,
    files: &HashMap<String, PathBuf>,
    options: &crate::conversion::epub_builder::BuildOptions,
) -> Result<tempfile::NamedTempFile> {
    let used = staging_disk_usage(dir, None)?;
    // Reserve checkpoint space while pause/cancel can still persist during assembly.
    let limit = DISK_LIMIT
        .checked_sub(used.saturating_add(16 * 1024 * 1024))
        .ok_or_else(|| invalid("No disk budget remaining for EPUB assembly"))?;
    let mut staged = tempfile::Builder::new()
        .prefix("serial-")
        .suffix(".epub")
        .tempfile_in(dir)?;
    crate::conversion::epub_builder::build_epub_to_file(
        book,
        &mut BoundedEpubFile {
            file: staged.as_file_mut(),
            limit,
        },
        options,
        &mut crate::conversion::report::ConversionReport::new("serial", 0),
        files,
    )
    .map_err(|e| invalid(e.to_string()))?;
    staged.as_file().sync_all()?;
    validate_epub_file(staged.as_file().try_clone()?, book.chapters.len())?;
    Ok(staged)
}

struct BoundedEpubFile<'a> {
    file: &'a mut std::fs::File,
    limit: u64,
}

impl std::io::Write for BoundedEpubFile<'_> {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        use std::io::Seek;
        if self
            .file
            .stream_position()?
            .saturating_add(bytes.len() as u64)
            > self.limit
        {
            return Err(std::io::Error::other(
                "Download exceeds 512 MiB disk limit during assembly",
            ));
        }
        std::io::Write::write(self.file, bytes)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        std::io::Write::flush(self.file)
    }
}

impl std::io::Seek for BoundedEpubFile<'_> {
    fn seek(&mut self, position: std::io::SeekFrom) -> std::io::Result<u64> {
        std::io::Seek::seek(self.file, position)
    }
}

fn validate_manifest(m: &SerialManifest, job: &DownloadJob) -> Result<()> {
    if m.source_id != job.source_id
        || m.content_id != job.content_id
        || m.chapters.is_empty()
        || m.chapters.len() > 100_000
    {
        return Err(invalid("Invalid frozen manifest identity or chapter count"));
    }
    let mut ids = HashSet::new();
    let mut previous = None;
    for c in &m.chapters {
        if c.id.is_empty() || !ids.insert(&c.id) || previous.is_some_and(|n| c.ordinal <= n) {
            return Err(invalid(
                "Chapter IDs and ordinals must be unique and ordered",
            ));
        }
        previous = Some(c.ordinal);
    }
    Ok(())
}

fn image_source(image: scraper::ElementRef<'_>) -> Result<String> {
    let value = image.value();
    if let Some(src) = value.attr("data-src").filter(|s| !s.trim().is_empty()) {
        return Ok(src.trim().into());
    }
    if let Some(srcset) = value.attr("srcset") {
        let mut candidates = Vec::new();
        for candidate in srcset.split(',').filter(|s| !s.trim().is_empty()) {
            let mut parts = candidate.split_whitespace();
            let url = parts.next().ok_or_else(|| invalid("Empty image srcset"))?;
            let descriptor = parts.next().unwrap_or("1x");
            let weight: f64 = descriptor
                .strip_suffix('w')
                .or_else(|| descriptor.strip_suffix('x'))
                .ok_or_else(|| invalid("Invalid image srcset descriptor"))?
                .parse()
                .map_err(|_| invalid("Invalid image srcset size"))?;
            if !weight.is_finite() || weight <= 0.0 || parts.next().is_some() {
                return Err(invalid("Invalid image srcset"));
            }
            candidates.push((weight, url));
        }
        if let Some((_, url)) = candidates.into_iter().max_by(|a, b| a.0.total_cmp(&b.0)) {
            return Ok(url.into());
        }
    }
    value
        .attr("src")
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().into())
        .ok_or_else(|| invalid("Required illustration has no image URL"))
}

fn asset_url(base: &str, src: &str) -> Result<String> {
    let url = url::Url::parse(base)
        .and_then(|u| u.join(src))
        .map_err(|e| invalid(e.to_string()))?;
    if !crate::is_safe_url(url.as_str()) || !url.username().is_empty() || url.password().is_some() {
        return Err(invalid("Unsafe illustration URL"));
    }
    Ok(url.into())
}

async fn fetch_image(url: String, referer: String) -> Result<Vec<u8>> {
    // No cookie store and follow_redirects=false: credentials from one source
    // must never follow image redirects.
    let mut response = crate::guarded_request_with(reqwest::Method::GET, &url, false, |req| req
        .header(reqwest::header::REFERER, &referer)
        .header(reqwest::header::USER_AGENT, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .header(reqwest::header::ACCEPT, "image/webp,image/png,image/jpeg,image/gif;q=0.9"))
        .await.map_err(|e| invalid(format!("Required illustration fetch failed: {e}")))?;
    if !response.status().is_success() {
        return Err(invalid(format!(
            "Required illustration HTTP {}",
            response.status()
        )));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| invalid(e.to_string()))? {
        if bytes.len() + chunk.len() > IMAGE_LIMIT {
            return Err(invalid("Illustration exceeds 25 MiB limit"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn image_format(bytes: &[u8]) -> Result<(&'static str, &'static str)> {
    if bytes.len() > IMAGE_LIMIT {
        return Err(invalid("Illustration exceeds 25 MiB limit"));
    }
    let (mime, ext) = crate::conversion::utils::detect_image_format(bytes)
        .ok_or_else(|| invalid("Illustration is not a supported raster image"))?;
    if !matches!(ext, "png" | "jpg" | "gif" | "webp") {
        return Err(invalid("Unsupported EPUB illustration format"));
    }
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| invalid(e.to_string()))?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    reader
        .decode()
        .map_err(|e| invalid(format!("Invalid illustration bytes: {e}")))?;
    Ok((mime, ext))
}

fn asset_path(dir: &Path, asset: &ChapterAsset) -> Result<PathBuf> {
    if asset.hash.len() != 64
        || !asset
            .hash
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        || !["png", "jpg", "gif", "webp"]
            .iter()
            .any(|ext| asset.filename == format!("{}.{ext}", asset.hash))
    {
        return Err(invalid("Invalid checkpoint asset filename"));
    }
    let folder = dir.join("assets");
    if std::fs::symlink_metadata(&folder)?.file_type().is_symlink()
        || folder.canonicalize()? != dir.join("assets")
    {
        return Err(invalid("Unsafe assets path"));
    }
    Ok(folder.join(&asset.filename))
}

fn staging_disk_usage(dir: &Path, replacing: Option<&Path>) -> Result<u64> {
    let mut total = 0u64;
    for folder in ["assets", "chapters"] {
        let folder = dir.join(folder);
        if std::fs::symlink_metadata(&folder)?.file_type().is_symlink()
            || folder.canonicalize()? != folder
        {
            return Err(invalid("Unsafe staging directory"));
        }
        for entry in std::fs::read_dir(folder)? {
            let entry = entry?;
            let meta = std::fs::symlink_metadata(entry.path())?;
            if !meta.is_file() || meta.file_type().is_symlink() {
                return Err(invalid("Unsafe staged resource"));
            }
            if replacing != Some(entry.path().as_path()) {
                total = total
                    .checked_add(meta.len())
                    .ok_or_else(|| invalid("Download disk size overflow"))?;
            }
        }
    }
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let meta = std::fs::symlink_metadata(entry.path())?;
        if meta.is_file() && !meta.file_type().is_symlink() {
            total = total
                .checked_add(meta.len())
                .ok_or_else(|| invalid("Download disk size overflow"))?;
        }
    }
    Ok(total)
}

fn budgeted_write(dir: &Path, path: &Path, bytes: &[u8]) -> Result<()> {
    let total = staging_disk_usage(dir, Some(path))?.saturating_add(bytes.len() as u64);
    if total > DISK_LIMIT {
        return Err(invalid("Download exceeds 512 MiB disk limit"));
    }
    atomic_write(path, bytes)
}

async fn stage_chapter_images<F, Fut>(
    html: &str,
    source_url: &str,
    dir: &Path,
    assets: &mut BTreeMap<String, ChapterAsset>,
    fetch: F,
) -> Result<(String, HashSet<String>)>
where
    F: Fn(String, String) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<u8>>>,
{
    let sources = {
        let fragment = scraper::Html::parse_fragment(html);
        fragment
            .select(&scraper::Selector::parse("img").map_err(|e| invalid(e.to_string()))?)
            .map(image_source)
            .collect::<Result<Vec<_>>>()?
    };
    let mut rewrites = HashMap::new();
    let mut used = HashSet::new();
    for src in sources {
        let (url, referer) = if let Some(filename) = src.strip_prefix("../Images/").filter(|name| {
            name.split_once('.').is_some_and(|(hash, _)| {
                hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())
            })
        }) {
            let asset = assets
                .values()
                .find(|a| a.filename == filename)
                .ok_or_else(|| invalid("Missing illustration checkpoint"))?;
            (
                asset_url(&asset.source_url, &asset.url)?,
                asset.source_url.clone(),
            )
        } else {
            (asset_url(source_url, &src)?, source_url.to_owned())
        };
        let existing = assets.get(&url).cloned();
        let cached = if let Some(asset) = &existing {
            if asset.url != url {
                return Err(invalid("Checkpoint asset URL mismatch"));
            }
            let path = asset_path(dir, asset)?;
            std::fs::symlink_metadata(&path)
                .ok()
                .filter(|m| {
                    m.is_file() && !m.file_type().is_symlink() && m.len() <= IMAGE_LIMIT as u64
                })
                .and_then(|_| std::fs::read(path).ok())
                .filter(|b| digest(b) == asset.hash && b.len() as u64 == asset.size)
                .and_then(|b| {
                    image_format(&b)
                        .ok()
                        .filter(|(mime, ext)| {
                            *mime == asset.mime
                                && asset.filename == format!("{}.{}", asset.hash, ext)
                        })
                        .map(|_| asset.clone())
                })
        } else {
            None
        };
        let asset = if let Some(asset) = cached {
            asset
        } else {
            let bytes = fetch(url.clone(), referer.clone()).await?;
            let (mime, ext) = image_format(&bytes)?;
            let hash = digest(&bytes);
            if existing.as_ref().is_some_and(|asset| asset.hash != hash) {
                return Err(invalid("Required illustration changed since checkpoint; frozen resource could not be restored"));
            }
            let asset = ChapterAsset {
                url: url.clone(),
                source_url: referer,
                filename: format!("{hash}.{ext}"),
                hash,
                mime: mime.into(),
                size: bytes.len() as u64,
            };
            let path = asset_path(dir, &asset)?;
            budgeted_write(dir, &path, &bytes)?;
            assets.insert(url, asset.clone());
            asset
        };
        used.insert(asset.filename.clone());
        rewrites.insert(src, format!("../Images/{}", asset.filename));
    }
    Ok((sanitize_chapter_images(html, &rewrites)?, used))
}

#[cfg(test)]
fn sanitize_chapter(html: &str) -> Result<String> {
    sanitize_chapter_images(html, &HashMap::new())
}

fn sanitize_chapter_images(html: &str, rewrites: &HashMap<String, String>) -> Result<String> {
    if matches!(
        crate::sources::challenge::detect_challenge(reqwest::StatusCode::OK, html),
        Some(crate::sources::SourceError::CloudflareChallenge)
    ) {
        return Err(invalid("Chapter requires verification"));
    }
    let clean = ammonia::Builder::default()
        .add_tag_attributes("img", &["data-src", "srcset"])
        .clean(html)
        .to_string();
    let fragment = scraper::Html::parse_fragment(&clean);
    if fragment
        .root_element()
        .text()
        .collect::<String>()
        .trim()
        .is_empty()
        && !fragment
            .select(&scraper::Selector::parse("img").map_err(|e| invalid(e.to_string()))?)
            .any(|_| true)
    {
        return Err(invalid("Required chapter has no readable text"));
    }
    for image in
        fragment.select(&scraper::Selector::parse("img").map_err(|e| invalid(e.to_string()))?)
    {
        if !rewrites.contains_key(&image_source(image)?) {
            return Err(invalid("Required illustration has not been staged"));
        }
    }
    let mut book = crate::conversion::oeb::OebBook::new("");
    book.add_chapter(None, clean);
    book.sanitize_html();
    let normalized = scraper::Html::parse_fragment(&book.chapters.remove(0).html);
    fn children(
        element: scraper::ElementRef<'_>,
        out: &mut String,
        rewrites: &HashMap<String, String>,
    ) {
        use crate::conversion::oeb::escape_xml;
        for child in element.children() {
            match child.value() {
                scraper::node::Node::Text(text) => out.push_str(&escape_xml(text)),
                scraper::node::Node::Element(value) => {
                    let name = value.name();
                    out.push('<');
                    out.push_str(name);
                    if name == "img" {
                        if let Some(element) = scraper::ElementRef::wrap(child) {
                            if let Ok(src) = image_source(element) {
                                if let Some(path) = rewrites.get(&src) {
                                    out.push_str(" src=\"");
                                    out.push_str(&escape_xml(path));
                                    out.push('"');
                                }
                            }
                        }
                    }
                    for (key, value) in value.attrs() {
                        if name == "img" && matches!(key, "src" | "data-src" | "srcset") {
                            continue;
                        }
                        out.push(' ');
                        out.push_str(key);
                        out.push_str("=\"");
                        out.push_str(&escape_xml(value));
                        out.push('"');
                    }
                    if matches!(name, "br" | "hr" | "img" | "wbr" | "col" | "area" | "input") {
                        out.push_str("/>");
                    } else {
                        out.push('>');
                        if let Some(element) = scraper::ElementRef::wrap(child) {
                            children(element, out, rewrites);
                        }
                        out.push_str("</");
                        out.push_str(name);
                        out.push('>');
                    }
                }
                _ => {}
            }
        }
    }
    let mut xhtml = String::new();
    children(normalized.root_element(), &mut xhtml, rewrites);
    Ok(xhtml)
}

fn validate_epub(path: &Path, count: usize) -> Result<()> {
    validate_epub_file(std::fs::File::open(path)?, count)
}

fn validate_epub_file(file: std::fs::File, count: usize) -> Result<()> {
    use std::io::Read;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| invalid(e.to_string()))?;
    {
        let mut first = zip.by_index(0).map_err(|e| invalid(e.to_string()))?;
        let mut mime = String::new();
        first.read_to_string(&mut mime)?;
        if first.name() != "mimetype"
            || first.compression() != zip::CompressionMethod::Stored
            || mime != "application/epub+zip"
        {
            return Err(invalid("Invalid EPUB mimetype"));
        }
    }
    let mut opf = String::new();
    zip.by_name("OEBPS/content.opf")
        .map_err(|e| invalid(e.to_string()))?
        .read_to_string(&mut opf)?;
    if opf.matches("<itemref ").count() != count
        || zip
            .file_names()
            .filter(|n| n.starts_with("OEBPS/Text/chapter_") && n.ends_with(".xhtml"))
            .count()
            != count
    {
        return Err(invalid("Incomplete EPUB spine"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn queued_stop_finishes_before_resume_without_a_permit() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::time::Duration;
        let temp = tempfile::tempdir().unwrap();
        let permits = Arc::new(Semaphore::new(1));
        let held = permits.acquire().await.unwrap();
        let controller = Arc::new(SourceDownloads::new(temp.path(), permits.clone()).unwrap());
        let job = controller
            .start("test".into(), "queued".into())
            .await
            .unwrap();
        let active = Arc::new(AtomicUsize::new(0));
        // Exercise the same cancellation and completion handshake without a native app.
        for cancel in [false, true] {
            let (signal, mut cancelled) = watch::channel(false);
            let (finished, completion) = watch::channel(false);
            {
                let mut jobs = controller.jobs.lock().await;
                assert!(!jobs.running.contains_key(&job.job_id));
                jobs.checkpoints.get_mut(&job.job_id).unwrap().job.status = DownloadStatus::Queued;
                jobs.running.insert(
                    job.job_id.clone(),
                    RunningJob {
                        cancel: signal,
                        finished: completion,
                    },
                );
            }
            let service = controller.clone();
            let id = job.job_id.clone();
            let worker_active = active.clone();
            let (started, ready) = tokio::sync::oneshot::channel();
            let worker = tokio::spawn(async move {
                assert_eq!(worker_active.fetch_add(1, Ordering::SeqCst), 0);
                started.send(()).unwrap();
                let result = cancellable(&mut cancelled, async {
                    service
                        .permits
                        .acquire()
                        .await
                        .map_err(|_| invalid("closed"))
                })
                .await;
                assert!(result.is_err());
                drop(result);
                worker_active.fetch_sub(1, Ordering::SeqCst);
                let mut jobs = service.jobs.lock().await;
                jobs.running.remove(&id);
                finished.send_replace(true);
            });
            ready.await.unwrap();
            let stopped = tokio::time::timeout(
                Duration::from_secs(1),
                controller.stop_job(&job.job_id, cancel),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(
                stopped.status,
                if cancel {
                    DownloadStatus::Cancelled
                } else {
                    DownloadStatus::Paused
                }
            );
            assert_eq!(active.load(Ordering::SeqCst), 0);
            assert!(!controller
                .jobs
                .lock()
                .await
                .running
                .contains_key(&job.job_id));
            worker.await.unwrap();
        }
        drop(held);
    }

    fn image_test_dir() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("assets")).unwrap();
        std::fs::create_dir(dir.path().join("chapters")).unwrap();
        dir
    }

    fn tiny_png() -> Vec<u8> {
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(1, 1)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        bytes.into_inner()
    }

    #[tokio::test]
    async fn illustrations_rewrite_embed_and_refetch_corruption() {
        use std::io::Read;
        use std::sync::atomic::{AtomicUsize, Ordering};
        let dir = image_test_dir();
        let png = tiny_png();
        let requests = AtomicUsize::new(0);
        let fetch = |url: String, referer: String| {
            assert_eq!(url, "https://example.com/illustrations/one.png");
            assert_eq!(referer, "https://example.com/novel/chapter");
            requests.fetch_add(1, Ordering::SeqCst);
            std::future::ready(Ok(png.clone()))
        };
        let html = "<p>Illustrated text</p><img src='../illustrations/one.png' alt='One'><img src='placeholder.gif' data-src='/illustrations/one.png'><img srcset='small.png 1x, /illustrations/one.png 2x'>";
        let mut assets = BTreeMap::new();
        let (rewritten, used) = stage_chapter_images(
            html,
            "https://example.com/novel/chapter",
            dir.path(),
            &mut assets,
            &fetch,
        )
        .await
        .unwrap();
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        assert_eq!(assets.len(), 1);
        assert_eq!(used.len(), 1);
        let filename = used.iter().next().unwrap();
        assert_eq!(
            rewritten
                .matches(&format!("src=\"../Images/{filename}\""))
                .count(),
            3
        );
        assert!(rewritten.contains("Illustrated text"));
        assert!(!rewritten.contains("srcset"));
        assert!(!rewritten.contains("data-src"));
        let mut book = crate::conversion::oeb::OebBook::new("Illustrated novel");
        book.chapters.push(crate::conversion::oeb::OebChapter {
            id: "chapter_1".into(),
            title: None,
            html: String::new(),
        });
        let chapter_path = dir.path().join("chapters/1.xhtml");
        budgeted_write(dir.path(), &chapter_path, rewritten.as_bytes()).unwrap();
        let asset = assets.values().next().unwrap();
        let image_path = asset_path(dir.path(), asset).unwrap();
        book.images.push(crate::conversion::oeb::OebImage {
            id: format!("img_{}", asset.hash),
            filename: filename.clone(),
            mime_type: asset.mime.clone(),
            source: crate::conversion::oeb::ImageSource::Path(image_path.clone()),
        });
        let staged = assemble_staging(
            dir.path(),
            &book,
            &HashMap::from([("chapter_1".into(), chapter_path)]),
            &serial_build_options("fixture", "illustrated"),
        )
        .unwrap();
        let mut zip = zip::ZipArchive::new(staged.as_file().try_clone().unwrap()).unwrap();
        let mut embedded = Vec::new();
        zip.by_name(&format!("OEBPS/Images/{filename}"))
            .unwrap()
            .read_to_end(&mut embedded)
            .unwrap();
        assert_eq!(embedded, png);
        let restored: BTreeMap<String, ChapterAsset> =
            serde_json::from_slice(&serde_json::to_vec(&assets).unwrap()).unwrap();
        assets = restored;
        stage_chapter_images(
            &rewritten,
            "https://example.com/novel/chapter",
            dir.path(),
            &mut assets,
            &fetch,
        )
        .await
        .unwrap();
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        std::fs::write(&image_path, b"corrupt").unwrap();
        stage_chapter_images(
            &rewritten,
            "https://example.com/novel/chapter",
            dir.path(),
            &mut assets,
            &fetch,
        )
        .await
        .unwrap();
        assert_eq!(requests.load(Ordering::SeqCst), 2);
        assert_eq!(std::fs::read(image_path).unwrap(), png);
    }

    #[tokio::test]
    async fn images_reject_private_urls_html_and_unsafe_checkpoint_paths() {
        let dir = image_test_dir();
        let mut assets = BTreeMap::new();
        for src in [
            "http://127.0.0.1/one.png",
            "http://192.168.1.1/a",
            "file:///etc/passwd",
            "data:image/svg+xml;base64,abcd",
        ] {
            let fetch = |_: String, _: String| -> std::future::Ready<Result<Vec<u8>>> {
                panic!("unsafe URL reached fetch")
            };
            assert!(stage_chapter_images(
                &format!("<p>Text</p><img src='{src}'>"),
                "https://example.com/chapter",
                dir.path(),
                &mut assets,
                fetch
            )
            .await
            .is_err());
        }
        let html_fetch =
            |_: String, _: String| std::future::ready(Ok(b"<html>Not an image</html>".to_vec()));
        assert!(stage_chapter_images(
            "<p>Text</p><img src='one.png'>",
            "https://example.com/chapter",
            dir.path(),
            &mut assets,
            html_fetch
        )
        .await
        .is_err());
        assert!(assets.is_empty());
        assert!(image_format(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>").is_err());
        assert!(image_format(b"\x89PNG<html>Fake png</html>").is_err());
        let bad = ChapterAsset {
            url: "https://example.com/a.png".into(),
            source_url: "https://example.com/chapter".into(),
            hash: "a".repeat(64),
            filename: "../outside.png".into(),
            mime: "image/png".into(),
            size: 1,
        };
        assert!(asset_path(dir.path(), &bad).is_err());
        #[cfg(unix)]
        {
            let victim = dir.path().join("victim");
            std::fs::write(&victim, b"safe").unwrap();
            std::os::unix::fs::symlink(&victim, dir.path().join("assets/evil.png")).unwrap();
            assert!(
                budgeted_write(dir.path(), &dir.path().join("assets/new.png"), &tiny_png())
                    .is_err()
            );
            assert_eq!(std::fs::read(victim).unwrap(), b"safe");
        }
    }

    struct VerifiedSource(std::sync::Mutex<Vec<String>>);

    #[async_trait::async_trait]
    impl Source for VerifiedSource {
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
        fn meta(&self) -> crate::sources::SourceMeta {
            unreachable!("not needed by chapter fetch")
        }
        async fn search(&self, _: &str, _: u32) -> Result<Vec<crate::sources::SearchResult>> {
            Ok(vec![])
        }
        async fn get_chapters(&self, _: &str) -> Result<Vec<crate::sources::Chapter>> {
            Ok(vec![])
        }
        async fn get_pages(&self, _: &str) -> Result<Vec<crate::sources::Page>> {
            Ok(vec![])
        }
        async fn get_chapter_html(&self, chapter: &SerialChapterRef) -> Result<SerialChapterHtml> {
            let id = chapter.id.as_str();
            self.0.lock().unwrap().push(id.to_owned());
            if id == "missing" {
                return Err(invalid("Required chapter still unavailable"));
            }
            Ok(SerialChapterHtml {
                chapter_id: id.into(),
                source_url: chapter.url.clone(),
                html: "<p>Verified chapter</p>".into(),
            })
        }
    }

    #[tokio::test]
    async fn frozen_availability_does_not_prevent_verified_retry() {
        let source = VerifiedSource(std::sync::Mutex::new(vec![]));
        for availability in [
            SerialChapterAvailability::LoginRequired,
            SerialChapterAvailability::Locked,
            SerialChapterAvailability::Unavailable,
        ] {
            let chapter = SerialChapterRef {
                id: "frozen-id".into(),
                ordinal: 7,
                title: "Frozen".into(),
                url: "https://example.com/chapter".into(),
                availability,
            };
            assert_eq!(
                required_chapter(&source, &chapter)
                    .await
                    .unwrap()
                    .chapter_id,
                "frozen-id"
            );
            assert_eq!(chapter.ordinal, 7);
        }
        let missing = SerialChapterRef {
            id: "missing".into(),
            ordinal: 8,
            title: "Missing".into(),
            url: "https://example.com/missing".into(),
            availability: SerialChapterAvailability::Unavailable,
        };
        assert!(required_chapter(&source, &missing).await.is_err());
        assert_eq!(
            *source.0.lock().unwrap(),
            ["frozen-id", "frozen-id", "frozen-id", "missing"]
        );
    }

    #[test]
    fn staging_uses_owned_handle_and_publishes_without_overwrite() {
        use std::io::Read;
        let temp = image_test_dir();
        let victim = temp.path().join("victim");
        std::fs::write(&victim, b"user data").unwrap();
        let legacy = temp.path().join("temporary.epub");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&victim, &legacy).unwrap();
        #[cfg(not(unix))]
        std::fs::write(&legacy, b"preexisting staging path").unwrap();
        let chapter = temp.path().join("chapter.xhtml");
        std::fs::write(&chapter, "<p>Chapter from disk</p>").unwrap();
        let mut book = crate::conversion::oeb::OebBook::new("Novel");
        book.chapters.push(crate::conversion::oeb::OebChapter {
            id: "chapter_7".into(),
            title: Some("Seven".into()),
            html: String::new(),
        });
        let staged = assemble_staging(
            temp.path(),
            &book,
            &HashMap::from([("chapter_7".into(), chapter)]),
            &serial_build_options("fixture", "staging"),
        )
        .unwrap();
        assert_ne!(staged.path(), legacy);
        assert_eq!(std::fs::read(&victim).unwrap(), b"user data");
        let mut zip = zip::ZipArchive::new(staged.as_file().try_clone().unwrap()).unwrap();
        let mut html = String::new();
        zip.by_name("OEBPS/Text/chapter_7.xhtml")
            .unwrap()
            .read_to_string(&mut html)
            .unwrap();
        assert!(html.contains("Chapter from disk"));
        drop(zip);
        assert!(staged.persist_noclobber(&victim).is_err());
        assert_eq!(std::fs::read(&victim).unwrap(), b"user data");
    }

    #[test]
    fn assembly_writer_cannot_exceed_remaining_job_budget() {
        use std::io::{Seek, SeekFrom, Write};
        let mut file = tempfile::tempfile().unwrap();
        let mut writer = BoundedEpubFile {
            file: &mut file,
            limit: 4,
        };
        writer.write_all(b"1234").unwrap();
        assert!(writer.write_all(b"5").is_err());
        writer.seek(SeekFrom::Start(0)).unwrap();
        writer.write_all(b"AB").unwrap();
        assert_eq!(file.metadata().unwrap().len(), 4);
    }

    #[tokio::test]
    async fn cancelled_checkpoint_stays_cancelled_and_corrupt_hash_is_not_reused() {
        let temp = tempfile::tempdir().unwrap();
        let controller = SourceDownloads::new(temp.path(), Arc::new(Semaphore::new(1))).unwrap();
        let job = controller
            .start("test".into(), "cancelled".into())
            .await
            .unwrap();
        let chapter = controller
            .dir(&job.job_id)
            .unwrap()
            .join("chapters/1.xhtml");
        let original = b"<p>Original</p>";
        atomic_write(&chapter, original).unwrap();
        let hash = digest(original);
        assert_eq!(cached_chapter(&chapter, Some(&hash)).unwrap(), original);
        atomic_write(&chapter, b"<p>Tampered</p>").unwrap();
        assert!(cached_chapter(&chapter, Some(&hash)).is_none());
        {
            let mut jobs = controller.jobs.lock().await;
            let cp = jobs.checkpoints.get_mut(&job.job_id).unwrap();
            cp.hashes.insert(1, hash.clone());
            cp.job.status = DownloadStatus::Cancelled;
            controller.persist(cp).unwrap();
        }
        let restored = SourceDownloads::new(temp.path(), Arc::new(Semaphore::new(1))).unwrap();
        let jobs = restored.jobs.lock().await;
        let cp = &jobs.checkpoints[&job.job_id];
        assert_eq!(cp.hashes.get(&1), Some(&hash));
        assert_eq!(cp.job.status, DownloadStatus::Cancelled);
        assert!(ensure_running(&cp.job.status).is_err());
        assert!(ensure_running(&DownloadStatus::Paused).is_err());
        assert!(ensure_running(&DownloadStatus::Downloading).is_ok());
    }
    #[test]
    fn serial_epub_identity_is_stable_and_source_scoped() {
        use std::io::Read;
        let dir = image_test_dir();
        let mut book = crate::conversion::oeb::OebBook::new("Same title");
        book.add_chapter(Some("One".into()), "<p>Same chapter</p>".into());
        let package = |source: &str, id: &str| {
            let staged = assemble_staging(
                dir.path(),
                &book,
                &HashMap::new(),
                &serial_build_options(source, id),
            )
            .unwrap();
            let mut zip = zip::ZipArchive::new(staged.as_file().try_clone().unwrap()).unwrap();
            let mut opf = String::new();
            zip.by_name("OEBPS/content.opf")
                .unwrap()
                .read_to_string(&mut opf)
                .unwrap();
            opf
        };
        let first = package("royalroad", "42");
        assert_eq!(first, package("royalroad", "42"));
        assert_ne!(first, package("scribblehub", "42"));
        assert_ne!(first, package("royalroad", "43"));
        assert_ne!(
            serial_build_options("ab", "c").source_sha256,
            serial_build_options("a", "bc").source_sha256
        );
    }

    #[test]
    fn rejects_paths_and_active_content() {
        assert!(valid_id("../book").is_err());
        assert!(sanitize_chapter(
            "<title>Just a moment...</title><form id='challenge-form'>Verify you are human</form>"
        )
        .is_err());
        assert!(sanitize_chapter(
            "<p>Just a moment, she said. Verify you are human, not a captcha.</p>"
        )
        .unwrap()
        .contains("Just a moment"));
        assert!(sanitize_chapter("<p>Text</p><img src='http://127.0.0.1/x'>").is_err());
        let html = sanitize_chapter("<p onclick='evil()'>Text<script>evil()</script></p>").unwrap();
        assert!(!html.contains("onclick"));
        assert!(!html.contains("script"));
        assert!(html.contains("Text"));
    }
    #[tokio::test]
    async fn singleflight_and_restart_pause() {
        let tmp = tempfile::tempdir().unwrap();
        let controller = SourceDownloads::new(tmp.path(), Arc::new(Semaphore::new(2))).unwrap();
        let a = controller
            .start("test".into(), "book".into())
            .await
            .unwrap();
        let b = controller
            .start("test".into(), "book".into())
            .await
            .unwrap();
        assert_eq!(a.job_id, b.job_id);
        let restored = SourceDownloads::new(tmp.path(), Arc::new(Semaphore::new(2))).unwrap();
        assert_eq!(restored.list().await[0].status, DownloadStatus::Paused);
        let restarted = restored
            .start("test".into(), "book".into())
            .await
            .unwrap();
        assert_eq!(restarted.job_id, a.job_id);
        assert_eq!(restarted.status, DownloadStatus::Queued);
    }

    #[test]
    fn recoverable_vs_permanent_download_error_classification() {
        assert!(is_recoverable_download_error(&ShioriError::Source(
            crate::sources::SourceError::CloudflareChallenge
        )));
        assert!(is_recoverable_download_error(&ShioriError::Source(
            crate::sources::SourceError::RateLimited
        )));
        assert!(!is_recoverable_download_error(&ShioriError::Source(
            crate::sources::SourceError::NotFound
        )));
        assert!(!is_recoverable_download_error(&invalid(
            "Previously deleted book: deletion tombstone retained"
        )));
    }
}
