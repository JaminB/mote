//! A hole in a file: its middle goes from the disk, its length and what stands around the hole stay as they are. By the
//! system's own call only. Where that cannot be done nothing is changed, and no zeros are written.

use std::{
    fs::File,
    io::{Error, ErrorKind, Result},
    path::Path,
};

fn open(p: &Path) -> Result<File> {
    File::options().read(true).write(true).open(p)
}

/// Can a hole be made in this file, as far as the system tells? One that is not there needs none.
pub fn can(p: &Path) -> bool {
    match open(p) {
        Ok(f) => sys::can(&f),
        Err(e) => e.kind() == ErrorKind::NotFound,
    }
}

/// Cuts the bytes `from..to` out of the file, on the disk when it returns.
pub fn punch(p: &Path, from: u64, to: u64) -> Result<()> {
    let f = open(p)?;
    if !sys::can(&f) {
        return Err(ErrorKind::Unsupported.into());
    }
    let n = |n: u64| i64::try_from(n).map_err(|_| Error::from(ErrorKind::InvalidInput));
    let (from, to) = (n(from)?, n(to.min(f.metadata()?.len()))?);
    if from < to {
        sys::punch(&f, from, to)?;
    }
    f.sync_all()
}

#[cfg(windows)]
mod sys {
    use std::{
        ffi::c_void,
        fs::File,
        io::{Error, Result},
        os::windows::{fs::MetadataExt, io::AsRawHandle},
        ptr::{null, null_mut},
    };

    #[link(name = "kernel32")]
    extern "system" {
        fn DeviceIoControl(
            file: *mut c_void,
            code: u32,
            given: *const c_void,
            given_len: u32,
            out: *mut c_void,
            out_len: u32,
            got: *mut u32,
            overlapped: *mut c_void,
        ) -> i32;
    }

    /// The engine marks its files so. In another the call would write zeros.
    pub fn can(f: &File) -> bool {
        const SPARSE: u32 = 0x200;
        f.metadata()
            .is_ok_and(|m| m.file_attributes() & SPARSE != 0)
    }

    fn control(f: &File, code: u32, given: &[i64]) -> Result<()> {
        let (len, mut got) = (size_of_val(given) as u32, 0);
        let given = if given.is_empty() {
            null()
        } else {
            given.as_ptr()
        };
        // SAFETY: the file is open, and `given` and `got` live until it returns
        let done = unsafe {
            DeviceIoControl(
                f.as_raw_handle(),
                code,
                given.cast(),
                len,
                null_mut(),
                0,
                &mut got,
                null_mut(),
            )
        };
        match done {
            0 => Err(Error::last_os_error()),
            _ => Ok(()),
        }
    }

    pub fn punch(f: &File, from: i64, to: i64) -> Result<()> {
        const FSCTL_SET_ZERO_DATA: u32 = 0x000980C8;
        control(f, FSCTL_SET_ZERO_DATA, &[from, to])
    }

    #[cfg(test)]
    pub fn make_sparse(f: &File) {
        const FSCTL_SET_SPARSE: u32 = 0x000900C4;
        control(f, FSCTL_SET_SPARSE, &[]).unwrap();
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
mod sys {
    use std::{fs::File, io::Result, os::fd::AsRawFd};

    fn hole(f: &File, from: i64, len: i64) -> Result<()> {
        let how = libc::FALLOC_FL_PUNCH_HOLE | libc::FALLOC_FL_KEEP_SIZE;
        // SAFETY: the descriptor is open
        match unsafe { libc::fallocate64(f.as_raw_fd(), how, from, len) } {
            0 => Ok(()),
            _ => Err(std::io::Error::last_os_error()),
        }
    }

    /// Asked with a hole behind the end, which changes nothing.
    pub fn can(f: &File) -> bool {
        let len = f.metadata().ok().and_then(|m| i64::try_from(m.len()).ok());
        len.is_some_and(|len| hole(f, len, 4096).is_ok())
    }

    pub fn punch(f: &File, from: i64, to: i64) -> Result<()> {
        hole(f, from, to - from)
    }

    #[cfg(test)]
    pub fn make_sparse(_: &File) {}
}

#[cfg(target_vendor = "apple")]
mod sys {
    use std::{
        fs::File,
        io::Result,
        os::{fd::AsRawFd, unix::fs::MetadataExt},
    };

    /// `fpunchhole_t`
    #[repr(C)]
    struct Hole {
        flags: u32,
        reserved: u32,
        from: i64,
        len: i64,
    }
    const F_PUNCHHOLE: libc::c_int = 99;

    /// Only the call itself says it.
    pub fn can(_: &File) -> bool {
        true
    }

    pub fn punch(f: &File, from: i64, to: i64) -> Result<()> {
        // whole blocks only: what is left at the rims is in no piece that counts as here
        let block = (f.metadata()?.blksize() as i64).max(4096);
        let from = (from + block - 1) / block * block;
        let len = to / block * block - from;
        if len <= 0 {
            return Ok(());
        }
        let hole = Hole {
            flags: 0,
            reserved: 0,
            from,
            len,
        };
        // SAFETY: the descriptor is open, and `hole` lives until it returns
        match unsafe { libc::fcntl(f.as_raw_fd(), F_PUNCHHOLE, &raw const hole) } {
            -1 => Err(std::io::Error::last_os_error()),
            _ => Ok(()),
        }
    }

    #[cfg(test)]
    pub fn make_sparse(_: &File) {}
}

#[cfg(not(any(
    windows,
    target_os = "linux",
    target_os = "android",
    target_vendor = "apple"
)))]
mod sys {
    use std::{fs::File, io::Result};

    pub fn can(_: &File) -> bool {
        false
    }

    pub fn punch(_: &File, _: i64, _: i64) -> Result<()> {
        Err(std::io::ErrorKind::Unsupported.into())
    }

    #[cfg(test)]
    pub fn make_sparse(_: &File) {}
}

#[cfg(test)]
pub fn make_sparse(p: &Path) {
    sys::make_sparse(&open(p).unwrap());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hole_leaves_the_length_and_both_ends() {
        let p = std::env::temp_dir().join(format!("mote-hole-{}", std::process::id()));
        let _ = std::fs::remove_file(&p);
        assert!(can(&p), "no file, nothing to cut");
        assert_eq!(punch(&p, 0, 1).unwrap_err().kind(), ErrorKind::NotFound);
        let all = vec![7u8; 1 << 20];
        std::fs::write(&p, &all).unwrap();
        // not marked as sparse: on Windows zeros would be written
        #[cfg(windows)]
        {
            assert!(!can(&p));
            assert_eq!(punch(&p, 9, 99).unwrap_err().kind(), ErrorKind::Unsupported);
            assert_eq!(std::fs::read(&p).unwrap(), all);
        }
        make_sparse(&p);
        // a disk that can have none changes nothing either; those of CI, and Windows' own, can
        let must = cfg!(windows) || std::env::var_os("CI").is_some();
        let cut = can(&p) && punch(&p, 100_001, 900_001).is_ok();
        assert!(cut || !must);
        if cut {
            let now = std::fs::read(&p).unwrap();
            assert_eq!(now.len(), all.len());
            assert!(now[..100_001] == all[..100_001] && now[900_001..] == all[900_001..]);
            assert!(now[200_000..800_000].iter().all(|b| *b == 0));
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                let on_disk = std::fs::metadata(&p).unwrap().blocks() * 512;
                assert!(on_disk < 600_000, "{on_disk}");
            }
            punch(&p, 1 << 19, u64::MAX >> 1).unwrap();
            assert_eq!(std::fs::metadata(&p).unwrap().len(), 1 << 20, "not longer");
        } else {
            assert_eq!(std::fs::read(&p).unwrap(), all);
        }
        let _ = std::fs::remove_file(&p);
    }
}
