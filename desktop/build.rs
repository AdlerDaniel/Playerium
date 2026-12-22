fn main() {
    winres::WindowsResource::new()
        .set_icon("../build/icon.ico")
        .compile()
        .unwrap();
}
