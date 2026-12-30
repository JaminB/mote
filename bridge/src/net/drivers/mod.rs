// One directory for each network. What is in here knows a wire format and nothing else: no socket of its own, no lookup, no file.

#[cfg(any(test, feature = "test-drivers"))]
pub mod example;
#[cfg(any(test, feature = "test-drivers"))]
pub mod shelf;
#[cfg(any(test, feature = "driver-soulseek"))]
pub mod soulseek;
