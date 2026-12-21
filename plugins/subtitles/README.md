# Subtitles

A code plugin that finds subtitles for the video that is playing, as Plex does: press **subtitles**
under the video, pick one, and it shows at once without restarting the video.

* The search starts by itself from what Mote knows about the file (title, year, season and episode).
  Change any of it, or the language, in the form and search again. An IMDb id works as the title.
* When no title matches exactly, or several do, the panel asks which one is meant instead of guessing.
  Trailers and other extras are not searched until you press search.
* Results in the chosen language are listed with the closest match to the playing file's release name
  first: subtitles made for the same release usually fit its timing. Forced ones come last, and those for
  the hearing impaired go where the setting says. A file whose name gives another language than the
  service does is listed last and marked.
* If the timing is off, move the subtitles earlier or later by 0.1 or 0.5 seconds.
* The last 8 subtitles used are remembered with their timing. Open the panel on the same video and
  press **use again**; that needs no network. Very long files (over
  300,000 characters) are not remembered.

It needs a Mote with plugin API level 2; an older one refuses to install it and says so.

## Services

Neither needs an account, a key or a login.

| service | covers | sites contacted | needs Mote's bridge |
|---|---|---|---|
| OpenSubtitles, through Stremio's public add-on | films and shows | `v3-cinemeta.strem.io` (title to IMDb id), `opensubtitles-v3.strem.io` (the list), `subs5.strem.io` (the files) | no |
| Gestdown, a front to Addic7ed | shows | `api.gestdown.info` | yes: it sends no CORS headers |

Gestdown is asked only when the first service fails or has nothing in the chosen language, and it knows
shows by name, so not when several share the name or you entered an IMDb id. These sites see
the title, season, episode and language searched for, and your address (the bridge's, when it carries the
request). Opening the panel sends the first search.

The add-on is run for Stremio's own app. No statement was found that allows or forbids other
clients, and it may change or close without notice.

## What it asks for

* `net`: the four sites above.
* `ui`: the button and the panel.
* `player.read`: which video is playing, to search for it.
* `player.subtitles`: to put the chosen subtitles on the video.
* `storage`: the remembered subtitles, in this browser.

## Content rule

This plugin is the one approved exception to Mote's content rule (CLAUDE.md, conventions): the services
carry subtitles written by their users, often for copyrighted films and shows. It fetches subtitle text
only, never video or torrents.

## Tests

```
npx vitest run plugins/subtitles
```

`host.test.mjs` runs the plugin in Mote's real plugin host. The answers are inline and trimmed from real
ones for openly licensed titles (Sintel, Pioneer One). There is no `fixtures/` folder, which is for source
definitions.
