//! `--licenses`: the licence texts that must reach whoever gets this program. They are built in, not
//! a file beside the download: a self-update carries only the program, a `.tar.gz` with a second
//! entry is refused by `update::unpack`, and a manifest naming another file by `parse_manifest`, also
//! in the bridges already installed.

/// Mote's own licence, librqbit's notice as its crates carry it, and the Apache License in full.
pub const TEXT: &str = concat!(
    "mote-bridge (https://github.com/JaminB/mote)\n\n",
    include_str!("../../LICENSE"),
    "\n----------------------------------------------------------------------\n\n",
    "This program contains librqbit and its sibling crates (https://github.com/ikatson/rqbit),\n",
    "librqbit-utp and librqbit-dualstack-sockets. When a version is built with a modified copy,\n",
    "https://github.com/JaminB/mote#readme says so and links the changes.\n\n",
    "Copyright 2021 Igor Katson\n",
    "Copyright 2025 Igor Katson (librqbit-dualstack-sockets)\n\n",
    "Licensed under the Apache License, Version 2.0; its full text follows.\n\n",
    "Other third-party crates in this program are named, with their versions, in\n",
    "https://github.com/JaminB/mote/blob/main/bridge/Cargo.lock; their licence texts are not included here.\n\n",
    include_str!("../licenses/apache-2.0.txt"),
);

/// Written straight to stdout: `println!` would panic when a pager closes the pipe early.
pub fn print() {
    use std::io::Write;
    let _ = std::io::stdout().write_all(TEXT.as_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_program_carries_both_licences_in_full() {
        // Mote's MIT licence, from its copyright line to its last sentence
        assert!(TEXT.contains("MIT License\n\nCopyright (c) 2026 Jamin Becker"));
        assert!(TEXT.contains("OTHER DEALINGS IN THE\nSOFTWARE."));
        assert!(TEXT.contains("Copyright 2021 Igor Katson"));
        // the Apache License exactly as apache.org publishes it (LICENSE-2.0.txt), not only the
        // short notice librqbit's own LICENSE file holds
        let apache = include_str!("../licenses/apache-2.0.txt");
        assert!(TEXT.ends_with(apache));
        let sum: String = crate::update::sha256(apache.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(
            sum,
            "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
        );
        // plain text any console can show
        assert!(TEXT.is_ascii() && !TEXT.contains('\r'));
    }
}
