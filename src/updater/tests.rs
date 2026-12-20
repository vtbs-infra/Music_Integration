use super::*;
use ring::{
    rand::SystemRandom,
    signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING},
};
use std::{fs, io, process::Command};

#[test]
fn independent_update_route() {
    for (name, expected) in [
        ("music", None),
        ("direct", Some(false)),
        ("system", Some(true)),
    ] {
        let route: Route = serde_json::from_value(json!(name)).unwrap();
        assert_eq!(route.system(), expected);
    }
    assert_eq!(Route::default().system(), None);
    assert!(serde_json::from_value::<Route>(json!("invalid")).is_err());
}
fn release(data: &[u8]) -> Release {
    Release {
        app: "io.soundweave.musiclab".into(),
        target: "windows-x86_64".into(),
        version: "1.10.0".into(),
        bytes: data.len(),
        sha256: hex::encode(digest::digest(&digest::SHA256, data)),
        notes: "修复播放".into(),
    }
}

#[test]
fn accepts_only_authenticated_newer_stable_windows_releases() {
    let rng = SystemRandom::new();
    let alg = &ECDSA_P256_SHA256_FIXED_SIGNING;
    let secret = EcdsaKeyPair::generate_pkcs8(alg, &rng).unwrap();
    let pair = EcdsaKeyPair::from_pkcs8(alg, secret.as_ref(), &rng).unwrap();
    let key = STANDARD.encode(pair.public_key().as_ref());
    let sign = |r: &Release| {
        let payload = serde_json::to_vec(r).unwrap();
        let signature = pair.sign(&rng, &payload).unwrap();
        serde_json::to_vec(&json!({"payload":STANDARD.encode(payload),"signature":STANDARD.encode(signature.as_ref())})).unwrap()
    };
    let mut r = release(b"file");
    let raw = sign(&r);
    assert!(signed_release(&raw, &key, "1.9.0").unwrap().is_some());
    assert!(signed_release(&raw, &key, "1.10.0").unwrap().is_none());
    assert!(signed_release(&raw, &key, "2.0.0").unwrap().is_none());
    assert!(signed_release(&raw, PUBLIC_KEY, "1.0.0").is_err());
    let mut bad: Value = serde_json::from_slice(&raw).unwrap();
    bad["payload"] = json!(STANDARD.encode(b"tampered"));
    assert!(signed_release(&serde_json::to_vec(&bad).unwrap(), &key, "1.0.0").is_err());
    for v in ["../1", "2.0.0-beta.1", "1.10.0+local"] {
        r.version = v.into();
        assert!(signed_release(&sign(&r), &key, "1.0.0").is_err());
    }
    r.version = "2.0.0".into();
    r.target = "windows-arm64".into();
    assert!(signed_release(&sign(&r), &key, "1.0.0").is_err());
    r.target = "windows-x86_64".into();
    r.bytes = MAX_BINARY + 1;
    assert!(signed_release(&sign(&r), &key, "1.0.0").is_err());
    assert!(signed_release(&vec![0; MAX_MANIFEST + 1], &key, "1.0.0").is_err());
}

#[test]
fn download_checks_size_hash_architecture_and_cancellation() {
    let mut data = vec![0u8; 100000];
    data[..2].copy_from_slice(b"MZ");
    data[60] = 80;
    data[80..86].copy_from_slice(b"PE\0\0\x64\x86");
    let r = release(&data);
    let stop = AtomicBool::new(false);
    let progress = Mutex::new(Vec::new());
    assert_eq!(
        r.read(data.as_slice(), &stop, |p| progress.lock().push(p))
            .unwrap(),
        data
    );
    assert_eq!(progress.lock().last(), Some(&100));
    assert_eq!(
        r.read(data.as_slice(), &stop, |_| stop
            .store(true, Ordering::Release))
            .unwrap_err(),
        CANCELLED
    );
    stop.store(false, Ordering::Release);
    assert!(r.read(&data[..90000], &stop, |_| {}).is_err());
    data[84] = 0;
    assert!(r.read(data.as_slice(), &stop, |_| {}).is_err());
    assert!(release(&data).verify(&data).is_err());
    data.push(0);
    assert!(r.read(data.as_slice(), &stop, |_| {}).is_err());
}

#[test]
fn install_requires_a_matching_download() {
    let updater = Updater::default();
    assert!(updater.run("install", None, Route::Music, |_| {}).is_err());
    *updater.pending.lock() = Some(Pending {
        release: release(b"test"),
        binary: None,
    });
    assert!(updater
        .run("install", Some("1.10.0"), Route::Music, |_| {})
        .is_err());
    assert!(updater
        .run("download", Some("2.0.0"), Route::Music, |_| {})
        .is_err());
}

// Spawn only a disposable copy of the test harness. No user application or profile is opened.
#[test]
fn running_executable_swap_and_rollback() {
    let original = std::env::current_exe().unwrap();
    let temp = std::env::temp_dir();
    if original.file_name().unwrap() == "Soundweave swap fixture.exe" {
        let root = original.parent().unwrap();
        assert!(root
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("soundweave-update-test-"));
        let old = fs::read(&original).unwrap();
        let mut new = old.clone();
        new.extend_from_slice(b"update-test");
        let r = release(&new);
        let err = replace::swap(&original, &new, &r, |_| {
            Err(io::Error::other("forced failure"))
        })
        .unwrap_err();
        assert!(err.contains("已恢复原版本"), "{err}");
        assert_eq!(fs::read(&original).unwrap().len(), old.len());
        replace::swap(&original, &new, &r, |p| {
            let result = Command::new(p).arg("--list").output()?;
            if result.status.success() {
                Ok(())
            } else {
                Err(io::Error::other("launch error"))
            }
        })
        .unwrap();
        assert_eq!(fs::read(&original).unwrap().len(), new.len());
        let backups = fs::read_dir(root)
            .unwrap()
            .flatten()
            .map(|entry| entry.path())
            .filter(|p| p.extension().is_some_and(|s| s == "bak"))
            .collect::<Vec<_>>();
        assert_eq!(backups.len(), 1);
        assert!(fs::read(&backups[0]).unwrap() == old);
        return;
    }
    let dir = temp.join(format!(
        "soundweave-update-test-{:x}",
        rand::random::<u128>()
    ));
    fs::create_dir(&dir).unwrap();
    let copy = dir.join("Soundweave swap fixture.exe");
    fs::copy(original, &copy).unwrap();
    let result = Command::new(&copy)
        .args([
            "--exact",
            "updater::tests::running_executable_swap_and_rollback",
            "--nocapture",
        ])
        .output()
        .unwrap();
    for file in fs::read_dir(&dir).unwrap().flatten() {
        let path = file.path();
        if path == copy || path.extension().is_some_and(|s| s == "bak" || s == "tmp") {
            fs::remove_file(path).unwrap();
        }
    }
    fs::remove_dir(&dir).unwrap();
    assert!(
        result.status.success() && String::from_utf8_lossy(&result.stdout).contains("1 passed"),
        "{} {}",
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr)
    );
}

#[test]
#[ignore = "Requires a locally signed dist package, no network or installation"]
fn verify_signed_package() {
    assert!(replace::matches_product(
        std::path::Path::new("dist/Soundweave.exe"),
        VERSION
    ));
    let raw = fs::read(format!("dist/{MANIFEST}")).unwrap();
    let r = signed_release(&raw, PUBLIC_KEY, "0.0.0").unwrap().unwrap();
    assert_eq!(r.version, VERSION);
    r.verify(&fs::read("dist/Soundweave.exe").unwrap()).unwrap();
    assert!(signed_release(&raw, PUBLIC_KEY, VERSION).unwrap().is_none());
    let folder = std::env::temp_dir().join(format!(
        "soundweave-cleanup-test-{:x}",
        rand::random::<u128>()
    ));
    fs::create_dir(&folder).unwrap();
    let backup = |i: u32| folder.join(format!("Soundweave-{VERSION}-{i:032x}.bak"));
    let keep = backup(1);
    let old = backup(2);
    let unrelated = backup(3);
    let manual = folder.join("Soundweave-personal.bak");
    for p in [&old, &keep, &manual] {
        fs::copy("dist/Soundweave.exe", p).unwrap();
    }
    fs::write(&unrelated, b"personal").unwrap();
    replace::prune_older(&keep);
    assert!(!old.exists());
    for p in [&keep, &manual, &unrelated] {
        fs::remove_file(p).unwrap();
    }
    fs::remove_dir(folder).unwrap();
}
