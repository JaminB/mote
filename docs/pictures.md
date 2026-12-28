# Pictures for the music player

You can add pictures to the [playing view](playing.md#pictures-that-move) with a plugin that is nothing but a few JSON files. A file describes shapes: rings, bars, lines, the song's title. Mote draws them and moves them with the music. There is no code to write, and your plugin never learns what plays: it hands in a description and gets nothing back.

This page is for people who write such a file. How to install a plugin is in [Plugins and sources](plugins.md).

> [!NOTE]
> The two examples below have been tried in Chrome on a PC. How smoothly a picture runs on a phone, and how it looks in Firefox and Safari, has not been checked yet.

## Make your first one

1. Make a folder with a file `plugin.json`:

```json
{
  "mote": 1,
  "id": "org.example.my-pictures",
  "name": "My pictures",
  "version": "1.0.0",
  "description": "One picture for the music player.",
  "author": "You",
  "license": "MIT",
  "api": 8,
  "files": ["rings.json"],
  "permissions": ["visuals"],
  "contributes": { "visuals": ["rings.json"] }
}
```

2. Put the first example below beside it, as `rings.json`.
3. Pack both files into a zip, with `plugin.json` at its top and not inside a folder.
4. In Mote, open **settings**, then **plugins**, and press **add from zip**.
5. Play a song, open the playing view with `F`, and choose **rings** in the row at the top.

To change it, raise `version`, pack it again and add the zip again. With Mote's source code at hand, `node scripts/plugin.mjs validate <folder>` checks the files, names every mistake, and says of each layer whether it follows the sound at once or slowly.

## The first example: rings

```json
{
  "mote": "visual",
  "id": "rings",
  "name": "rings",
  "layers": [
    {
      "shape": "ring", "repeat": 6, "color": "a",
      "x": 0.5, "y": 0.4,
      "r": { "base": 0.07, "step": 0.05, "from": "bass", "by": 0.05 },
      "width": { "base": 0.006, "from": "level", "by": 0.03 },
      "strength": { "base": 1, "step": -0.13 }
    },
    {
      "shape": "disc", "color": "b",
      "x": 0.5, "y": 0.4,
      "r": { "base": 0.03, "from": "beat", "by": 0.015 }
    },
    {
      "shape": "bar", "repeat": 24, "color": "ink",
      "x": { "base": 0.05, "step": 0.0387 }, "y": 0.83,
      "w": 0.01,
      "h": { "base": 0.004, "from": "band", "by": 0.04 },
      "strength": 0.7
    },
    {
      "shape": "text", "field": "title", "color": "ink",
      "x": 0.5, "y": 0.92, "size": 0.07, "align": "center"
    },
    {
      "shape": "text", "field": "artist", "color": "b",
      "x": 0.5, "y": 0.97, "size": 0.04, "align": "center", "weight": "bold"
    }
  ]
}
```

## The second example: lanterns

```json
{
  "mote": "visual",
  "id": "lanterns",
  "name": "lanterns",
  "layers": [
    {
      "shape": "disc", "repeat": 10, "color": "a",
      "x": { "base": 0.05, "step": 0.1 },
      "y": { "base": 0.17, "from": "time", "by": 0.05 },
      "r": { "base": 0.02, "from": "band", "by": 0.045 }
    },
    {
      "shape": "disc", "repeat": 10, "color": "a",
      "x": { "base": 0.05, "step": 0.1 },
      "y": { "base": 0.8, "from": "time", "by": -0.05 },
      "r": { "base": 0.02, "from": "band", "by": 0.045 }
    },
    {
      "shape": "line", "color": "b", "width": 0.004,
      "x": { "base": 0.4, "from": "level", "by": -0.35 }, "y": 0.485,
      "x2": { "base": 0.6, "from": "level", "by": 0.35 }, "y2": 0.485
    },
    {
      "shape": "cover",
      "x": 0.5, "y": 0.485, "size": 0.4
    },
    {
      "shape": "text", "field": "title", "color": "ink",
      "x": 0.05, "y": 0.95, "size": 0.07
    }
  ]
}
```

Both are in Mote's repository, in the plugin **Music Visualizer** ([plugins/music-visualizer](../plugins/music-visualizer/plugin.json)), with ten more to learn from: a skyline, reeds in the wind, a title that echoes.

## What a file holds

- `mote` is always `"visual"`.
- `id` is a short name in lowercase letters, digits and hyphens.
- `name` is what stands in the row, up to 24 characters. It cannot be the name of one of Mote's own pictures.
- `layers` lists 1 to 16 layers. The first is drawn first, so the later ones lie in front.

A layer is one shape:

| `shape` | what it needs |
|---|---|
| `ring` | `x`, `y` (its middle), `r`, `width` |
| `disc` | `x`, `y` (its middle), `r` |
| `rect` | `x`, `y` (its top left corner), `w`, `h` |
| `bar` | `x` (its left edge), `y` (its foot), `w`, `h`; it grows upwards |
| `line` | `x`, `y`, `x2`, `y2`, `width` |
| `text` | `field` (`title`, `artist` or `album`), `x`, `y` (the line the letters stand on), `size`; if you like `align` (`left`, `center`, `right`) and `weight` (`light`, `bold`) |
| `cover` | `x`, `y` (its middle), `size`; the song's own cover, nothing when it has none |

Every shape but the cover also has:

- `color`: `bg` (the background), `a` (a dark colour), `b` (a light one) or `ink` (nearly white). Mote takes all four from the song's cover.
- `strength`, from 0 (the background's colour) to 1 (the full colour, and what you get without it). Nothing is see-through: a weak shape still hides what is behind it.
- `repeat`, from 1 to 64: how many copies are drawn. Not for text.

**Sizes.** `x` and `w` are parts of the picture's width, `y` and `h` of its height. `r`, `width` and `size` are parts of the shorter of the two. So `0.5` for `x` and `y` is the middle on every screen.

**Numbers that move.** Where a number stands, you can write `{ "base": 0.1, "step": 0.07, "from": "bass", "by": 0.06 }` instead. Mote takes `base`, adds `step` once for each copy before this one, and adds `by` times the sound. `from` is one of:

- `level`: how loud the song is, from 0 to 1.
- `bass`, `mid`, `treble`: how loud its low, middle and high sounds are.
- `beat`: 1 when a beat falls, then back to 0; at most two or three a second.
- `band`: the copies share the 24 bands of the sound among them, the first copy the lowest.
- `time`: from 0 to 1 and back in 12 seconds, whatever plays.

The `size` of a text and the numbers of a cover do not move.

## What Mote slows down, and why

Large areas that flash more than three times a second can cause seizures. So you say what a shape follows, and Mote decides how fast:

- **Shapes in `a` or `bg` follow the sound at once, while they come first in the list.** `a` is always so close to the background that it cannot flash. Put what should jump there.
- **Small, thin shapes follow at once in any colour,** as long as all of them together can touch only a small part of the picture, about 100 × 100 points of the screen.
- **Everything else moves softly.** It follows the sound a little later. When a lot of it moves at the same time, all of it moves more slowly still, and its `strength` changes over seconds.

So a picture can look calmer than you meant. Move the lively part to the front of the list, in `a`. When somebody's system asks for more contrast, `a` is lighter, and then it moves softly too. With reduced motion the picture stands still.

This is a rule of the design, checked by automatic tests, not a medical promise.

## Limits

- 12 pictures in a plugin, 16 KiB for each file. More than 4 need `"api": 9` in `plugin.json`.
- 16 layers, and 256 shapes in all, each `repeat` counted.
- Numbers from -10 to 10, and a text or a cover needs a `size` over 0. What comes out in the end, with `step` and `by` added, is cut to a range:

| number | from | to |
|---|---|---|
| `x`, `y`, `x2`, `y2` | -1 | 2 |
| `w`, `h`, `r` | 0 | 2 |
| `width` | 0 | 0.5 |
| `strength` | 0 | 1 |
| `size` of a text | 0.01 | 1 |
| `size` of a cover | 0.01 | 2 |

- A line is never drawn wider than it is long.
- All shapes together may cover the whole picture at most 8 times over, each counted at its largest: 16 discs as large as the picture are refused.
- Titles are shortened to fit, and written in small letters.

A file with a mistake is refused as a whole, and Mote says which layer and what is wrong. That includes every word it does not know. There is no way to add text, pictures or addresses of your own.

A picture that is too slow for a device is stopped, sooner than one of Mote's own. The cover shows then, until somebody chooses the picture again. When you turn the plugin off or remove it, whoever had chosen its picture sees the cover; the choice comes back with the plugin.
