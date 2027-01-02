# Reading ebooks

Mote opens EPUB files and shows them as pages, and plain text and one-file HTML pages that you [add to books](#text-and-html-files). For how a book that is read to you plays, see [Audiobooks](playing.md#audiobooks).

## A book in your library

The section **books** holds what you read and what you hear. A tile has a small mark for each: an open page for a book to read, headphones for a recording. **to read** and **to listen** above the tiles show only one kind.

A book's page has a row for each form it has here:

- **read** opens the book where you stopped. The row says the chapter, how far you are, about how long the rest takes and when you last read.
- **listen** plays the recording, as [Audiobooks](playing.md#audiobooks) says.
- **other files** lists the same book in other formats and copies. **read this one** opens one of them, **save a copy** gives you the file.

With both forms, a line over the whole book shows how far you have read and how far you have heard. The two places are kept apart: reading on does not move the recording. [Read and listen](#read-and-listen) says how to go from one to the other. **continue** goes on in the form you used last. **mark finished** is for the whole book: it marks the form that is not finished yet and leaves the other. Once both are, the button says **mark unfinished**. **undo** in the message puts your places back.

### One book or two

Mote joins a recording and a book to read when they are alone together in a folder, or have the same title and author. It never joins two that are known to be in different languages. When the titles are only nearly the same, **needs a look** shows the two with **they are one book** and **keep them apart**. You can also part them under **edit**, and what you had called the book before is there again, and join two languages by hand; the page then says that their places stay apart.

### Title, author and cover

These come from the file itself, then from its name. The page also shows what the file says of its publisher, its language and its ISBN. A `metadata.opf` beside a book is not used when the files next to it are known to be in different languages. What a file does not say is [looked up](library.md#details-looked-up-online) by title and author; the ISBN is sent nowhere. **edit** puts right what is wrong.

A library from before this version is looked through once for books. Nothing is fetched for that, and your audiobooks stay as they were. When your library fills about three quarters of the browser's storage, the list of ebooks is no longer kept there but made anew at each visit: the room is for your places, edits and playlists. Where the browser also keeps no file lists between visits (some private windows), those ebooks cannot be listed after a reload: **books** says how many, and opening the torrent under **files** shows them again until the next reload.

### A book in a linked library

**read** on a book of a [linked library](devices.md) first adds its torrent to yours, then opens it. Someone who may not add torrents here cannot open it.

## Text and HTML files

A `.txt`, `.html` or `.htm` file is never a book by itself: a readme or a release note stays a file. To read one as a book, open its torrent under **files** and press **add to books** in its row. The row then has **read**, and the book is under **books** with the title from the file's name. To change the title or author, or to undo it, press **edit** on the book's page; **reset** there makes it a file again.

- In a text file a blank line ends a paragraph. A text file has no list of chapters.
- The encoding is read from the file: UTF-8, UTF-16 when the file begins with its mark, else Windows-1252. A text in another encoding shows wrong letters.
- In an HTML file the headings are the chapters. It is shown by the same rules as a chapter of an EPUB ([What Mote leaves out](#what-mote-leaves-out)): nothing is fetched, no program runs, and pictures and style sheets that lie beside it are not shown.
- A file over 8 MB, or one with zero bytes or other signs that it is no text, is not opened. Neither is an HTML file with more than 200,000 elements.

Places, bookmarks, highlights, search and [read and listen](#read-and-listen) work as for an EPUB.

## Open a book

1. Under **books**, press the book.
2. Press **read**.

A book also opens from its torrent's list of files, under **files**.

A book opens when all of it is here. Until then a card says how much has arrived and from whom. Press **go on browsing** to do something else: a message with **read** comes when the book is here. Without the bridge, Mote keeps the books you open in this browser, so that one opens again without peers. With the bridge nothing is kept this way: the bridge has its own disk.

### Books kept in this browser

Without the bridge, an ebook you have opened in the reader stays in this browser: books only, never another file, up to 64 MB and 200 books in all. When there is no room, the book you opened longest ago goes first. A book larger than 64 MB is not kept, and the page says so. Where the browser refuses the room or clears it, the book is fetched again.

Under **settings**, **reading**, **books kept in this browser** says how much is kept; **remove** takes one book away and **remove all** takes all. Removing the torrent removes its book. A kept book is never synced, never in a library file, and never told to a plugin or a linked Mote.

## Turn the pages

- **Touch or mouse**: press the right side for the next page, the left side for the one before, and the middle for the controls. A swipe and the wheel turn too. A mouse resting at the top or the foot brings the controls, and they go when it leaves.
- **Keyboard**: the keys are in the table under [Keyboard shortcuts](playing.md#keyboard-shortcuts).
- **A [remote](remotes.md) or a TV's arrows**: left and right turn. Up, or ok, shows the controls; back puts away what is open, then the controls, and then closes the book. What a phone as the remote shows while you read is under [Remotes](remotes.md#while-a-book-is-open).

A book that is read from right to left turns the other way: its left side is next.

The controls show the title, the chapter, the time left and how far you are, with a ribbon for a [bookmark](#bookmarks-highlights-and-notes), **contents**, **search**, **type**, **previous chapter** and **next chapter**. Under **⋯** are **full screen** (where the browser has it) and **about this file**, which says what the file is called, what the book says of itself and what Mote left out of it.

## Type and paper

Press **type** to change how the page looks. The page changes behind the panel at once, and the words you were reading stay on it.

| Row | Choices |
| --- | --- |
| **size** | eight steps, from 15 to 30 px |
| **letters** | **serif**, **sans** or **clear** (wider, more open). Each uses a font your device already has; nothing is fetched. **book's own**, where the book brings fonts: see [The book's own layout](#the-books-own-layout) |
| **paper** | **paper**, **sepia**, **dark** or **black**. A book first opens on **dark** |
| **lines** | **close**, **normal** or **open** |
| **margins** | **narrow**, **normal** or **wide** |
| **columns** | **one** or **two**, only in a wide window (1100 px or more, wider than high) |
| **turning** | **pages**, or **one long page**: the chapter scrolls |
| **even edges** | both edges straight, with words broken at the end of a line |
| **the book's own layout** | the page as the book sets it, for this book alone |

**even edges** is on by itself only where a line holds about 45 letters and the browser can break words in the book's language. Where it cannot, or the book does not say its language, the switch is off and says why. Which languages a browser can break differs from one browser to the next.

These choices are kept in this browser, for every book; **the book's own layout** is kept for each book by itself. **back to Mote's choice** returns them all.

In **one long page**, the wheel or a finger scrolls the chapter. At its end, scroll once more with the wheel, or press the right side, to go on to the next chapter.

## The book's own layout

Mote sets every book in its own type. For verse, a textbook, or anything else whose layout says something, press **type** and turn on **the book's own layout**. The page then has the book's indents, alignment, spacing, tables, and the sizes of its headings and pictures. Two things stay yours: the size of the letters, which the book's own sizes follow, and **even edges**, which decides whether text the book sets straight on both sides is.

- **Colors** of the book are shown on the light **paper** only, and only where they can be read. On **sepia**, **dark** and **black** the colors stay Mote's.
- **The book's fonts** are a choice of their own: **book's own** under **letters**. It is there when the book brings fonts Mote can use. A book without them is shown in **serif**. Mote uses at most 16 fonts of a book, up to 4 MB each and 16 MB together, and no scrambled ones.
- **Moving pictures** stand still on their first frame while the layout is on.
- **A layout that hides the book's words** is turned off again, and the page says so.

Mote reads the book's style sheets, keeps what it knows, and writes its own from that. Left out are: anything from the internet, pictures behind the words, parts that move or stay in one place over the page, and lines set from top to bottom. Very large style sheets are used in part or not at all. So a page can differ from what another program shows.

The switch is kept in this browser for the last 16 books or more that you turned it on for. It is not sent to your bridge and not part of a library file. Your place in the book is the same with it on or off.

## Contents, the whole book, the way back

- **contents** has three lists: **contents**, **bookmarks** and **highlights**. The first lists the chapters with the time each takes to read. The one you are in says **you are here**. A book without a list gets one from its headings; with neither, the panel says so.
- The line in the controls is the whole book, with a tick where each chapter begins. Drag it: it says the chapter and how far that is, and the page moves only when you let go.
- After a jump (the contents, the line, a link, the next chapter) the foot of the page offers **‹ back to** where you were, and a hollow dot marks it on the line. The offer stays until you press it or turn three pages. `Backspace` goes back further, through the last eight places; the newest three are still there when you open the book again.

A jump becomes your place in the book only after you turn a page there, or stay 20 seconds.

## Bookmarks, highlights and notes

- **A bookmark**: press the ribbon in the controls, or `B`. A small ribbon hangs from the top of the page. Press again to take it off. If more than one stands on the page, all of them go, and the message has **undo**.
- **A highlight**: choose words in the book, with the mouse or by holding a finger on them. A small bar offers **highlight**, **note**, **copy** and **search**. Press a highlight for **note** and **remove**.
- **A note**: **note** marks the words and opens a card to write in, up to 4,000 letters. What you wrote is kept however you close the card: **save**, `Esc`, or a press outside. **remove the highlight** takes both away.

**contents** lists them under **bookmarks** and **highlights**, in the order of the book. The book's page in Mote shows the newest three under **your marks**, and **all of them** lists the rest; you can read them there without the book's file. A press on one opens the book at that place, and **‹ back to** returns to where you were.

- Marks belong to your library. With the bridge, every browser on it has them, and one you remove is gone in all of them. If a note was changed in another browser while you wrote in it, neither text is lost: **save** first shows you both in the card, and if you close the card or the page instead, the note holds both. A line, **From another device or tab**, stands above what was written there. What both share stands once. What is too long for one note goes into another one on the same words.
- A mark is shown once it is stored. When this browser cannot store it, Mote says **This mark could not be saved.** and leaves it out. A note you wrote then waits in this browser, also over a reload. The list of highlights says **not stored yet** beside it, and a press opens it. Where the browser lets Mote keep nothing at all, the note lasts only until you close or reload Mote; the message says so and has **copy the note**. Mote stores it by itself once there is room, or when you open the book again. It is not on your other devices until then.
- A book has room for at most 1,000 marks, and fewer with long notes. When it is full, Mote says so: remove one to add one.
- **save as a text file**, on the book's page and under the lists, writes the book's marks into a Markdown file (`The Salt Road - marks.md`), by chapter, with your notes. In the reader, **⋯** has **save my marks as a text file**. Nothing in such a file loads anything from the web.
- **clear them**, on the book's page, removes all marks of the book at once. Mote asks first, says how many there are and offers the text file. They go on your other devices too. A new mark made there that has not arrived yet stays; a note added there to a cleared mark goes with it. A mark that arrives while Mote asks stays, and Mote says so. Your place, **finished** and the pairing with a recording stay on every device. Mote can take away up to 1,000 marks of one book like this. Past that it says before you clear that what has not arrived from your other devices goes too. There is no undo.
- Mote remembers for 180 days that a mark was removed. A device that was offline for longer may bring it back.
- When you remove a torrent, the marks in its books stay, and are there again when you add the book again. Mote asks first and says how many there are. Tick **remove them too** to remove them on all your devices, with your place in the book, also marks made there that have not arrived yet. Under **settings**, **reading**, Mote says for how many books that are no longer in your library it keeps marks, with **save them as text files** and **clear them**.
- In a [library file](files.md#back-up-your-library) they are a part of their own.

A page without words, such as a picture, has no bookmark. In an older browser, where the page cannot hear the book, words cannot be chosen.

## Search in the book

Press **search**, or `/` or `Ctrl+F`, and type. The hits stand under the chapters they are in, each with its line. A line above says how many places there are: "17 places · nothing you type here leaves this device".

- Capital letters and accents make no difference: `eleonore` finds `Éléonore`.
- Whole words come first. Hits inside longer words follow, under **inside other words**.
- Words that stand together are found together, not across two paragraphs.
- At most 500 places are listed. Then it says **and more: add a word to narrow it.**
- A note of yours that holds the words is listed too, as **your note**.

Press a hit to go there. Every hit is marked on the page, the chosen one more strongly, and the foot of the page offers **‹ back to** where you were before. `Enter` goes to the next hit and `Shift+Enter` to the one before. `Esc` or a turn of the page takes the marks away. In an older browser the page opens at the hit and nothing is marked.

The first search in a large book says **Reading the book for the first search…**. The search reads the book's own words on this device. Nothing you type is stored or sent, and it is gone when you close the book. The search at the top of Mote does not look inside books.

## Notes, links, pictures and tables

- **Notes**: press a note's mark, and a card shows the note, as "note 1", while your page stays where it is. **go to the notes** takes you to it. A press outside the card closes it. A long note scrolls inside the card. Mote knows a note by what the book says of it, or by a small raised or bracketed number or a sign such as `*` that leads to a short passage. A mark it does not know is an ordinary link.
- **Links inside the book** are jumps, with the way back.
- **Links to a website** ask first: "Open example.org in your browser?", with the whole address, **open**, **copy the address** and **no**. Nothing is fetched before you press **open**, and a phone used as a remote cannot answer.
- **Links Mote does not open**: to Mote itself, to this computer, or into your home network (`localhost`, private addresses, names ending in `.local` or without a dot, and any address written as IPv6). It says so in one line. Mote judges by the address as written: it cannot tell where a public name leads.
- **Pictures**: press one, and it is shown alone. The wheel, two fingers, or `+` and `-` look closer; drag to move; a press, `Esc` or back closes it. On a page that is nearly all picture, the sides still turn the page and the middle opens it. Very small pictures do not open.
- **Wide tables** scroll sideways inside their own box, with a faded edge where more lies: swipe on the table, use a touchpad, hold `Shift` while you turn the wheel, or drag its scroll bar. The page does not move with it.

## The line at the foot, and time left

At the foot of the page stands the chapter, and beside it **time left in the chapter**. Press it for the next form: **time left in the book**, **page of the print** (only when the book names its printed pages), **how far (%)**, nothing.

The time comes from how fast you turn pages in this browser. It says "about" until ten pages were read; before that Mote reckons 250 words a minute. A page turned after less than 5 seconds or more than 5 minutes does not count.

## Settings for reading

**settings**, then **reading**:

- **at the foot of the page**: the form of the line.
- **pages slide when they turn**: off, the next page is simply there. It also does not slide while your device asks for less motion.
- **a press on either side turns forward**: for reading with one hand. Go back with a swipe or the left arrow.
- **keep the screen awake while a book is open**: for ten minutes after the last page you turned, where the browser can.
- **offer the place from the other form**: when you open a book you heard further than you read. See [Read and listen](#read-and-listen).
- **offer a newer place from another device**: see [Your place](#your-place).

## Read and listen

When a book has both forms, you can read on where you heard, and hear on where you read:

- **listen from here**, among the controls of an open book (**listen** in a narrow window), goes from the page to the recording. The book closes and the recording plays.
- **read** in the dock goes from the recording to the page. The recording pauses.
- On the book's page, **read from where you heard** and **listen from where you read** do the same. Open the book once before; Mote counts its words then.
- When you open a book you heard further than you read, Mote offers **read from there** or **stay here**. Where another device has a newer place too, they are offered one after the other, the newer first.

The two places stay apart: a switch never writes one from the other. What you left is one press away: **back to** in the dock, **back to where you last read** or the foot of the page in the book. The place you heard changes only once the recording plays on from the new one. **back to** stays until you have listened for ten minutes in all, also when you close Mote in between, or until the recording was heard on elsewhere; after several switches it leads to the first place you left. A recording you had finished offers **back to finished**.

**What Mote can tell.** It pairs the chapters by their names, numbers, order and lengths. It does not listen to the recording, and nothing is sent anywhere. Inside a chapter it reckons the place from the lengths, so it is never exact, and each time a card says how sure it is:

- **about here**: most likely in the lines marked at their side. A switch aims a little before the place.
- **by chapter**: only the chapter is known, and you get its start. Also where the lengths leave a doubt about the chapters around it.

- **in this paragraph**: only between two places you showed it, less than two minutes apart. The paragraph is tinted; from places you showed Mote never claims the sentence.
- **at the same sentence**: only where the book itself says which words are spoken when, see below. The sentence is tinted.

A page that is not read aloud, such as the title page, says so and offers the next part that is.

The marked lines are where the place lay 9 times in 10, measured at the ends of chapters of public-domain recordings. In the middle of a chapter of 20 minutes that is 30 seconds to either side when one person reads, and more than a minute when several do. The worst miss was 19 minutes, about 11 pages, in a recording by several readers with more than five hours between two known points. A bought audiobook may behave differently.

**With the pages open.** The card of **listen from here** can also leave the book open while the recording plays:

- **listen, and the pages turn**: offered only where the lines the place lies in take less than a page. Each page turns once the middle of them has passed it, so it can turn a little early or late.
- **listen, and the page stays**: everywhere else.

A bar at the foot has pause, 30 seconds back and on (in a wide window), the speed, how sure Mote is, and what the page does. When the span grows to a page or more, as in the middle of a long chapter, the page stays and the bar says so; the pages turn again where the span is small enough. A small window, large letters or several readers make that rarer. When a chapter begins and your page is still before it, the bar offers **turn to it**.

When the recording cannot be played, the bar says so, with **try again**. No page turns by itself while a card about the open page stands.

Turn a page yourself and the pages stop following; the sound goes on. **follow again** brings you to where it is. The **×** closes the bar and the recording plays on. A page that turned by itself is not a page you read: your place stays where you left it until you turn one yourself, and the foot of the page then leads back. The bar also comes when you open a book whose recording is playing.

**When Mote asks.** Before the first switch it may ask whether the two go together, but only when it has a doubt: the numbers and the lengths disagree, only a part could be paired, or there are too few chapters or names to tell. A language that is not stated is no doubt by itself when the chapters agree. Answer **yes, the same words**, **the same book, but shortened or another edition** or **keep them apart**. **answer** and **they do go together** on the book's page ask again.

**A book with its own timing.** Some EPUBs say themselves which words are spoken when (media overlays; there are tools that make such a book from an audiobook). Mote reads that when you open the book. It uses it for your recording only when every chapter it paired is as long in both, within a second, or two seconds an hour for a long one and never more than three, and when there are at least four such chapters. Credits in a file of their own do no harm; credits spoken inside the first chapter do. With fewer chapters, or a recording in one piece, the same length proves little: show Mote two places first, apart from each other and not near an end, each pressed as its first word is spoken. Then **listen from here** starts with the marked sentence, and **listen, and the text follows** tints the sentence being spoken. Else the book is treated like any other. Mote never plays or looks for the sound inside an EPUB.

**When it does not work.** Two languages that are both known always stay apart. A recording in one piece without chapters gives Mote nothing to go by until you show it a place. A shortened recording, or another book's, is not paired unless you say so.

**This is the place.** You can show Mote where the two meet, and around there it is surer from then on:

- In the book, select the words you heard and choose **this is the place** beside **highlight**. It is there while the recording plays, and for ten minutes after you came over from it. It takes the first of the words.
- In the dock's full screen, **this is the place** ties the second that plays to the page you last read. For a recording in one piece this is the only way to begin: **show a place** on the book's page opens it there.

One place helps most in its own chapter, or anywhere in a recording in one piece. A place that does not fit the chapters or the other places is kept but left out, and Mote says so; two that agree with each other count even against the chapters. A place shown again close by replaces the older one. Mote keeps 200 places for a recording, then the oldest goes. They go to your other browsers with your place in the book. **check** lists them, also those from another device, each with **forget**. They are not used when you answered that one of the two is shortened or another edition, and there are none between two languages.

In an invented chapter of 80 minutes, read at a pace that wanders, Mote was within 50 seconds 9 times in 10; with one place in the middle within 34, with two within 28, with five within 19. Real recordings may differ.

**check** on the book's page lists what goes with what, and what has no partner. **change** beside a row chooses another partner, and the other chapters follow. **take back my changes** and **keep them apart** stand below. About a dozen changes fit; Mote says so when there is no more room.

## Your place

Mote keeps the place while you read, and the book opens there again. The place is a word, not a page number, so it stays right when the window or the size of the letters is another one.

- **With the bridge**, your place is part of the library the bridge keeps, so other browsers on the same bridge open the book where you were. Each browser has its own place: one that has none yet opens where the other was, and says so with **start at the beginning**. A browser that cannot store anything, as some private windows, keeps your place only until the page closes and does not send it to the bridge.
- **On another device you went further**, or went back: when another browser has a newer place in the book you have open, one line says which chapter and when, with **go to** and **stay here**. Nothing moves until you press. Each place is offered once, never while a page turns, and **‹ back to** returns. The book's page shows both places when they are more than a page apart.
- **Another copy**: when a book in another torrent has the same words, Mote offers the place you had there. **use them** takes it, **start fresh** does not ask again.
- **Finished**: a book is finished when you turn to its last page. Turn once more for **not finished**, or for **mark finished** later on.
- The place goes into a [library file](files.md#back-up-your-library) with **progress and watched**.

A book that is only pictures has no words, so its place is not kept.

### Send a place to somebody

To send somebody the page you are on, press **share** on the book's page, or **Share link** on the book's file, and keep **Start at your place** ticked. **Open the book** makes the link open the reader at once. On the page of a book that also has a recording, the box is not ticked at first. A finished book has no place to send.

The link says which torrent, which file and how many characters come before your place, and stays short. It carries no bookmarks, highlights or notes. The other person's Mote opens the book there without counting it as their reading: their own place, **finished** and marks stay as they were, and **‹ back to** returns to their place. Once they turn a page from the link's page, that becomes their place, and the old one stays a way back. A place past the end of their copy opens the last page.

A link without a place opens as before. An older Mote ignores the place.

## What Mote leaves out

A book is a small website in a file. Mote shows its words, pictures, tables and drawings, and nothing else:

- programs in the book are not run, and nothing in it can reach the internet. A picture it wants from there is left out, with **not shown** in its place;
- the book's own fonts, colors and layout are used only when you ask for them (see [The book's own layout](#the-books-own-layout));
- sound, video and fields to fill in are not shown;
- a link to a website asks first, and shows the address (see [Notes, links, pictures and tables](#notes-links-pictures-and-tables));
- lines set from top to bottom, as in some Japanese books, are shown level.

## When a book does not open

| The card says | What it means |
| --- | --- |
| This book is locked by its seller. | The file is protected. Mote does not open locked books and does not unlock them. The shop's own program can read it. |
| Mote cannot read this kind of book yet. | Mote reads EPUB, plain text and HTML, not Kindle files (`.mobi`, `.azw`, `.azw3`), FictionBook (`.fb2`) or comics (`.cbz`). **save a copy** and open it with another program. |
| This book is made of fixed pages. | Each page was drawn for one size. **open it so** shows its words and pictures one after the other. |
| This file is not a whole book. | A part is missing in the file. If it is one chapter, **read the rest** opens the others. |
| This file is not a book. | A `.txt` or `.html` file filed as a book is not text, or holds no words. |
| This book is too large to open here. | Mote opens books up to 1 GB, and text and HTML files up to 8 MB. |
| This book did not open last time. | The page closed while the book was opening. **try again**, or **the book's page**. |

> [!NOTE]
> Reading has been run in headless Chrome only, with made-up books, at the sizes of a phone, a tablet, a computer and a TV. Bookmarks, highlights and notes have been run with a mouse and with touch events made by a program, not with a finger beside a phone's own menu for chosen text. It has never been run in Firefox or Safari, on a real phone or TV, with a screen reader, or between two real browsers on one bridge. Full screen and keeping the screen awake have not been watched on a real screen.
