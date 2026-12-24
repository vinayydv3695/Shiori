pub mod cache;
pub mod source_cache;
pub mod source_downloads;
pub mod shelf_service;
pub mod docx_adapter;
pub mod epub_adapter;
pub mod export_service;
pub mod fb2_reader_adapter;
pub mod format_detector;
pub mod html_reader_adapter;
pub mod library_service;
pub mod library_health_service;
pub mod library_root;
pub mod saf;
pub mod ingest_service;
pub mod markdown_reader_adapter;
pub mod metadata_service;
pub mod mobi_adapter;
pub mod mobi_huff;
pub mod online_cover;
pub mod pdf_adapter;
pub mod reader_service;
pub mod renderer;
pub mod rendering_service;
pub mod search_service;
pub mod tag_service;
pub mod txt_reader_adapter;

// New v2.0 services
pub mod adapters;
pub mod calibre_service;
pub mod conversion_engine;
pub mod cover_service;
pub mod epub_builder;
pub mod format_adapter;
pub mod format_detection;
pub mod manga_service;
pub mod rss_scheduler;
pub mod rss_service;
pub mod share_service;

// Metadata enrichment services (v2.1)
pub mod book_metadata_service;
pub mod manga_metadata_service;
pub mod online;

// Backup/restore service
pub mod backup_service;

// Translation/dictionary service
pub mod translation_service;
pub mod dictionary_service;
pub mod cartography_service;
pub mod vocabulary_service;

// Folder watch service
pub mod folder_watch;

// Torbox service
pub mod torbox;

// OS keyring secret storage (desktop) with legacy-storage fallback
pub mod secret_store;

// Minimal bencode decoder for .torrent dataset shard metadata
pub mod bencode;

// Debrid provider service
pub mod debrid;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod discord_service;
pub mod discovery_service;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod piper_service;
pub mod edge_tts_service;
pub mod sync_service;
pub mod peer_transport;
pub mod sync_history;
pub mod reading_backup;
