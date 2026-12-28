fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    // Android 15 devices may have 16 KB pages, and Google Play asks for it. The NDK does so by itself from
    // r28 on; said here so that an older one cannot undo it. Checked by scripts/elf-align.mjs.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        println!("cargo:rustc-link-arg-cdylib=-Wl,-z,max-page-size=16384");
    }
}
