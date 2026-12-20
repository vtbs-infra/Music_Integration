use super::*;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{webview::PageLoadEvent, AppHandle, State};

type Report = Arc<Mutex<String>>;
#[tauri::command]
fn finish_probe(app: AppHandle, report: State<'_, Report>, message: String) {
    *report.lock().unwrap() = message;
    app.exit(0);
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
    let app = tauri::Builder::default()
        .any_thread()
        .setup(|app| {
            desktop::tray(app)?;
            Ok(())
        })
        .manage(report.clone())
        .manage(Arc::new(
            service::Service::new(rusqlite::Connection::open_in_memory().unwrap()).unwrap(),
        ))
        .invoke_handler(tauri::generate_handler![request, finish_probe])
        .on_page_load(|win, page| {
            if page.event() != PageLoadEvent::Finished {
                return;
            }
            win.eval(include_str!("../tests/native-probe.js")).unwrap();
        })
        .build(ctx)
        .unwrap();
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(85));
        handle.exit(1)
    });
    let status = app.run_return(|_, _| {});
    let result = report.lock().unwrap().clone();
    println!("WebView2 test result {result}");
    assert_eq!(status, 0);
    assert!(result.starts_with("PASS"), "{result}");
}
