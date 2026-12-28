//! Opens the bridge's page in the person's browser. On Windows by Windows' own call, with no other program in between;
//! elsewhere by the crate `open`.

/// A web page's address, and nothing that Windows would take for a program, a file or a second word.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_page(link: &str) -> bool {
    !link.contains(|c: char| c.is_control() || c.is_whitespace() || c == '"')
        && url::Url::parse(link)
            .is_ok_and(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some())
}

/// Opens the link in the default browser. It holds the pairing: it goes into no log, and no error names it.
#[cfg(windows)]
pub fn open(link: &str) -> std::io::Result<()> {
    if !is_page(link) {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    let link = link.to_string();
    // the call wants a thread whose COM it can set up its own way
    std::thread::spawn(move || shell::open(&link))
        .join()
        .unwrap_or_else(|_| Err(std::io::ErrorKind::Other.into()))
}

#[cfg(not(windows))]
pub fn open(link: &str) -> std::io::Result<()> {
    // Termux (Android) has its own opener; the generic ones are usually absent there.
    #[cfg(target_os = "android")]
    if std::process::Command::new("termux-open-url")
        .arg(link)
        .status()
        .is_ok_and(|s| s.success())
    {
        return Ok(());
    }
    open::that(link)
}

#[cfg(windows)]
mod shell {
    use std::{ffi::c_void, ptr::null_mut};

    /// `SHELLEXECUTEINFOW`.
    #[repr(C)]
    struct Info {
        size: u32,
        mask: u32,
        window: *mut c_void,
        verb: *const u16,
        file: *const u16,
        parameters: *const u16,
        directory: *const u16,
        show: i32,
        instance: *mut c_void,
        id_list: *mut c_void,
        class: *const u16,
        class_key: *mut c_void,
        hot_key: u32,
        icon: *mut c_void,
        process: *mut c_void,
    }

    /// Back only when all is handed over: this thread, and maybe the program, ends right after.
    const SEE_MASK_NOASYNC: u32 = 0x100;
    /// No window of Windows' own when it fails.
    const SEE_MASK_FLAG_NO_UI: u32 = 0x400;
    const SW_SHOWNORMAL: i32 = 1;
    const COINIT_APARTMENTTHREADED: u32 = 2;
    const COINIT_DISABLE_OLE1DDE: u32 = 4;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteExW(info: *mut Info) -> i32;
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, how: u32) -> i32;
        fn CoUninitialize();
    }

    /// What a double click on `what` does. On a thread of its own.
    pub fn open(what: &str) -> std::io::Result<()> {
        let word = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (verb, file) = (word("open"), word(what));
        let mut info = Info {
            size: size_of::<Info>() as u32,
            mask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
            window: null_mut(),
            verb: verb.as_ptr(),
            file: file.as_ptr(),
            parameters: null_mut(),
            directory: null_mut(),
            show: SW_SHOWNORMAL,
            instance: null_mut(),
            id_list: null_mut(),
            class: null_mut(),
            class_key: null_mut(),
            hot_key: 0,
            icon: null_mut(),
            process: null_mut(),
        };
        // SAFETY: `info` is the structure the call wants, with its size; it and both words live through the call, and
        // COM is closed on this thread only when it was opened here.
        unsafe {
            let com = CoInitializeEx(
                null_mut(),
                COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
            );
            let done = match ShellExecuteExW(&mut info) {
                0 => Err(std::io::Error::last_os_error()),
                _ => Ok(()),
            };
            if com >= 0 {
                CoUninitialize();
            }
            done
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[cfg(target_pointer_width = "64")]
        #[test]
        fn the_structure_is_as_long_as_windows_wants_it() {
            assert_eq!(size_of::<Info>(), 112);
        }

        /// A batch file instead of a page, so that no browser opens.
        #[test]
        fn windows_opens_what_it_is_given_and_says_when_it_cannot() {
            let dir = std::env::temp_dir().join(format!("mote-open-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let (file, sign) = (dir.join("say.cmd"), dir.join("done"));
            std::fs::write(&file, "@echo ok>\"%~dp0done\"\r\n").unwrap();
            let try_it = |p: &std::path::Path| {
                let p = p.to_str().unwrap().to_string();
                std::thread::spawn(move || open(&p)).join().unwrap()
            };
            try_it(&file).unwrap();
            let there = (0..100).any(|_| {
                std::thread::sleep(std::time::Duration::from_millis(100));
                sign.is_file()
            });
            assert!(there);
            let e = try_it(&dir.join("none.cmd")).unwrap_err();
            assert_eq!(e.raw_os_error(), Some(2), "{e}");
            // the window of the batch file may still be closing
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_web_page_is_opened() {
        for ok in [
            "https://mote.watch/#b=50123.0123456789abcdef0123456789abcdef",
            "http://127.0.0.1:8137/#b=50123.0123456789abcdef0123456789abcdef",
            "http://localhost:8137/",
            // `--lan` with a copy of the page on the home network
            "http://192.168.1.5:8137/#b=1.x",
            "http://[::1]:8137/",
        ] {
            assert!(is_page(ok), "{ok}");
        }
        for bad in [
            "",
            "mote.watch/#b=1.x",
            "calc.exe",
            r"C:\Windows\System32\calc.exe",
            r"\\server\share\x.exe",
            "file:///C:/Windows/System32/calc.exe",
            "ms-settings:network",
            "javascript:alert(1)",
            "https://",
            "https://a.example/ --flag",
            "https://a.example/\"x",
            "https://a.example/\0x",
            "https://a.example/\nx",
        ] {
            assert!(!is_page(bad), "{bad:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_refused_link_is_not_named() {
        let e = open("calc.exe").unwrap_err();
        assert!(!e.to_string().contains("calc"), "{e}");
    }

    /// No shell and no script between the bridge and the browser on Windows.
    #[test]
    fn the_crate_open_is_not_in_the_windows_program() {
        let cargo = include_str!("../Cargo.toml");
        let own = cargo.split("[target.'cfg(not(windows))'.dependencies]");
        let (before, after) = (own.clone().next().unwrap(), own.clone().nth(1).unwrap());
        assert!(!before.contains("\nopen = "));
        assert!(after.lines().nth(1).unwrap().starts_with("open = "));
    }
}
