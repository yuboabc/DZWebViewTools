fn main() {
    if std::env::var_os("CARGO_CFG_WINDOWS").is_some() {
        println!("cargo:rerun-if-changed=web/inspector.ico");
        winresource::WindowsResource::new()
            .set("ProductName", "DZWebView Inspector")
            .set("FileDescription", "DZWebView Inspector")
            .set_icon("web/inspector.ico")
            .compile()
            .expect("Failed to embed the Windows application icon");
    }
}
