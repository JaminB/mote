// The `mote-bridge` program. It compiles the library's source itself instead of linking the library: that
// makes the released files 1 to 2 % smaller.
fn main() -> Result<(), String> {
    program()
}

include!("lib.rs");
