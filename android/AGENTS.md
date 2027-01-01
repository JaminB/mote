# The Android app (`android/`)

Read this whole before you change anything in `android/`. The root `AGENTS.md` has the rules that hold
everywhere. The bridge inside the app is the same bridge: for `android/bridge-jni/` read `../bridge/AGENTS.md`
too.

## Rules

* The page's origin there is `https://appassets.androidplatform.net`, for good: the library is stored under it. Its files come
  from the APK, what is not in the APK is a 404, and no service worker registers.
* The bridge's token is new at each start, in memory only. It reaches the page through a document-start script for that one
  origin's top window; never `addJavascriptInterface`, never an address, a log, a saved state or an intent. `Pairing` prints
  nothing, the page's console reaches the device's log only in debug builds and without addresses (`Redact`).
* The page is loaded only while its bridge runs (another app could take the port): page away, then `stop`; `start`, then page. When
  the bridge breaks down the page goes before a word is shown, and nothing starts again until the user presses.
* Up to Android 10 other apps can change files on the shared storage, so the cache and kept files lie in `filesDir` there while it
  has room (`Place`); the choice is made once and written in `filesDir/place`. With the chosen one away nothing starts:
  the bridge would forget its files.
* The top window opens only the pages in the APK (`Links.decide`); other http and https sites open in the browser when the user
  presses, everything else nowhere (this device's own addresses above all), frames open nothing.
* The app takes `mote:` addresses that hold a connect code, and asks before it uses one. What another app hands over is a stranger's: magnet links, shared text, and files by a `content:` address alone, up to 16 MB, known by
  their first bytes (`Incoming`). It waits in the app until the page takes it (`take.next`, once); no address is ever made of it. The page
  reads the text with `sharedHash`, like a website's share, so no link with a key (`#b=`, `#j=`, `#p=`) opens this way, and asks first (`askHanded`): any app in front can send
  something without a press. Before the answer nothing is added, asked or joined, and a link's `play` never counts.
* The page asks the app over `moteHostPort` (`Call`, `Saves`; `js/host.js`): only its top window is heard, and it never names an address
  or a place. Files come and go only through Android's own dialogs, so no storage permission; a file field opens one only after a press
  on the page's own (`moteFile`), never for a frame. `FilesTest` runs all of it with the dialogs answered by the test.
* Out of sight Mote works on only for what the user started: a film that plays or still loads, files to keep or warm, copies being written
  (`Background` decides, `Work` looks, `WorkService` is Android's notification with **Stop**, and **Pause** or **Play** for what plays). For what plays it begins when that begins, with Mote in
  sight: on a slow phone even `onPause` is too late for the sound. For downloads and copies it begins in `onPause`, while the app is still in sight: later Android may refuse.
  What is paused keeps it for ten minutes, so that **Play** works. **Stop** with Mote in sight ends only what plays. It never starts out of sight (but for what was pressed in the last ten seconds), at boot, or again by itself.
  A film ends there when it has not moved for five minutes, a download when nothing arrived for 30, or just before Android's six hours; the last
  two are said, and the bridge is told to stop too: everything, or while a film plays on all but what is watched (`{"except":"watched"}`), and everything when the film ends. The notification names no title: it is read on a locked phone.
* The end has one order: "stop fetching" answered (asked twice, else the page and its bridge go), the bridge closed and saved, then the
  service and the wake lock. Without them Android may end the process in the middle of it.
* The WebView stops a film as soon as it hears that its window is gone, so `PageView` does not tell it while the film may play on:
  `document.hidden` is then false, and the page with its plugins goes on as in sight. What must happen at leaving hangs on the app's word
  `leave` (`createNow`), such as keeping a book's place. What plays is the viewer's wish (`wishes`), so **Stop** ends a film that still loads.
* Back: full screen, then what `backStep` says (the page hears `moteback`), then the app goes to the background; it never ends.
* `android/debug.keystore` is public on purpose: it signs debug builds alone (`watch.mote.app.debug`, never the real app), protects nothing and says
  only "a test build", so that one installs over another and keeps the library. Beside every APK goes: "Anyone can build an app that installs over this one and then reads everything in it, including saved keys. Install only the file we give you, and check its SHA-256." with that sum. A release (`watch.mote.app`) is not built without its own key
  and never falls back to this one; CI tries that, and `scripts/android-manifest.mjs` holds each APK to its name and key. `UpdateTest` installs a second build over
  the first and looks for the library.
* Releases (`android-release.yml`, tag `app-vX.Y.Z`): built without a key and unsigned, tried with throwaway keys, signed in a job that runs
  nothing that was built. Never marked "latest": the desktop bridges look there. The release is tagged with the bare version and
  is no prerelease, so that Obtainium finds it and shows the installed version (`scripts/obtainium-pick.mjs`); `app-latest` stays a
  prerelease. The app's version is the bridge's; a fix of the app alone raises the last number. The keys are Mote's owner's, in the environment `app-release`;
  their public halves are `android/release-keys.txt` and `android/release-cert.txt`. A release that lost its key can never be updated.
  A tag runs the workflow of its own commit: what keeps a foreign one from the keys is the environment (`app-v*` tags, the owner's approval),
  not a check in the file. The APK for phones (arm64) is checked but never started by CI; the emulator starts the x86_64 build.
* A new permission or exported part needs a line in `scripts/android-manifest.mjs`, with its reason in the pull request.
  The app's updater code may exist only in `updater/` and `app/`, never in `core/`; `scripts/app-whole.mjs` looks into the built files that it is there.
* The app updates itself (`Updater`): it looks when Mote is opened, at most once a day (a switch turns that off), fetches only after a press and
  installs only after another, never while something plays, is fetched or saved. In this order: the note's signature against
  `android/release-keys.txt`; a version not older than one it has seen signed (kept with its signature, so an old note takes nothing back) nor than itself, offered only when higher than its own;
  the file's size and SHA-256; its package name, certificate and version as Android reads them. Android then checks the certificate itself. Without both public
  lines, and in debug builds, there is no updater. It cannot notice that somebody holds back news: the same signed note, handed out again, looks like no news. **updates** shows the last answer and the day of the version it named.
  Android kills the process for it, and the WebView may hold for a minute what the page wrote: the page is closed first, which makes it write, and
  comes back when Android does not install (`Front`).
  An installed app takes no line in the note that it does not know, except `x-<name> <text>` at the end, which it ignores: any new form of the note must respect that.
  `UpdaterTest` in `updater/` has every refusal; the one in `app/src/androidTest` updates the app in the emulator, with throwaway keys and a server of its own.
* `HostileTest` tries a hostile plugin (`test/fixtures/android/`) and script in the sandbox's frame in the emulator's WebView; add a try
  for each new thing the page or the shell offers. Press with `tap`: a script's own click opens no window, so it proves nothing.
* The emulators (jobs `emulator` and `playing`, 20 minutes) hold up a pull request only when it changes the app's own code (`android/`, its
  fixtures, its workflows). For the page and the bridge they run on main after the merge. A red one there is mended before anything
  else of the app, and no release, of the app or the bridge, is made from a commit without a green run of `android.yml` on it.
* The job `playing` plays films (`android/films.sh` makes them, `films.py` is tracker and only peer, nothing asks anybody outside): `PlayTest`
  in the app, then `outside.mjs` through `adb` alone, since Android allows an app under test more than a real one. It runs once more only when
  the emulator itself died, or lost its connection before the test said a word, and no check had failed; a film that stands still is a failure.
* A stand-in for the bridge may exist only in `src/test` and `src/androidTest`.

## Layout

```
android/bridge-jni/  the bridge as the library in Mote's Android app: five functions over `host.rs` and `signature.rs`, a member of bridge/'s
                workspace (one Cargo.lock); built with panic=unwind, with the drivers (android/native); its budget is android/size-budget.txt, and it is
                never in mote-bridge.manifest, whose names every bridge in the field knows
android/        the Android app (Gradle, Kotlin; CI only builds it, .github/workflows/android.yml):
                core/  every decision that needs no Android, plain Kotlin under a coverage gate (95 % of lines, 85 % of
                branches): `Page` (the one origin, which file answers), `Links` (what stays, goes to the browser or
                nowhere), `HostObject` (the script that sets `moteHost`), `BridgeKeeper` (one bridge, who needs it),
                `Json`, `Redact`, `Call` (what the page asks), `Saves` (save a copy), `Place` (where the big folders lie),
                `Background` (what goes on out of sight), `Incoming` and `Inbox` (what other apps hand over)
                updater/  the app's own updater, plain Kotlin under the same gate, linked into the app: `Note`, `Web`, `Updater`
                app/   a thin shell: `MainActivity` (the WebView), `PageClient`, `PageFiles` (dist/ from the APK),
                `Files` (Android's
                dialogs), `Arrivals` (intents of other apps), `FullScreen`, `Work` and `WorkService` (out of sight), `MoteApp` (holds the bridge), `NativeBridge` (the library's functions); src/androidTest runs in an
                emulator's WebView against a stand-in server that is only in the test APK
```

The scripts that check the built app (`scripts/app-release.mjs`, `obtainium-pick.mjs`, `app-publish.mjs`,
`no-updater.mjs`, `app-whole.mjs`, `android-log.mjs`, `android-manifest.mjs`, `elf-align.mjs`) are described in
`../agents/layout.md`.

## Known gaps (do not paper over them)

* The Android app was run in an emulator only (Android 15, x86_64, WebView 124; CI), never on a phone: its page, the host object, what
  frames see, and with the real bridge the connection, the refused tokens and origins, a restart, a new token at the next start.
  A hostile plugin, a title's links and Android 10's old WebView were tried there too.
  Played there in each CI run (job `playing`): short mp4, webm and AC-3 (converted) clips through the bridge from one peer, turned, in full
  screen, with subtitles from a stand-in source, a minute behind another app and a minute locked (the clock went on; nobody listened), a
  copy saved through Android's real dialog, byte for byte, and a film nobody has, which let go after five minutes; a large film that came from its peer at little more than its own speed
  while the phone was locked; and a film that went on when a download beside it was given up. On the image without
  Google's apps (WebView `com.android.webview`, same version) the AC-3 converter hung each time: it stayed at "preparing audio, 0 s of 20 s",
  and the console said nothing. Not looked into. Never tried in it: a long film, a real swarm, a night in deep
  sleep, other Android versions, a device with 16 KB pages. A night of music keeps the page awake too: its timers, and the bridge's event stream; what that costs a battery was not measured. In full screen `env(safe-area-inset-*)` is 0 also with a camera hole, so what lies at the very edge can be
  under it. Not in it yet: the camera (no page asks for one), the lock screen's
  and a headset's buttons. It updated itself there with throwaway keys and a server on the test computer, once `adb` had given it leave to install; never from
  GitHub, never on a phone, and Android's own questions (may Mote install apps, install this?) were never seen. What other apps hand over came from `adb` and from the test itself, never from
  a real browser or file manager; a `.mote` file is offered to Mote only where the other app knows its type, else use import. Nothing is copied to a new phone.
