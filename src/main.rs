#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod encode;
mod paa;
mod project;
mod server;

use std::{env, path::PathBuf};

fn initial_project() -> PathBuf {
    if let Some(arg) = env::args_os().skip(1).find(|s| s != "--serve") {
        return PathBuf::from(arg);
    }
    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    for start in [env::current_exe().unwrap_or_default(), cwd.clone()] {
        for folder in start.ancestors().take(7) {
            if folder
                .join("tools/remote/gui/pages/expedition/index.html")
                .is_file()
            {
                return folder.to_owned();
            }
        }
    }
    cwd
}

#[cfg(windows)]
fn desktop(url: String) -> Result<(), String> {
    use tao::{
        dpi::{LogicalSize, PhysicalSize},
        event::{Event, WindowEvent},
        event_loop::{ControlFlow, EventLoop},
        platform::windows::{IconExtWindows, WindowBuilderExtWindows},
        window::{Icon, WindowBuilder},
    };
    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title(concat!("DZWebView Inspector  ", env!("CARGO_PKG_VERSION")))
        .with_window_icon(Icon::from_resource(1, Some(PhysicalSize::new(32, 32))).ok())
        .with_taskbar_icon(Icon::from_resource(1, Some(PhysicalSize::new(64, 64))).ok())
        .with_inner_size(LogicalSize::new(1480, 920))
        .with_min_inner_size(LogicalSize::new(870, 560))
        .with_maximized(true)
        .build(&event_loop)
        .map_err(|e| e.to_string())?;
    let home = url.split('#').next().unwrap().to_owned();
    let origin = home.trim_end_matches("/_dz/").to_owned();
    let profile = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(env::temp_dir)
        .join("DZWebViewInspector")
        .join("WebView2");
    let mut context = wry::WebContext::new(Some(profile));
    let webview = wry::WebViewBuilder::new_with_web_context(&mut context)
        .with_url(&url)
        .with_navigation_handler(move |next| {
            next == home
                || next.starts_with(&(home.clone() + "#"))
                || next.starts_with(&format!("{origin}/_view/"))
                || next == "about:blank"
        })
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_incognito(true)
        .build(&window)
        .map_err(|e| e.to_string())?;
    event_loop.run(move |event, _, flow| {
        let _keep_alive = (&webview, &window, &context);
        *flow = ControlFlow::Wait;
        if matches!(
            event,
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            }
        ) {
            *flow = ControlFlow::Exit;
        }
    });
}

fn run() -> Result<(), String> {
    let url = server::serve(project::Project::open(&initial_project())?)?;
    #[cfg(windows)]
    if !env::args_os().any(|s| s == "--serve") {
        return desktop(url);
    }
    println!("{url}");
    loop {
        std::thread::park();
    }
}

fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        #[cfg(windows)]
        if !env::args_os().any(|s| s == "--serve") {
            rfd::MessageDialog::new()
                .set_title("无法打开 DZWebView Inspector")
                .set_description(&e)
                .set_level(rfd::MessageLevel::Error)
                .show();
        }
        std::process::exit(1);
    }
}
