use super::{Release, MAX_BINARY, VERSION};
use crate::Result;
use std::{
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt},
    path::Path,
    process::Command,
    ptr::null,
    time::Duration,
};
use windows_sys::Win32::Storage::FileSystem::{ReplaceFileW, FILE_SHARE_READ};

fn replace(current: &Path, new: &Path, backup: &Path) -> io::Result<()> {
    let wide = |p: &Path| {
        p.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let current = wide(current);
    let new = wide(new);
    let backup = wide(backup);
    // SAFETY: all three buffers are NUL-terminated and live until ReplaceFileW returns.
    let ok = unsafe {
        ReplaceFileW(
            current.as_ptr(),
            new.as_ptr(),
            backup.as_ptr(),
            0,
            null(),
            null(),
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn generated_backup(name: &str) -> Option<&str> {
    let (version, nonce) = name
        .strip_prefix("Soundweave-")?
        .strip_suffix(".bak")?
        .rsplit_once('-')?;
    let v = semver::Version::parse(version).ok()?;
    if !v.pre.is_empty()
        || !v.build.is_empty()
        || !(24..=32).contains(&nonce.len())
        || !nonce
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    {
        return None;
    }
    Some(version)
}

// Ask Windows for the version resource only. Never execute a backup, and do
// not remove a file solely because its extension or filename looks familiar.
pub(super) fn matches_product(path: &Path, version: &str) -> bool {
    use windows_sys::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW};
    let wide = path
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    // SAFETY: the filename is terminated, the aligned buffer holds at least n bytes.
    let data = unsafe {
        let n = GetFileVersionInfoSizeW(wide.as_ptr(), std::ptr::null_mut());
        if n == 0 || n > 1024 * 1024 {
            return false;
        }
        let mut data = vec![0u16; (n as usize).div_ceil(2)];
        if GetFileVersionInfoW(wide.as_ptr(), 0, n, data.as_mut_ptr().cast()) == 0 {
            return false;
        }
        data
    };
    ["音桥 Soundweave", version].iter().all(|s| {
        let marker = s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
        data.windows(marker.len()).any(|part| part == marker)
    })
}
pub(super) fn prune_older(keep: &Path) {
    let Some(dir) = keep.parent() else { return };
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path == keep || !entry.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let Some(ver) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(generated_backup)
        else {
            continue;
        };
        if matches_product(&path, ver) {
            let _ = fs::remove_file(&path);
        }
    }
}

#[test]
fn backup_filter_ignores_foreign_and_manual_files() {
    assert_eq!(
        generated_backup("Soundweave-0.4.0-123456789abcdef0123456789abcdef0.bak"),
        Some("0.4.0")
    );
    for name in [
        "example.bak",
        "Soundweave-0.4.1-user.bak",
        "Soundweave-0.4.0-001.bak",
        "Soundweave-0.4.0-123456789abcdef0123456789abcdef0.exe",
    ] {
        assert_eq!(generated_backup(name), None)
    }
}
pub(super) fn install(binary: &[u8], release: &Release) -> Result<()> {
    let exe = std::env::current_exe().map_err(|_| "无法定位音桥程序")?;
    swap(&exe, binary, release, |path| {
        let mut child = Command::new(path).arg("--finish-update").spawn()?;
        // The new process waits for the old single-instance guard. An immediate
        // exit here means the loader failed before reaching that guard.
        std::thread::sleep(Duration::from_millis(300));
        if child.try_wait()?.is_some() {
            return Err(io::Error::other("startup failed"));
        }
        Ok(())
    })
}

pub(super) fn swap(
    exe: &Path,
    binary: &[u8],
    release: &Release,
    launch: impl FnOnce(&Path) -> io::Result<()>,
) -> Result<()> {
    let nonce = rand::random::<u128>();
    let stage = exe.with_file_name(format!(".soundweave-{nonce:x}.tmp"));
    let backup = exe.with_file_name(format!("Soundweave-{VERSION}-{nonce:032x}.bak"));
    let recovery = || {
        format!(
            "未能自动恢复，请退出音桥后将同目录的 {} 改回原程序名",
            backup.file_name().unwrap().to_string_lossy()
        )
    };
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&stage)
        .map_err(|_| "程序目录不可写，请将音桥放在有写入权限的文件夹中")?;
    let written = file.write_all(binary).and_then(|_| file.sync_all());
    drop(file);
    if written.is_err() {
        let _ = fs::remove_file(&stage);
        return Err("保存更新失败，请检查磁盘剩余空间".into());
    }
    if replace(exe, &stage, &backup).is_err() {
        // Windows may have moved the old file to the backup before the second rename failed.
        let _ = fs::remove_file(&stage);
        if !exe.exists() && backup.exists() && fs::rename(&backup, exe).is_err() {
            return Err(recovery());
        }
        return Err("无法替换程序。请检查目录权限和文件占用，或手动解压新版".into());
    }
    // Verify the exact file being started, denying other writers and renames until launch.
    let start = || -> Result<()> {
        let locked = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(exe)
            .map_err(|_| "无法打开新版程序")?;
        let mut disk = Vec::new();
        (&locked)
            .take(MAX_BINARY as u64 + 1)
            .read_to_end(&mut disk)
            .map_err(|_| "读取新版程序失败")?;
        release.verify(&disk)?;
        launch(exe).map_err(|_| "未能启动新版程序")?;
        Ok(())
    };
    if let Err(reason) = start() {
        // The running image is now the backup. Keep its original ACL and rename
        // it back directly; ReplaceFileW would ask for write access to a mapped image.
        if fs::rename(&backup, exe).is_err() {
            return Err(recovery());
        }
        return Err(format!("{reason}，已恢复原版本"));
    }
    prune_older(&backup);
    Ok(())
}
