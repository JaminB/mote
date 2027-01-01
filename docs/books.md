# Reading ebooks

Mote opens EPUB files and shows them as pages. For a book that is read to you, see [Audiobooks](playing.md#audiobooks).

## Open a book

1. Open the torrent the book is in. Your torrents are under **files**.
2. In its list of files, press the book, or **read** at the end of its row.

A book opens when all of it is here. Until then a card says how much has arrived and from whom. Press **go on browsing** to do something else: a message with **read** comes when the book is here. Without the bridge, Mote fetches a book again each time the page was closed.

For now a book opens from its torrent's list only. It has no section of its own, no cover and no details, and search finds it by its torrent and file name.

## Turn the pages

- **Touch or mouse**: press the right side for the next page, the left side for the one before, and the middle for the controls. A swipe and the wheel turn too.
- **Keyboard**: the keys are in the table under [Keyboard shortcuts](playing.md#keyboard-shortcuts).
- **A [remote](remotes.md) or a TV's arrows**: left and right turn. Up, or ok, shows the controls; back puts them away, and then closes the book.

A book that is read from right to left turns the other way: its left side is next.

The controls show the title, the chapter and how far you are, with **previous chapter** and **next chapter**. **about this file** there says what the file is called, what the book says of itself and what Mote left out of it.

A wide window shows two pages side by side. Mote chooses the size of the letters from the window.

## Your place

Mote keeps the place while you read, and the book opens there again. The place is a word, not a page number, so it stays right when the window or the size of the letters is another one.

- **With the bridge**, your place is part of the library the bridge keeps, so other browsers on the same bridge open the book where you were. Each browser has its own place: one that has none yet opens where the other was, and says so with **start at the beginning**. A browser that cannot store anything, as some private windows, keeps your place only until the page closes and does not send it to the bridge.
- **Another copy**: when a book in another torrent has the same words, Mote offers the place you had there. **use them** takes it, **start fresh** does not ask again.
- **Finished**: a book is finished when you turn to its last page. Turn once more for **not finished**, or for **mark finished** later on.
- The place goes into a [library file](files.md#back-up-your-library) with **progress and watched**.

A book that is only pictures has no words, so its place is not kept.

## What Mote leaves out

A book is a small website in a file. Mote shows its words, pictures, tables and drawings, and nothing else:

- programs in the book are not run, and nothing in it can reach the internet. A picture it wants from there is left out, with **not shown** in its place;
- the book's own fonts, colors and layout are not used;
- sound, video and fields to fill in are not shown;
- a link to a website asks first, and shows the address;
- lines set from top to bottom, as in some Japanese books, are shown level.

## When a book does not open

| The card says | What it means |
| --- | --- |
| This book is locked by its seller. | The file is protected. Mote does not open locked books and does not unlock them. The shop's own program can read it. |
| Mote cannot read this kind of book yet. | Mote reads EPUB, not Kindle files (`.mobi`, `.azw`, `.azw3`), FictionBook (`.fb2`) or comics (`.cbz`). **save a copy** and open it with another program. |
| This book is made of fixed pages. | Each page was drawn for one size. **open it so** shows its words and pictures one after the other. |
| This file is not a whole book. | A part is missing in the file. If it is one chapter, **read the rest** opens the others. |
| This book is too large to open here. | Mote opens books up to 1 GB. |
| This book did not open last time. | The page closed while the book was opening. **try again**, or **show the file**. |

> [!NOTE]
> Reading has been run in headless Chrome only, with made-up books, at the sizes of a phone, a tablet, a computer and a TV. It has never been run in Firefox or Safari, on a real phone or TV, with a screen reader, or between two real browsers on one bridge.
