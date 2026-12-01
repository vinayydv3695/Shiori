use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SerialChapterAvailability {
    Available,
    LoginRequired,
    Locked,
    Unavailable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SerialChapterRef {
    pub id: String,
    pub ordinal: u32,
    pub title: String,
    pub url: String,
    pub availability: SerialChapterAvailability,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SerialManifest {
    pub source_id: String,
    pub content_id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub language: String,
    pub chapters: Vec<SerialChapterRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialChapterHtml {
    pub chapter_id: String,
    pub source_url: String,
    pub html: String,
}
