use super::*;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{webview::PageLoadEvent, AppHandle, State};

type Report = Arc<Mutex<String>>;
#[tauri::command]
fn finish_probe(app: AppHandle, report: State<'_, Report>, message: String) {
    *report.lock().unwrap() = message;
    desktop::request_exit(&app);
}

#[test]
#[ignore = "Real WebView2, blank accounts, muted previews of public tracks"]
fn webview_probe() {
    let mut ctx: tauri::Context<tauri::Wry> = tauri::generate_context!();
    let tmp = std::env::temp_dir().join(format!("soundweave-webtest-{}", rand::random::<u64>()));
    let win = &mut ctx.config_mut().app.windows[0];
    win.visible = false;
    win.data_directory = Some(tmp.clone());
    let report = Report::default();
    let checked = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let svc =
        Arc::new(service::Service::new(rusqlite::Connection::open_in_memory().unwrap()).unwrap());
    let fixture = local_media::fixture(&svc);
    // Keep the original two tracks first for the crossfade test.
    std::fs::copy(fixture.join("tone.wav"), fixture.join("zz-tagless.flac")).unwrap();
    let scan = local_media::request(&svc, "rescan", "").unwrap();
    assert_eq!(scan["scan"]["fallback"], 1);
    let app = tauri::Builder::default()
        .any_thread()
        .register_asynchronous_uri_scheme_protocol("swlocal", local_media::cover_protocol)
        .manage(Arc::new(updater::Updater::default()))
        .setup(|app| {
            desktop::tray(app)?;
            audio::launch(app);
            Ok(())
        })
        .manage(report.clone())
        .manage(checked.clone())
        .manage(svc)
        .invoke_handler(tauri::generate_handler![
            probe_ipc,request,
            updater::update,
            audio::audio_command,
            desktop::overlay,
            desktop::finish_exit,
            finish_probe
        ])
        .on_page_load(|win, page| {
            if win.label()=="lyrics" && page.event()==PageLoadEvent::Finished{
                win.eval(r#"(async()=>{
                    const {invoke,Channel}=window.__TAURI__.core;
                    const res=await Promise.allSettled([
                        invoke('request',{source:'local',action:'media',args:{}}),
                        invoke('update',{action:'info',version:null,route:'music',progress:new Channel()}),
                        invoke('finish_exit')
                    ]);
                    const denied=res.every(v=>v.status==='rejected' && String(v.reason).includes('仅允许主窗口'));
                    await invoke('probe_ipc',{denied});
                })()"#).unwrap();
            }
            if win.label() != "main" || page.event() != PageLoadEvent::Finished {
                return;
            }
            win.eval(include_str!("../tests/native-probe.js")).unwrap();
        })
        .build(ctx)
        .unwrap();
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(145));
        handle.exit(1)
    });
    let status = app.run_return(|_, _| {});
    let _ = std::fs::remove_dir_all(fixture);
    let result = report.lock().unwrap().clone();
    println!("WebView2 test result {result}");
    assert_eq!(status, 0);
    assert!(result.starts_with("PASS"), "{result}");
    assert!(
        checked.load(std::sync::atomic::Ordering::Acquire),
        "lyrics webview IPC checks did not pass"
    );
}

#[tauri::command]
fn probe_ipc(
    window: tauri::WebviewWindow,
    checked: State<'_, Arc<std::sync::atomic::AtomicBool>>,
    denied: bool,
) {
    assert_eq!(window.label(), "lyrics");
    checked.store(denied, std::sync::atomic::Ordering::Release);
}
