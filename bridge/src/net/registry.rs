// The networks this bridge can speak: one line each, with the Cargo feature that builds it.

use super::layer::Slot;

macro_rules! networks {
    ($($feature:literal => $slot:expr,)*) => {
        /// Is a network in this program at all? Without one the compiler leaves out what only a network's work needs. Made of the
        /// same lines as the list, so the two cannot differ.
        pub const ANY: bool = cfg!(test) || {
            let lines: &[()] = &[$(#[cfg(feature = $feature)] (),)*];
            !lines.is_empty()
        };

        pub async fn slots() -> Vec<Slot> {
            vec![$(#[cfg(feature = $feature)] $slot,)*]
        }
    };
}

networks! {
    "test-drivers" => example().await,
    "test-drivers" => super::drivers::shelf::slot().await,
}

/// The invented network with its server in this very program, to try the page by hand. In no released build.
#[cfg(feature = "test-drivers")]
async fn example() -> Slot {
    use crate::testnet::{flac, Fake};
    let f = Fake::start().await;
    for (n, name) in ["01 First.flac", "02 Second.flac", "03 Third.flac"]
        .iter()
        .enumerate()
    {
        f.share(
            "example-person",
            "Music\\Example Artist\\Example Album",
            name,
            flac(3 << 20, n as u8),
        );
    }
    Slot {
        driver: super::drivers::example::Example::new(f.addr),
        login: Some(super::driver::Login {
            user: "example-owner".into(),
            pass: "example-word".into(),
            url: None,
        }),
    }
}
