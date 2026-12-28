# Improvements

Findings from a full review of the app, and where each one stands.
**done**: fixed. **to do**: planned. **deferred**: needs real hardware first. **needs owner**: a decision, not a bug.

## Protect data

| ID  | Finding                                                          | Status |
| --- | ---------------------------------------------------------------- | ------ |
| R1  | A drive holding the music library could be claimed as a card     | done   |
| R7  | A card with a newer or damaged list was treated as new           | done   |
| R10 | Long names split albums across folders and could overwrite songs | done   |
| R30 | A full computer disk could fail a good load                      | done   |

## Loaded means loaded

| ID  | Finding                                                        | Status |
| --- | -------------------------------------------------------------- | ------ |
| R2  | A half-loaded album looked finished                            | done   |
| R3  | Songs added to a playlist later never reached the card         | done   |
| R9  | One song without an album failed the whole load                | done   |
| R13 | Songs couldn't be taken off while the server was down          | done   |
| R26 | A song with a wrong length on the server could never be loaded | done   |
| R27 | A playlist deleted on the server lost its file on the card     | done   |
| R39 | A bad card could lose songs without anyone noticing            | done   |

## No getting stuck

| ID  | Finding                                                      | Status |
| --- | ------------------------------------------------------------ | ------ |
| R4  | On a Mac, closing and reopening the window broke the app     | done   |
| R5  | "Just look around" ignored a card put in later               | done   |
| R6  | An unusable drive blocked the whole app                      | done   |
| R8  | A silent server left loading stuck                           | done   |
| R12 | A failing card was retried without end                       | done   |
| R28 | Sleep or closing the window could interrupt a load           | done   |
| R36 | Dead ends when a card can't be read or a kid isn't signed in | done   |

## Grown-ups

| ID  | Finding                                                      | Status |
| --- | ------------------------------------------------------------ | ------ |
| R11 | No way to sign a Jellyfin or Plex kid in again               | done   |
| R14 | Remove buttons acted without asking                          | done   |
| R18 | Misleading error for an address without `http://`            | done   |
| R21 | No way to change whose card it is                            | done   |
| R22 | A kid's name, picture, color and folders couldn't be changed | done   |
| R33 | Failures didn't name the songs, and the log was hard to find | done   |

## Kid screens

| ID  | Finding                                                      | Status |
| --- | ------------------------------------------------------------ | ------ |
| R15 | Small windows wasted space and hid menus                     | done   |
| R16 | Back lost your place, and keyboard use was weak              | done   |
| R17 | Easy to take the card out with changes not loaded            | done   |
| R19 | Progress stood still during long downloads                   | done   |
| R20 | White text was hard to read on most kid colors               | done   |
| R23 | Some symbols were unclear or invisible in the dark           | done   |
| R25 | Search didn't work offline                                   | done   |
| R31 | A failed playlist rename still showed the new name           | done   |
| R34 | Awkward wording ("1 songs", "0.0 GB") and cramped spacing    | done   |
| R35 | Small buttons, no PIN countdown, noisy screen reader output  | done   |
| R38 | No quick jump in long lists                                  | done   |
| R40 | A player's storage and its card had to be ejected one by one | done   |

## Docs

| ID  | Finding                                             | Status |
| --- | --------------------------------------------------- | ------ |
| R32 | README said kids can pick single songs              | done   |
| R37 | Docs said long MP3 books without chapters are split | done   |

## Deferred: needs real hardware

- **R28: the question about quitting during a load still needs a try on Windows and Linux.** There,
  start a load and close the window, then choose each button. Also shut the computer down and log
  out during a load: neither should wait on the question.
- **R24: ejecting may switch off a USB card reader on Linux.** Eject also powers off the whole USB
  device. Test on a Raspberry Pi: eject a card, then put another in the same reader without
  unplugging it. If the second card isn't noticed, only unmount for readers. Repeat with a built-in slot.
  Also take out a player's storage and card together (R40).
- **R39: reading songs back is untested on Linux, and not done on Windows.** On Linux, load an album
  and see that the log has no "could not close the card" and the screen stays on the load. Windows
  needs a way to read past its memory without administrator rights.
- **R29: the card's list is rewritten twice per song.** Test on a real card with about 3,000 songs:
  time loading 20 songs, and compare with an almost empty card. If it matters, write a small journal
  file per song and the full list per album, keeping recovery after a pulled card as good as today.
- **R11: signing a Plex kid in again has only been tried against a stand-in.** It needs a real try
  with plex.tv: a kid with a Home PIN and one without, and once after the grown-up's own Plex
  sign-in has run out.

- **N12: notifications have only been tried in tests, which never show one.** Load a card with another
  app in front, on a Mac (installed app), Windows and the Pi: is there a notification, and does the
  icon show progress? The Mac app isn't signed, so there it may only bounce in the Dock.
- **N11: pull a real card while it says "Getting ready…"**, and put it back: loading should carry on.
- **N21: two kids as the same Plex person has not been tried with plex.tv.** Add both, then check
  that the first can still load music. If not, refuse it as for Jellyfin.
- **N19: follow the forgotten-PIN steps once on Windows and on the Pi** (docs/INSTALL.md).
- **N4: on the Pi with a big folder on a network drive, leave the app open for half an hour.** Does
  browsing stay smooth while it looks for new music? Then pull the network cable, and put it back.
- **N24: on a Pi or Linux with a desktop keyring, sign a kid in, start once with the keyring locked or
  missing, then again with it.** The kid should be signed in again without typing anything.
- **N15: on the Pi with a few thousand songs on a card, does My card open and answer as quickly as
  before?**

## Needs the owner

All decided on 2026-12-24:

- Kids can put a single song on a card, without a playlist (R32): done.
- Settings has a page of its own, with player type, sound quality, listening volume and length, and
  the largest card: done.
- Long MP3 audiobooks without chapters stay in one piece (R37). Give them chapters in Audiobookshelf.

## Second review

Findings from a fresh look on 2026-12-28, worked through in this order.

### Picking and space

| ID  | Finding                                                            | Status |
| --- | ------------------------------------------------------------------ | ------ |
| N1  | "That won't fit" could appear off screen                           | done   |
| N2  | The space shown ignored the room the app keeps back                | done   |
| N3  | No sign that a pick was being checked                              | done   |
| N5  | Albums could be picked from their tile only in search              | done   |
| N6  | Looking around didn't say why nothing can be picked                | done   |
| N46 | Back scrolled away on a long page; My card is now by the room left | done   |
| N16 | Free space was hidden in small windows                             | done   |
| N28 | "That won't fit" went away when another pick went on               | done   |

### Loading

| ID  | Finding                                                   | Status |
| --- | --------------------------------------------------------- | ------ |
| N10 | A stopped or failed load didn't say what was taken off    | done   |
| N11 | A card pulled during "Getting ready" gave a generic error | done   |
| N12 | A long load ended silently                                | done   |
| N13 | Some errors had no words of their own                     | done   |
| N14 | The progress bar had no name for screen readers           | done   |
| N27 | Opening the window just as it closed could fail           | done   |
| N29 | A file that couldn't be checked counted as taken off      | done   |
| N30 | Songs loaded before a pull could go uncounted             | done   |

### Grown-ups and PIN

| ID  | Finding                                                              | Status |
| --- | -------------------------------------------------------------------- | ------ |
| N17 | Grown-ups stayed unlocked after adding a kid                         | done   |
| N18 | When the unlock ran out, actions just failed                         | done   |
| N19 | No documented way back from a forgotten PIN                          | done   |
| N20 | Nothing suggested setting a PIN                                      | done   |
| N21 | Two kids could be given the same account                             | done   |
| N22 | The update notice showed only inside Grown-ups                       | done   |
| N31 | The first kid's account warning could vanish                         | done   |
| N32 | A wrong first music source couldn't be put right before adding a kid | done   |
| N33 | A slow answer could bring Grown-ups up over a kid's music            | done   |
| N34 | The update notice touched the buttons below it                       | done   |

### Fresh music and playing

| ID  | Finding                                                              | Status |
| --- | -------------------------------------------------------------------- | ------ |
| N4  | New music never showed up while the app was open, and no "Try again" | done   |
| N7  | Playlists couldn't be opened offline or retried                      | done   |
| N8  | A preview that failed stayed failed                                  | done   |
| N9  | Long times showed as "183:20"                                        | done   |
| N26 | A changed audiobook wasn't noticed                                   | done   |
| N35 | Pausing a song before it started called it unplayable                | done   |
| N36 | A book with a new chapter in the middle loaded the wrong chapters    | done   |
| N37 | An album that was gone still opened from its saved copy              | done   |
| N38 | A changed book still mixed up chapters on cards from older versions  | done   |
| N39 | Half a chapter could stay on a card for good after a pull            | done   |
| N40 | Saved music from folders a kid may no longer see could still show    | done   |

Known limits of N26. A book loaded by an older version whose marks move while the number of chapters
stays the same still has to be taken off the card and put on again. A chapter written over in place
keeps its old file name. Marks that move without changing the number of chapters are only picked up by
the next load.

### Crashes, data and My card

| ID  | Finding                                                           | Status |
| --- | ----------------------------------------------------------------- | ------ |
| N23 | No way back from a crashed window                                 | done   |
| N24 | Unreadable files were treated as empty, then overwritten          | done   |
| N15 | My card didn't show what is big                                   | done   |
| N25 | Playlist ideas could make several with the same name              | done   |
| N41 | How a load ended could be lost if the window wasn't working       | done   |
| N42 | A broken settings file replaced its good backup                   | done   |
| N43 | Removing a kid could leave a sign-in behind that couldn't be read | done   |
| N44 | Files the disk failed to read just once could still be lost       | done   |
| N45 | On Windows and the Pi the tabs got a scrollbar in small windows   | done   |

### Needs owner

- **D1**: PIN checks for taking music off and claiming a card. The settings fields exist but do nothing.
- **D3**: a kiosk mode for a Raspberry Pi used only for this.
