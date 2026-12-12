fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    // The full debug command parser overflows the default MSVC main thread stack.
    if std::env::var("TARGET").is_ok_and(|t| t.ends_with("-windows-msvc")) {
        println!("cargo:rustc-link-arg-bin=carbon=/STACK:8388608");
    }
}
