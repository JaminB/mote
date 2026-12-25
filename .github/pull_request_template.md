## What and why

<!-- What changes for someone using Mote, and why. -->

## Checklist

- [ ] Tests: every behaviour change has a unit test in this PR (a bug fix starts with a failing one); `npm run check` passes (and the bridge's `cargo fmt --check`, `cargo clippy`, `cargo test` if `bridge/` changed).
- [ ] Docs: the pages in `docs/` that cover what changed are updated (a view, a control, a route, a setting, a start flag, a shortcut, a limit, anything stored or sent), or this PR says **no user-visible change**.
- [ ] Run for real: what was run, where (browser, system, with or without the bridge), and what was not. "Tested in the browser" alone is not enough; say which flow.
