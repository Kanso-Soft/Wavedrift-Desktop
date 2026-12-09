fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/cinema.ico");
    println!("cargo:rerun-if-changed=installer/header.bmp");
    println!("cargo:rerun-if-changed=installer/sidebar.bmp");
    println!("cargo:rerun-if-changed=installer/hooks.nsh");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build()
}
