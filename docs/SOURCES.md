# Sources: Jellyfin, Plex, folders and Audiobookshelf

Tune Loader launches with three music sources. A grown-up adds one or more; each kid uses one,
plus audiobooks from Audiobookshelf if you like.
This replaces the "Jellyfin only" assumption in `PLAN.md` (decisions 1, 2, 9 and 10).

## Decisions

1. **Many sources, one per kid.** `settings.sources` is a list; each kid's `account` names one.
   A card remembers which source each song came from, and a sync never touches songs from another.
2. **One interface.** The planner, sync engine, library cache and UI only see `ContentSource`
   (`src/main/sources/contentSource.ts`). Each kind of source is one folder under `src/main/`.
3. **Conversion.** Jellyfin converts on the server (at most 256 kbps). Plex and folders send the
   original file and Tune Loader converts it here with `ffmpeg` (up to 320 kbps). Plex's own
   transcoder is not used: its music endpoint is undocumented.
4. **Folders are read-only.** Tune Loader never writes, renames or deletes anything in a music
   folder. Playlists kids make are stored in the app's own data.
5. **A missing drive is "offline", never "empty".** An unplugged disk or unmounted share must not
   look like a library whose songs were all deleted.
6. **Old data still opens.** Settings and card manifests move from schema 1 to 2 when read.

## What each source does

|                  | Jellyfin            | Plex                                      | Folder                             |
| ---------------- | ------------------- | ----------------------------------------- | ---------------------------------- |
| Grown-up sets up | server address      | signs in at plex.tv, picks a server       | picks a folder (local or network)  |
| Each kid uses    | a Jellyfin username | a Plex Home user (with PIN if it has one) | all of it, or chosen top folders   |
| What a kid sees  | the server decides  | the server decides                        | the chosen folders                 |
| Library          | server API          | server API                                | tags, read once and then on change |
| Covers           | server              | server                                    | `cover.jpg` etc., or embedded art  |
| Playlists        | on the server       | on the server (smart ones are read-only)  | app data, plus read-only `.m3u`    |
| FLAC → MP3       | on the server       | `ffmpeg` here                             | `ffmpeg` here                      |

## Folder details

- **Network drives** are used through the computer: connect the share in Finder, Files or Explorer,
  then pick it (`/Volumes/…`, `/mnt/…`, `N:\` or `\\nas\music`). `smb://` addresses are refused with
  that advice.
- **Albums** are songs with the same album tag in the same folder; `CD1`/`Disc 2` folders are joined.
  Songs without tags use the file, album-folder and artist-folder names.
- **IDs** come from the path inside the music folder, so moving the whole library (or a drive that
  gets a new letter) keeps them if the folder is re-pointed. Renaming a song makes it a new song.
- **Rescans** only read files whose size or date changed. Symbolic links are not followed.

## Plex details

- Sign-in uses Plex's browser PIN flow; Tune Loader never sees the password.
- A kid's server token comes from switching to that Home user, then asking plex.tv for the servers
  that user can reach. The switch token itself does not work on the server.
- If the server's address changed, Tune Loader asks plex.tv again before saying it is offline.
- Downloads use Plex's own download permission. Adding a kid checks it and warns if it is off.

## Audiobookshelf details

- A kid can have audiobooks **as well as** their music (Grown-ups → **Add audiobooks**), or only
  audiobooks. Trouble with one never hides the other, but a card with both needs both to load.
- Each kid uses their own Audiobookshelf account, or brothers and sisters share one (every sign-in is
  separate, so nobody is signed out); the server decides which books they see. E-books
  and podcasts are left out.
- Sign-ins renew themselves. A kid who doesn't open the app for about 30 days has to be signed in
  again.
- A book becomes **one MP3 per chapter**. A single big file (`.m4b`) is cut at its chapter marks; MP3
  books are otherwise copied as they are, even a single long file without chapters; other formats
  without a chapter mark for more than an hour are split into pieces of about 30 minutes.
  Conversions are 128 kbps, which is plenty for speech.
- The place a kid stopped at lives on the player and is not sent back to Audiobookshelf.
- Tested with Audiobookshelf 3.0.1 (`npm run dev:audiobookshelf`).

## What goes on the card (Innioasis Y2)

The maker does not document what its firmware reads. These rules come from the source code and
release notes of the community firmware [Y2Player](https://github.com/SchulzCode/Y2Player); they
still need checking on a real player with the original firmware.

- **Songs** are MP3s with ID3v2.3 tags: `Music/<Artist>/<Album (Year)>/01 - Title.mp3`.
- **Audiobooks** go in `Audiobooks/<Author>/<Title>/01 - Chapter.mp3`. The firmware keeps that folder
  out of the music lists and treats each folder in it as one book.
- **Covers** are embedded in every song (500 px baseline JPEG, at most 150 KB) and also saved once
  per album as `folder.jpg`, which players use when they can't read the embedded one. Tune Loader
  never replaces a `folder.jpg` it did not write, and removes its own when the album comes off.
- **Missing covers** are fetched from the [Cover Art Archive](https://coverartarchive.org), only for
  albums tagged with a MusicBrainz ID. Nothing but that ID is sent.
- **Artist pictures** are not written: the firmware never reads them and shows album art instead.
- **Playlists** are `Playlists/<name>.m3u` with relative paths.

## ffmpeg

- Mac and Windows installers include it (`scripts/fetch-ffmpeg.mjs`, pinned by SHA-256).
- The `.deb` depends on the system package. The AppImage needs `ffmpeg` installed.
- It is a separate GPL program run as its own process; its licence ships next to it.
- Without it, MP3s still copy; songs that need converting are reported as not loaded.

## Steps

- [x] Source-neutral settings, manifest, IPC and services; Jellyfin unchanged
- [x] Converter (`ffmpeg`) and packaging
- [x] Folder source
- [x] Plex source
- [x] Setup screens
- [x] Tests: unit, folder end to end, Jellyfin and Plex servers in Docker
- [x] Audiobookshelf
- [x] Install guide, README and PLAN updates
