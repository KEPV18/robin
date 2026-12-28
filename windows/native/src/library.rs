//! A bounded, read-only walk. Skip junctions, hidden files and cloud placeholders.
//! A second check in the reader pins the opened file to the approved directory.
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Read},
    path::PathBuf,
};

#[derive(Deserialize)]
struct Scan {
    root: PathBuf,
    #[serde(default)]
    exclude: Vec<PathBuf>,
}

const MAX_FILES: usize = 1500;
const MAX_VISITS: usize = 30000;
const MAX_SIZE: u64 = 12 * 1024 * 1024;
const MAX_TOTAL: u64 = 256 * 1024 * 1024;

fn allowed(name: &str, is_file: bool) -> bool {
    let lower = name.to_lowercase();
    if lower.starts_with(['.', '~', '$']) || lower.len() > 230 {
        return false;
    }
    if [
        "password",
        "credential",
        "private_key",
        "secret",
        "oauth",
        "api-key",
        "apikey",
        "api_key",
        "token.",
        "wallet",
        "id_rsa",
        "cookies.",
        "login data",
        "recovery code",
    ]
    .iter()
    .any(|w| lower.contains(w))
    {
        return false;
    }
    if !is_file {
        return !matches!(
            lower.as_str(),
            "node_modules"
                | "target"
                | "dist"
                | "build"
                | "windows"
                | "appdata"
                | "programdata"
                | "runtime"
                | "system volume information"
                | "venv"
                | "__pycache__"
        );
    }
    matches!(
        lower.rsplit_once('.').map(|(_, ext)| ext),
        Some("md" | "txt" | "csv" | "tsv" | "docx" | "xlsx" | "pptx" | "pdf" | "rst")
    )
}

fn private(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // HIDDEN, SYSTEM, REPARSE_POINT, OFFLINE, RECALL_ON_OPEN and RECALL_ON_DATA_ACCESS.
        let mask = 0x2 | 0x4 | 0x400 | 0x1000 | 0x40000 | 0x400000;
        if meta.file_attributes() & mask != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

fn walk(scan: Scan) -> io::Result<Value> {
    if !scan.root.is_absolute() || scan.root.parent().is_none() || scan.exclude.len() > 32 {
        return Err(io::Error::other("Choose a local folder"));
    }
    let meta = scan.root.symlink_metadata()?;
    if !meta.is_dir() || private(&meta) {
        return Err(io::Error::other("Choose a regular folder"));
    }
    let root = scan.root.canonicalize()?;
    let excluded: Vec<_> = scan
        .exclude
        .iter()
        .filter_map(|d| d.canonicalize().ok())
        .collect();
    if excluded.iter().any(|d| root.starts_with(d)) {
        return Err(io::Error::other("Application data is excluded"));
    }
    let mut folders = vec![(root.clone(), 0)];
    let mut files = vec![];
    let (mut visited, mut skipped, mut size) = (0usize, 0usize, 0u64);
    let mut limited = false;
    'scan: while let Some((folder, depth)) = folders.pop() {
        if depth > 16 || excluded.iter().any(|d| folder.starts_with(d)) {
            skipped += 1;
            continue;
        }
        if !folder
            .symlink_metadata()
            .is_ok_and(|m| !private(&m) && m.is_dir())
            || !folder.canonicalize().is_ok_and(|p| p == folder)
        {
            skipped += 1;
            continue;
        }
        let Ok(entries) = folder.read_dir() else {
            skipped += 1;
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > MAX_VISITS || files.len() >= MAX_FILES {
                limited = true;
                break 'scan;
            }
            let Ok(meta) = entry.metadata() else {
                skipped += 1;
                continue;
            };
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if private(&meta) || !allowed(&name, !meta.is_dir()) {
                skipped += 1;
                continue;
            }
            let path = entry.path();
            if meta.is_dir() {
                folders.push((path, depth + 1));
            } else if meta.is_file() && (1..=MAX_SIZE).contains(&meta.len()) {
                let relative = path.strip_prefix(&root).map_err(io::Error::other)?;
                let relative = relative.to_string_lossy();
                if relative.len() > 600 || size + meta.len() > MAX_TOTAL {
                    limited = true;
                    skipped += 1;
                    continue;
                }
                size += meta.len();
                files.push(relative.to_string());
            } else {
                skipped += 1;
            }
        }
    }
    files.sort_unstable();
    Ok(json!({"files":files,"skipped":skipped,"limited":limited,"bytes":size}))
}

pub fn run() -> io::Result<()> {
    let scan: Scan = serde_json::from_reader(io::stdin().lock().take(65_536))?;
    println!("{}", walk(scan)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sensitive_names_and_active_documents_are_excluded() {
        for name in [
            "~$a.docx",
            "api_key.txt",
            "Account Passwords.CSV",
            "go.xlsm",
            ".env",
            "a.zip",
        ] {
            assert!(!allowed(name, true));
        }
        for name in ["annual report.XLSX", "عرض.PPTX", "notes.md"] {
            assert!(allowed(name, true));
        }
        assert!(!allowed("AppData", false));
    }
    #[test]
    fn walks_relative_paths_without_private_directories() {
        let root = std::env::temp_dir().join(format!("robin-rust-walk-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("private")).unwrap();
        fs::write(root.join("private/note.txt"), b"one").unwrap();
        fs::write(root.join("plan.txt"), b"two").unwrap();
        let out = walk(Scan {
            root: root.clone(),
            exclude: vec![root.join("private")],
        })
        .unwrap();
        fs::remove_dir_all(root).unwrap();
        assert_eq!(out["files"], json!(["plan.txt"]));
        assert_eq!(out["bytes"], 3);
    }
}
