# Decisions

Quick reference for the answers recorded in `PLAN.md` §1 (all decided 2026-12-09). `PLAN.md` has the full reasoning.

| #   | Topic                 | Decision                                                                                                                            |
| --- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Jellyfin version      | Target latest 12.x (12.4). Minimum 12.0. Modern `Authorization: MediaBrowser` header only.                                          |
| 2   | Accounts              | One restricted Jellyfin user per kid. Card → profile → that kid's token.                                                            |
| 3   | Network               | Home LAN, HTTPS via internal nginx with trusted certs. All HTTP via Electron `net.fetch`. Discovery is a hint only.                 |
| 4   | Source formats        | Mix of MP3 and FLAC, tagged with MusicBrainz Picard. Use MBIDs for relinking.                                                       |
| 5   | Output format         | MP3 CBR 320k, 44.1 kHz, stereo. FLAC transcoded on server; MP3s copied as-is. Rationale: space and tag compatibility (not battery). |
| 6   | Player                | Innioasis Y2 (default preset). Hands-on check pending for filesystem, USB mode, sort order, VBR, art size, `.m3u` import.           |
| 7   | Connection            | microSD in card reader first; Y2 over USB-C if mass storage. MTP only if needed (Phase 7).                                          |
| 8   | Scope                 | Audio only. No video.                                                                                                               |
| 9   | Audiobooks            | Future, via Audiobookshelf. `ContentSource` abstraction from day one.                                                               |
| 10  | Visibility            | Jellyfin account restrictions only. No in-app hide lists.                                                                           |
| 11  | Profiles              | Two kids, both readers. Short labels + icons, search is a first-class tab.                                                         |
| 12  | Existing card content | Show everything on the card ("My music" + "Other stuff"). Sync only touches app-written files.                                      |
| 13  | Removing              | Kids may remove anything, no PIN (optional PIN gates off by default).                                                               |
| 14  | Card full             | Block and ask (MVP); "make room" suggestions later.                                                                                 |
| 15  | Formatting            | Never. Detect and warn only.                                                                                                        |
| 16  | Playlists             | Yes, plus an in-app kid playlist maker backed by real Jellyfin playlists.                                                           |
| 17  | Pi                    | Raspberry Pi 400 (4 GB), Raspberry Pi OS. Arch TBD (`uname -m`).                                                                    |
| 18  | Packaging             | Local builds while developing, then GitHub Releases. Update banner (no self-update unsigned).                                       |
| 19  | Signing               | Unsigned.                                                                                                                           |
| 20  | Name                  | "Tune Loader" (kid-facing). Repo/internal: `offline-syncer`.                                                                        |
| 21  | Platforms             | macOS first, then Pi 400, then Windows/Ubuntu.                                                                                      |
| 22  | Preview               | Yes, in the first version (Phase 4).                                                                                                |
| 23  | Logging               | Local rotating logs + export. No telemetry.                                                                                         |
