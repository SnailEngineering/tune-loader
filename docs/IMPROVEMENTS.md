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
| R21 | No way to change whose card it is                            | to do  |
| R22 | A kid's name, picture, color and folders couldn't be changed | to do  |
| R33 | Failures didn't name the songs, and the log was hard to find | done   |

## Kid screens

| ID  | Finding                                                     | Status |
| --- | ----------------------------------------------------------- | ------ |
| R15 | Small windows wasted space and hid menus                    | to do  |
| R16 | Back lost your place, and keyboard use was weak             | to do  |
| R17 | Easy to take the card out with changes not loaded           | to do  |
| R19 | Progress stood still during long downloads                  | to do  |
| R20 | White text was hard to read on most kid colors              | to do  |
| R23 | Some symbols were unclear or invisible in the dark          | to do  |
| R25 | Search didn't work offline                                  | to do  |
| R31 | A failed playlist rename still showed the new name          | to do  |
| R34 | Awkward wording ("1 songs", "0.0 GB") and cramped spacing   | to do  |
| R35 | Small buttons, no PIN countdown, noisy screen reader output | to do  |
| R38 | No quick jump in long lists                                 | to do  |

## Docs

| ID  | Finding                                             | Status |
| --- | --------------------------------------------------- | ------ |
| R32 | README said kids can pick single songs              | done   |
| R37 | Docs said long MP3 books without chapters are split | to do  |

## Deferred: needs real hardware

- **R28: the question about quitting during a load still needs a try on Windows and Linux.** There,
  start a load and close the window, then choose each button. Also shut the computer down and log
  out during a load: neither should wait on the question.
- **R24: ejecting may switch off a USB card reader on Linux.** Eject also powers off the whole USB
  device. Test on a Raspberry Pi: eject a card, then put another in the same reader without
  unplugging it. If the second card isn't noticed, only unmount for readers. Repeat with a built-in slot.
- **R29: the card's list is rewritten twice per song.** Test on a real card with about 3,000 songs:
  time loading 20 songs, and compare with an almost empty card. If it matters, write a small journal
  file per song and the full list per album, keeping recovery after a pulled card as good as today.
- **R11: signing a Plex kid in again has only been tried against a stand-in.** It needs a real try
  with plex.tv: a kid with a Home PIN and one without, and once after the grown-up's own Plex
  sign-in has run out.

## Needs the owner

- Should kids be able to put a single song on a card, without a playlist? (R32)
- Should there be settings for bitrate, player type and preview volume? They only exist in the settings file.
- Should long MP3 audiobooks without chapters be split? It means converting them, and changing books
  already on cards. (R37)
