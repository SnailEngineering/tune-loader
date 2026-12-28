# Offline Syncer: Implementation Plan

Working title: **Offline Syncer** (repo and internal name). The kids see the app as **Tune Loader** (Q20). This is a cross-platform desktop app. Kids use it to browse the family Jellyfin music library and copy what they pick onto a microSD card or USB MP3 player.

> **2026-12-23:** Tune Loader launches with Jellyfin, Plex, plain folders, and Audiobookshelf for audiobooks. `docs/SOURCES.md` replaces the "Jellyfin only" parts of this plan.

---

## 1. Open questions for the user

**Status (2026-12-09): all 23 questions answered** (marked ✅ below). Still open, to be settled hands-on rather than by asking:
- **Innioasis Y2 hands-on check** (Phase 0): FAT32 vs exFAT, mass storage vs MTP over USB-C, sort order, VBR handling, max cover size, `.m3u` import path and format.
- **Pi 400:** 32- vs 64-bit (`uname -m`) and OS release (`cat /etc/os-release`).
- **HTTPS cert:** public CA (e.g. Let's Encrypt) or a private home CA; the latter needs the CA trusted on each computer (Q3).
- ~~**Update hosting**~~ ✅ 2026-12-10: the repo is public on GitHub, so the update banner reads GitHub Releases directly.
- ~~**Kid playlist permission** in Jellyfin 12.x~~ **Resolved 2026-12-09:** a default non-admin 12.4 user can create playlists (verified by the dev fixture).

Original prompt: you can reply "go with defaults", or override any item by its number.

1. **Jellyfin server version?**
   *Why:* Jellyfin 10.9 moved many `/Users/{userId}/...` endpoints to `/Items?userId=...` and added `/UserViews`. Version 10.11 tightens legacy auth (the `X-Emby-*` headers and the `api_key` query parameter).
   *Default:* Support **10.9 and newer**, and test against 10.10 and 10.11. We always send the modern `Authorization: MediaBrowser ...` header. On connect we show a clear "please update your server" message if `/System/Info/Public` reports a version below 10.9.
   **✅ Decided (2026-12-09): target the latest, Jellyfin 12.x** (12.4, released 2026-10-26, verified on GitHub releases). **Minimum supported: 12.0**; older servers get the friendly "please update" message. Jellyfin 12 changes that matter here (from the 12.0–12.4 release notes):
   - **Legacy auth is off by default** (`X-Emby-*` headers, `api_key`, `/emby/*` and `/mediabrowser/*` routes). We already use only the `Authorization: MediaBrowser ...` header.
   - **`GET /QuickConnect/Initiate` was removed.** Use `POST /QuickConnect/Initiate` only.
   - **Use only endpoints and parameters in the server's OpenAPI spec that aren't marked obsolete** (Jellyfin's stated 12.x client policy). The spec changed with Swashbuckle v10, so the SDK must target 12.x: use `@jellyfin/sdk` 1.0.x if its generated API matches 12.x, otherwise generate a client from the server's `/api-docs/openapi.json`. Phase 1 verifies this.
   - **Name sorting now uses `SortName`/`CleanName`.** Let the server sort (`sortBy=SortName`) rather than re-sorting locally, so the app matches the Jellyfin web UI.
   - **Image endpoints no longer upscale.** Request covers at the size we want, accept smaller images, and never upscale embedded art ourselves (embed at the source size when it's under 500 px).
   - **Progressive audio transcodes now apply the stereo downmix consistently** (12.2). Good for `stream.mp3`, but keep `maxAudioChannels=2`.
   - **Parental filtering is enforced on more endpoints** (12.0), which strengthens the per-kid account model (Q2).
   - **Playlists are now relational and can be filtered per library**, so kids' playlists should be fetched per music library.

2. **Auth model: one shared Jellyfin account, or one Jellyfin user per kid?**
   *Why:* Jellyfin's per-user policy (allowed libraries, max parental rating, blocked tags, download permission) is the most robust parental control. The server enforces it, not our app.
   *Default:* One restricted Jellyfin user called **"kids"**. It sees only the music libraries you choose and has "Allow media downloading" and "Allow audio transcoding" turned on. **Kid profiles live locally in the app** (name, avatar, color) and each one owns cards. A profile can optionally get its own Jellyfin user later.
   **✅ Decided (2026-12-09): one Jellyfin user per kid.** Each kid profile is bound to its own restricted Jellyfin account (different rules for each kid, separate favorites and playlists). Consequences:
   - The wizard signs in **once per kid** (Quick Connect code or username/password, entered by the parent) and stores one token per profile. Kids never type passwords.
   - A card belongs to a profile, so inserting a card selects that kid's Jellyfin account automatically. Browse, search, playlists and favorites all use that kid's token. Switching cards switches accounts.
   - Library cache is **per Jellyfin user**: `userData/cache/<serverId>/<userId>/library.json`. The image cache stays shared (images aren't user-restricted once the item is visible).
   - The manifest records `ownerProfileId` and `jellyfinUserId`. On sync, any manifest item the current kid's account can no longer see (restrictions tightened) is shown as "not available any more"; it stays on the card until removed, and is never re-downloaded.
   - Phase 7 "Favorites" shelf becomes more useful (each kid's own Jellyfin favorites).

3. **Is the server reachable only on the home LAN? Is it HTTP or HTTPS (self-signed)?**
   *Why:* This drives discovery, certificate handling and the offline behavior.
   *Default:* LAN only. The app auto-discovers the server via Jellyfin UDP discovery (port 7359), and you can also type a URL. HTTPS with a self-signed certificate is supported through a "trust this certificate" fingerprint pin in parent mode. When the server is unreachable, kids can still browse the cached library and remove items, but cannot add new music.
   **✅ Answered (2026-12-09): HTTPS through an internal nginx reverse proxy with trusted certs; home network only.** Consequences:
   - **The parent enters the HTTPS URL** in the wizard (e.g. `https://jellyfin.home.example`). UDP discovery is demoted to a hint: Jellyfin's discovery reply advertises its own `http://<ip>:8096` address, which bypasses nginx. If discovery finds a server, the wizard says "found one, but please type your usual HTTPS address" (or uses Jellyfin's *Published Server URL* if it's set).
   - **All Jellyfin HTTP calls go through Electron's `net.fetch`** (Chromium network stack), not Node's `fetch`/axios defaults. Node ships its own CA bundle and ignores the OS trust store, so a private/home CA would fail there. `@jellyfin/sdk` gets a custom axios adapter backed by `net.fetch`.
   - If the cert chains to a **private home CA**, each computer must trust it: Windows/macOS via the OS store; on the **Pi, Chromium on Linux reads the NSS database** (`~/.pki/nssdb`, via `certutil`), not just `/etc/ssl/certs`. Fallback: parent mode "trust this server's CA" pins the CA fingerprint for that host only (`setCertificateVerifyProc`). INSTALL.md documents both.
   - **nginx settings for big downloads and live transcodes:** `proxy_read_timeout` ≥ 300s, `proxy_buffering off` for `/Audio/` and `/Items/*/Download`, and no `client_max_body_size` issue (we only download). The app retries a cut download from scratch and treats a short file as a failure (truncation check, Phase 3).

4. **What formats are the ripped files?** (FLAC, MP3, AAC/M4A, a mix?)
   *Why:* This decides how much transcoding happens.
   *Default:* Assume a mix with mostly FLAC. Anything not MP3 gets transcoded to MP3.
   **ℹ️ Partial answer (2026-12-09):** Rips are clean and **tagged with MusicBrainz Picard**. That means reliable album artist, track/disc numbers, release dates and **MusicBrainz IDs** (Jellyfin exposes them in `ProviderIds`: `MusicBrainzAlbum`, `MusicBrainzReleaseGroup`, `MusicBrainzAlbumArtist`, `MusicBrainzTrack`). Plan changes: request `ProviderIds` in every `/Items` call; store MBIDs in the card manifest next to Jellyfin item IDs; use MBIDs as the primary key for relinking after a server re-scan; trust source tags (light cleanup only) when rewriting ID3v2.3. **✅ Formats (2026-12-09): a mix of MP3 and FLAC.** MP3s (any bitrate up to 320k, CBR or VBR) are **copied as-is** and only retagged, never re-encoded (re-encoding lossy files only loses quality, and lower-bitrate MP3s are never "upscaled" to 320k). FLAC is transcoded on the server to 320k CBR MP3. The Phase 0 Y2 check adds one item: confirm the Y2 shows correct length and seeks properly on **VBR** MP3s; if not, VBR MP3s get transcoded to CBR too. Server load: at most 2 concurrent transcodes (the downloader's concurrency limit). The test library mirrors this: mostly FLAC and MP3 (CBR and VBR), with one M4A edge case.

5. **Transcode target and quality?**
   *Why:* Old players reliably play MP3 and often choke on AAC/OGG/FLAC or high sample rates. VBR sometimes shows the wrong duration or breaks seeking on cheap players.
   **✅ Decided (2026-12-09):** **MP3, CBR 320 kbps, 44.1 kHz, stereo.** *Rationale (fact-checked):* **not battery**: FLAC is actually cheaper to decode than MP3 (Rockbox benchmarks: ~7 MHz vs ~26 MHz), and on flash storage the bigger files cost little extra power; screen, Bluetooth and the amp dominate. The real reasons are **space** (~3x more music per card than CD-quality FLAC) and **compatibility** (Y1 owners reported blank artist/album on FLAC/M4A tags, while ID3-tagged MP3 is the most reliable path). Existing MP3s up to 320 kbps are copied as-is. Space cost: about 2.4 MB per minute, so roughly 140 MB per hour-long album and about 200 albums on a 32 GB card. Parent mode can still lower the bitrate per player preset if space gets tight. Transcoding is done **on the Jellyfin server**, so we don't need to bundle ffmpeg or load a Pi. **⚠️ Found 2026-12-10:** Jellyfin 12.4 always runs `-ab 256000` for stereo MP3 transcodes, whatever bitrate we request, so FLAC sources arrive as **256k CBR** (still transparent for kids' listening, and ~20% smaller). Real 320k would need the optional local ffmpeg path (Phase 7). **✅ Accepted (2026-12-10):** 256k is fine; no local ffmpeg needed for now.

6. **Exact player models?** Please send brand/model or a photo of the box.
   **✅ Answered (2026-12-09): Innioasis Y2** (click-wheel style, launched Nov 2026). Known from launch coverage and the manual: offline only, loaded over USB-C from a computer; 8 GB internal plus a microSD slot (advertised up to 2 TB); plays MP3 and FLAC (max 16-bit/48 kHz PCM); **imports/exports M3U playlists** (manual import via Settings → pick an `.m3u` on the TF card). Reports from the older Y1 suggest the library is built from **ID3 tags** (artist/album), embedded album art works, and **correct track numbers plus resized art** fixed sorting and crash problems. We still keep MP3 320k for space and tag reliability (Q5) even though FLAC is supported.
   **Still unknown, verify with a real Y2 (Phase 0 hardware check):** FAT32 vs exFAT on the card; whether the Y2 over USB is mass storage or MTP (card readers avoid the question); max embedded art size before slowdowns; whether it sorts by tags or by filename/write order; whether `.m3u` paths must be relative and which encoding it wants.
   **Plan change:** add an **"Innioasis Y2" player preset** and make it the default: MP3 CBR 320k, ID3v2.3 + v1.1 with track/disc numbers always set, embedded baseline JPEG art at 500 px (≤ 150 KB) plus `folder.jpg`, `Music/<Album Artist>/<Album>/<NN - Title>.mp3`, `.m3u` (UTF-8, relative paths) in `/Playlists/`, FAT32 and exFAT both accepted.
   *Why:* The model determines supported formats, max card size, FAT32 vs exFAT, playlist support (.m3u/.m3u8, relative paths, encoding), whether it sorts by tag, filename or **FAT write order**, folder depth and files-per-folder limits, Unicode font support, and embedded cover art support (baseline JPEG, max size).
   *Default:* Assume the most limited case: FAT32, at most 32 GB, MP3 only, plays in **FAT directory order**, ASCII-friendly fonts, `.m3u` with relative forward-slash paths, at most 999 files per folder, depth at most 4, 300x300 baseline JPEG art.

7. **Are cards written via a card reader (mass storage), or is the player plugged in by USB?** Does the player expose itself as **USB Mass Storage or MTP**?
   *Why:* MTP devices have no mount point. Supporting MTP is a separate project.
   *Default:* MVP supports **mass storage only** (card readers and players that show up as a drive). MTP is out of scope.
   **✅ Decided (2026-12-09): support both; microSD in a card reader is the primary path.**
   - **Card reader (MVP, primary):** fully supported from Phase 2 on.
   - **Y2 plugged in by USB-C:** if the Y2 shows up as a normal drive (USB mass storage), it works with no extra code, because the card is recognized by its manifest no matter how it's connected. The Y2 has 8 GB of internal storage too, so it may show up as **two drives**: the app treats each as its own "card", labels the internal one "Player memory", and the parent can choose to allow or ignore it.
   - **If the Y2 turns out to be MTP-only:** that becomes a separate Phase 7 item (MTP has no mount point; it needs libmtp on Linux/macOS and Windows Portable Devices on Windows, which breaks our no-native-modules rule). Until then, the app shows "Use a card reader for this player" when it sees the Y2 over USB without a drive.
   - The Phase 0 Y2 hands-on check answers which case we're in.

8. **Audio only, or do DVDs/video matter?**
   *Why:* Video is a different device class and a much bigger problem.
   *Default:* **Audio only.** The app only shows Jellyfin libraries with `CollectionType=music` (plus audiobooks if Q9 is yes).
   **✅ Decided (2026-12-09): audio only.** The DVDs are movies and shows and stay out of Tune Loader. Only Jellyfin music libraries are shown (plus Audiobookshelf later, Q9). Video on the Y2 isn't planned.

9. **Audiobooks or audio plays (Hörspiele / kids' stories)?** Are they in a separate Jellyfin library?
   *Why:* Kids often love these. They need different folder layout and naming, and "resume position" isn't something we can control on the player.
   *Default:* Not in the MVP, but the design allows extra library types. Phase 7 item.
   **✅ Decided (2026-12-09): future feature, sourced from Audiobookshelf (not Jellyfin).** Not in the MVP, but the MVP is built so a second server type can plug in later:
   - **Source abstraction from day one:** the library, download and sync code talks to a `ContentSource` interface (browse items, get cover, list files with sizes/formats, download a file, check access). `JellyfinSource` is the only MVP implementation; `AudiobookshelfSource` comes later. The card manifest records `source` (`jellyfin` | `audiobookshelf`) and the source's server ID per item, so music and audiobooks can share one card.
   - **Audiobookshelf specifics to design for later** (verify against the ABS API docs when we get there): its own login and token per kid (ABS has per-user library access, like Jellyfin), library/item listing, per-file download and cover endpoints. Books are often `.m4b` or many-part MP3s with chapters; whether the Y2 plays `.m4b` and keeps chapters is unknown, so the likely plan is server- or locally-transcoded MP3 split per chapter into `Audiobooks/<Author>/<Title>/NN - <Chapter>.mp3`.
   - **Resume position** lives on the player and can't be synced back; the app doesn't try.

10. **Which libraries, genres or albums may kids see?**
    **✅ Decided (2026-12-09): Jellyfin decides, the app adds no filtering of its own.** You set up kid restrictions in Jellyfin (library access, parental rating, blocked tags), and the app shows exactly what the signed-in Jellyfin account can see. No local hide lists. The first-run wizard's policy check warns if the account can't download or transcode audio, so a misconfigured account is caught early.

11. **Per-kid profiles?** How many kids, and roughly what ages (reading level)?
    *Why:* This sets how text-heavy the UI can be.
    **ℹ️ Partial answer (2026-12-09): two kids.** Design for 2 profiles (the "Whose card?" screen is two big avatar buttons; still allow adding more later). **Both kids can read**, so short labels (1–3 words) next to icons are fine and **search is a first-class tab** (on the Pi 400 they have a real keyboard; type-to-search with instant results and forgiving matching, e.g. ignore "the", accents and small typos). Keep cover art as the main way to browse for the younger kid; avoid paragraphs, jargon ("sync", "eject", "MB") and anything that needs reading to be safe.
    *Default:* 2 to 4 profiles. The UI is icon-first, with large text for early readers and no typing needed (search is optional).

12. **How should sync treat what is already on the card?**
    **✅ Decided (2026-12-09):** The GUI **shows everything on the card**, not just what the app put there. Sync itself still only creates, changes or deletes files the app wrote (tracked in the manifest), and the card **mirrors the kid's list** for those: removing an album from "My card" deletes its files on the next sync. Everything else appears in an **"Other stuff on my card"** section, grouped by folder, with album/artist names read from ID3 tags where possible, sizes, and cover art when embedded. Kids can pick items there and **remove them** too (see Q13). Sync never deletes "other stuff" on its own; only an explicit pick does.

13. **May kids remove things from their card themselves?**
    **✅ Decided (2026-12-09):** **Kids can remove anything on the card**, both app-managed music and "other stuff", with no PIN. Cards are removable, kid-owned storage that never holds the only copy of anything. Removing is staged in the basket with an undo, and nothing happens until the kid presses "Put it on my card". Removal of "other stuff" is limited to normal files and folders the scan showed; hidden/system items (`System Volume Information`, `.Trashes`, `.Spotlight-V100`, `.fseventsd`, `.offline-syncer`, files starting with `.`, and any player system/firmware files named in the player preset) are never shown as removable. Optional parent settings (both **off** by default): "removing other stuff needs PIN" and "all removals need PIN".

14. **What happens when the card is full?**
    *Default:* A live space meter. Adding something that doesn't fit is blocked with a friendly "Card is full, take something off first". A 2% or 64 MB safety margin (whichever is larger) stays free.
    **✅ Decided (2026-12-09): block and ask first (MVP), then "suggest what to take off" later (Phase 7).** No automatic re-encoding to a lower bitrate; the existing parent-mode bitrate setting is the only lever for that.

15. **Card formatting:** should the app ever format cards?
    *Default:* **Never.** The app detects the filesystem and warns about exFAT or NTFS if the player needs FAT32. Parent mode links to the official SD Association formatter or explains how.
    **✅ Decided (2026-12-09): never.** No format feature, now or later. The app detects the filesystem, warns when it's wrong for the player preset (exact Y2 requirement comes from the Phase 0 check), and parent mode shows a short per-OS guide (macOS Disk Utility, Raspberry Pi OS / `gparted`, Windows, or the SD Association formatter).

16. **Playlists:** sync Jellyfin playlists?
    *Default:* Yes, kids can pick playlists. Their tracks are copied into the normal Artist/Album layout and a `.m3u` is written to `/Playlists/` if the player supports it (Q6).
    **✅ Decided (2026-12-09): yes, plus a kid-friendly playlist maker in the app.** Kids build and edit playlists in the app, and syncing a playlist guarantees every song in it is on the card.
    - **Stored as real Jellyfin playlists** owned by the kid's own account (Q2): `POST /Playlists`, `POST /Playlists/{id}/Items`, `DELETE /Playlists/{id}/Items`, `POST /Playlists/{id}/Items/{itemId}/Move/{newIndex}`, `GET /Playlists/{id}/Items`. They show up in Jellyfin too, so a playlist made on the Pi is there on any computer. Verify kid accounts may create playlists in 12.x (Phase 1 SDK check).
    - **Offline drafts:** if the server is unreachable, edits are saved locally and pushed when it's back; the playlist can still go on the card if all its songs are already cached or on the card.
    - **Sync:** picking a playlist adds its songs to the card even when the rest of the album isn't there (the album folder then holds only those songs). Each song's manifest `ownedBy` lists the album and/or playlists that need it, so removing a playlist only deletes songs nothing else needs. Order on the card follows the playlist, and an `.m3u` (UTF-8, relative paths) goes in `/Playlists/`.
    - **Getting it onto the Y2:** the Y2 imports `.m3u` files from its Settings menu, so the Done screen shows a short picture guide ("On your player: Settings → Playlists → Import → pick *Road Trip*") whenever a new or changed playlist was synced. Exact menu path confirmed in the Phase 0 hands-on check.

17. **Which Raspberry Pi model, RAM and OS?** (Pi 3/4/5? Raspberry Pi OS Bookworm or Trixie? 32-bit or 64-bit?)
    **✅ Answered (2026-12-09): Raspberry Pi 400** (Pi 4 internals, 4 GB RAM) on Raspberry Pi OS. Plenty for Electron, so the framework choice stands. Still to check: 32- vs 64-bit (`uname -m`: `aarch64` = 64-bit, `armv7l` = 32-bit) and OS release (`cat /etc/os-release`). We build both arches regardless. The Pi 400's keyboard-only form factor (no touchscreen) means the kid UI must work well with mouse and keyboard, including arrow-key navigation of the cover grid.
    *Why:* Electron needs about 300 MB of RAM. A Pi 3 with 1 GB is marginal and a Pi Zero won't work.
    *Default:* Pi 4 (at least 2 GB) or Pi 5, **64-bit** Raspberry Pi OS with desktop. 32-bit armv7l gets a best-effort build.

18. **Packaging and updates?**
    *Default:* GitHub Releases. Windows gets an NSIS installer (auto-update), macOS a DMG (auto-update only if signed), Linux an AppImage (auto-update) plus a `.deb` for x64/arm64/armv7l. On the Pi you install the `.deb` and the app shows an "update available" banner.
    **✅ Decided (2026-12-09): local builds while developing, then GitHub Releases.** Tagging a version builds installers in CI (macOS DMG and Pi `.deb` first, Windows/Ubuntu later). Correction to the original default: **an unsigned Mac app can't update itself** (macOS auto-update requires a signed app), so on the Mac and the Pi the app shows an "update available" banner with a download link, and you install the new version by hand. If the repo is **private**, the app can't check GitHub for updates without an embedded token (which we won't ship), so the banner needs either a public repo, a public releases-only repo, or a small `latest.json` hosted on the home server. Decide when we reach Phase 6.

19. **Code signing budget?**
    *Why:* Unsigned macOS apps need a right-click > Open workaround (stricter on recent macOS). Unsigned Windows apps get a SmartScreen warning.
    *Default:* **Ship unsigned at first** (it's a family app) with clear install notes. Optional later: Apple Developer ($99/yr) and Azure Trusted Signing (about $10/month).
    **✅ Decided (2026-12-09): unsigned.** One-time "Open Anyway" in System Settings > Privacy & Security on each Mac; the Pi needs nothing. Signing stays wired up but off (Phase 6 optional item).

20. **App name, language(s) and theme?**
    *Default:* The kids see the name "Music Card" (you can rename it). English UI that is translation-ready (i18n keys from day one), with German as a likely second language if needed. Bright, high-contrast theme.
    **✅ Decided (2026-12-09): the app is called "Tune Loader"** (for now; the name lives in one place, `productName` plus an i18n key, so it's easy to change). The repo and internal IDs stay `offline-syncer`. Theme: the default above (bright, high-contrast, each kid's color through their screens) until we do the design-system step in Phase 4.

21. **Same computer for all kids, or several computers?**
    *Why:* Settings live per computer, but the card carries the kid's identity and choices.
    *Default:* Any computer. The card manifest makes a card portable. Parent mode can export/import settings (server and profiles) as a file to set up a second computer quickly.
    **✅ Decided (2026-12-09): platform order is macOS first, then the Pi 400, then Windows and Ubuntu.** The parent develops and tests on a Mac; once things run end to end there, we move to the Pi. Consequences:
    - Build the **macOS drive adapter and ejector first** (Phase 2); Linux next (for the Pi); Windows last. The fake-device provider and CI unit tests stay cross-platform throughout.
    - **macOS specifics up front:** cards mount under `/Volumes/<name>`; the app (or Terminal/Electron while developing) triggers macOS's **"access files on a removable volume"** privacy prompt the first time, and the app shows a friendly hint if access is denied. FAT cards get `._*` AppleDouble files and Spotlight indexing unless we suppress them (already planned: `.metadata_never_index` and junk cleanup).
    - **Packaging order:** an unsigned local macOS build is enough for the parent's own testing (no Gatekeeper issue for apps you build yourself). Next comes the Pi `.deb` (arm64 and, if `uname -m` says so, armv7l), then Windows/Ubuntu installers.
    - Settings export/import stays in scope for moving setup from the Mac to the Pi.

22. **Preview playback in the app** (tap to hear a song before adding)?
    *Default:* Yes, as a Phase 7 nice-to-have, streamed from Jellyfin.
    **✅ Decided (2026-12-09): yes, in the first version (Phase 4).** Design:
    - **Streaming without exposing the token:** the renderer plays `jfaudio://<itemId>` in a normal `<audio>` element; main handles that protocol by proxying `GET /Audio/{id}/universal` (MP3/AAC containers, `maxStreamingBitrate` ~192k for quick start) through `net.fetch` with the kid's token, passing `Range` headers through so seeking works.
    - **Kid UI:** a big ▶ on every song row and album page (album ▶ plays from track 1), plus a mini player bar at the bottom (cover, title, play/pause, next, a big stop). One thing plays at a time. Keyboard: space = play/pause on the Pi 400.
    - **Parent settings:** max volume cap (default 70%) and "preview full songs vs. 30-second clips" (default full songs).
    - Playback pauses automatically when a sync starts, and preview is disabled while the server is offline.

23. **How much should the app log, and where?**
    *Default:* A local rotating log file plus an "Export diagnostics" button in parent mode. No telemetry.
    **✅ Decided (2026-12-09): local logs only**, exactly as the default. No telemetry or network reporting of any kind.

---

## 2. Framework recommendation

### Comparison

| Criterion | **Electron** | Tauri 2 | Flutter desktop | Python + Qt (PySide6) | Local web app in a browser |
|---|---|---|---|---|---|
| Pi performance | OK on Pi 4/5 (~250–350 MB RAM). Chromium is GPU-accelerated on Pi 5. | Lighter RAM, but WebKitGTK on Pi is slower and quirkier for image-heavy grids | Good | Good | Good UI, but see the device row |
| ARM builds | Official arm64 Electron binaries (*2026-12-10: Electron 45 no longer ships armv7l, so 32-bit Pi OS is out*). electron-builder builds armv7l/arm64 `.deb` from x64 **if there are no native modules** | Needs a Rust cross-compile or native ARM runner. armv7 cross builds with WebKitGTK sysroot are painful | linux-arm64 is supported; **no official armv7 desktop** | arm64 wheels are OK; armv7 wheels for PySide6 are missing | n/a |
| Rendering consistency | One engine (Chromium) everywhere | Three engines (WebView2, WKWebView, WebKitGTK): three sets of CSS/perf bugs | Consistent | Consistent | Varies by browser |
| Removable-drive detection | Node child_process adapters (lsblk/diskutil/PowerShell) or `systeminformation` (pure JS) | Rust `sysinfo` crate (`is_removable`), still OS-specific code | Needs platform channels per OS | `psutil` lacks a removable flag, so OS code is needed | **Breaks the model**: the browser can't see drives on the kid's machine unless the server runs on that machine |
| File I/O, fsync, statfs | Node `fs` (fsync, `statfs`) | Rust std, excellent | dart:io, fine | Python, fine | Server-side only |
| Transcoding | Server-side (Jellyfin). Optional `ffmpeg-static` (has arm/arm64 builds) | Bundle ffmpeg sidecar | Bundle ffmpeg | Bundle ffmpeg | Server-side |
| Packaging | electron-builder: AppImage, deb, NSIS, DMG, auto-update | tauri-bundler: similar set, auto-update | Separate tooling per OS (msix, dmg, snap/deb) | PyInstaller per arch, rough | Trivial, but useless for device access |
| Code signing | Well-trodden (notarize, Azure Trusted Signing) | Well supported | OK | Hard | n/a |
| Dev velocity / ecosystem | Highest (React/TS, Playwright E2E, `@jellyfin/sdk` is TS) | High for UI, Rust for backend | Medium | Medium | High |

### Recommendation: **Electron + TypeScript + React (via electron-vite), with zero native Node modules**

Why:
1. **armv7l and arm64 Pi builds are cheap and reliable.** With no native modules (no `better-sqlite3`, `drivelist`, `sharp` or `usb-detection`), electron-builder can produce `linux-armv7l` and `linux-arm64` `.deb`/AppImage from any CI host by downloading the matching prebuilt Electron. This one constraint removes the biggest Pi packaging risk.
2. **One rendering engine** keeps a highly visual, art-heavy kid UI pixel-consistent on all four OSes. Tauri's WebKitGTK on a Pi is its weakest platform.
3. **`@jellyfin/sdk`** (official, TypeScript, generated from Jellyfin's OpenAPI) fits directly.
4. **Testing:** Playwright supports Electron directly (`_electron.launch`), which gives real end-to-end tests with fake drives.
5. The cost is RAM and installer size (~100 MB), which is acceptable on Pi 4/5 and irrelevant elsewhere.

**Runner-up: Tauri 2.** Pick it only if the target Pis turn out to be Pi 3 with 1 GB. Expect extra work on WebKitGTK performance and ARM cross builds.

**Rejected:**
- **Local web app:** device detection must happen on the machine holding the card.
- **Flutter:** no armv7 desktop.
- **Python+Qt:** packaging pain on ARM.

### Concrete stack
- Electron (latest stable), `electron-vite`, React 18+, TypeScript (strict), Zustand (UI state), TanStack Query (server data), Framer Motion (light animations, with a reduce-motion flag for Pi).
- `@jellyfin/sdk` (API client). `node-id3` (pure JS ID3v2.3 writer). `p-queue` (concurrency). `zod` (manifest/settings validation). `electron-log`. `electron-updater`.
- Drive detection: own small OS adapters using `child_process` (lsblk / diskutil / PowerShell), with `systeminformation` (pure JS) as a fallback and reference.
- Persistence: atomic JSON files (no SQLite). The library is a few hundred albums and fewer than about 15k tracks, which fits easily in memory.
- Tests: Vitest (unit), Playwright `_electron` (E2E), a Docker `jellyfin/jellyfin` container (integration).

---

## 3. Architecture

### 3.1 Processes and components

```
+---------------------------- Electron main process ----------------------------+
|  AppController (lifecycle, windows, IPC router, single-instance lock)          |
|  SettingsStore      userData/settings.json (server URL, profiles, PIN hash)    |
|  SecretStore        tokens via safeStorage (fallback: obfuscated + warning)    |
|  ContentSource      interface; JellyfinSource now, AudiobookshelfSource later |
|  JellyfinService    @jellyfin/sdk wrapper, auth, discovery, retries            |
|  LibraryCache       userData/cache/<serverId>/library.json + images/           |
|  ImageProtocol      custom protocol "jfimg://" -> disk cache -> Jellyfin       |
|  DeviceWatcher      polls OS adapters every 2s, emits added/removed/changed    |
|  DriveSafety        decides if a volume is an eligible target                  |
|  CardService        reads/writes card manifest, identifies kid's card          |
|  SyncController     owns a utilityProcess running the SyncEngine               |
|  Ejector            OS-specific safe eject                                     |
+--------------------------------------------------------------------------------+
        | typed IPC (contextBridge, preload)                | MessagePort
+-------v-----------------------+          +---------------v------------------+
| Renderer (React, sandboxed)   |          | utilityProcess: SyncEngine       |
| Kid UI + Parent UI            |          | planner, downloader, tagger,     |
| no Node, no fs, no tokens     |          | card writer, verifier, journal   |
+-------------------------------+          +----------------------------------+
```

- **Renderer:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. It sees only a narrow typed API (`window.api.library.getAlbums()`, `window.api.sync.start(plan)`, and so on). Tokens never reach the renderer.
- **SyncEngine in an Electron `utilityProcess`** keeps the UI smooth on a Pi while downloading and writing. It talks to main over a MessagePort: progress events, plus pause/resume/cancel.

### 3.2 Jellyfin API usage

All requests send this header:
`Authorization: MediaBrowser Client="OfflineSyncer", Device="<hostname>", DeviceId="<stable uuid per install>", Version="<app version>", Token="<token>"`
Do not use the `api_key` query parameter or the `X-Emby-Token` header: Jellyfin 12 disables legacy auth by default.

| Purpose | Endpoint | Notes |
|---|---|---|
| Discover on LAN | UDP broadcast `"Who is JellyfinServer?"` to port 7359 | The reply has Address/Id/Name. Manual URL entry is the fallback. |
| Server identity/version | `GET /System/Info/Public` | Check `Version` is at least 12.0 and store `Id` as serverId. |
| Login (password) | `POST /Users/AuthenticateByName` `{Username, Pw}` | Store `AccessToken` and `User.Id`. Tokens don't expire until revoked. |
| Login (no password typing) | `POST /QuickConnect/Initiate` → poll `GET /QuickConnect/Connect?secret=` → `POST /Users/AuthenticateWithQuickConnect` | The best parent UX. Requires Quick Connect to be enabled on the server. |
| Validate token / policy | `GET /Users/Me` | Check `Policy.EnableContentDownloading` and `Policy.EnableAudioPlaybackTranscoding`, and warn the parent if either is off. |
| Libraries | `GET /UserViews?userId=` | Keep `CollectionType == "music"`. |
| Album artists | `GET /Artists/AlbumArtists?parentId=&userId=&fields=SortName&enableImageTypes=Primary&imageTypeLimit=1` | |
| Albums (all, one call) | `GET /Items?userId=&parentId=<lib>&includeItemTypes=MusicAlbum&recursive=true&sortBy=SortName&fields=SortName,ProductionYear,ChildCount,Genres,DateCreated,AlbumArtists,ParentId&enableImageTypes=Primary&imageTypeLimit=1` | For hundreds of albums, a single request is fine. Paginate with `startIndex/limit=500` for safety. |
| Albums by artist | same as above plus `albumArtistIds=<id>` | |
| Recently added ("New!") | `sortBy=DateCreated&sortOrder=Descending&limit=24` | |
| Tracks of album | `GET /Items?userId=&parentId=<albumId>&includeItemTypes=Audio&sortBy=ParentIndexNumber,IndexNumber,SortName&fields=MediaSources,Path,RunTimeTicks,AlbumArtist,Artists,ProductionYear,Genres` | `MediaSources[0]` gives `Container`, `Size`, `Bitrate`, and `MediaStreams[].Codec/SampleRate/Channels`. |
| Playlists | `GET /Items?userId=&includeItemTypes=Playlist&recursive=true` and `GET /Playlists/{id}/Items?userId=&fields=MediaSources` | Filter to audio playlists (`MediaType=Audio`). |
| Search | `GET /Items?userId=&searchTerm=&includeItemTypes=MusicAlbum,MusicArtist,Audio&recursive=true&limit=50` | For songs, and anything newer than the saved library. Albums, audiobooks, artists and playlists are searched in the saved library, offline too. |
| Kid playlists (Q16) | `GET /Items?userId=&includeItemTypes=Playlist&recursive=true`, `GET /Playlists/{id}/Items?userId=`, `POST /Playlists` (`{Name, UserId, MediaType: "Audio", Ids}`), `POST /Playlists/{id}/Items?ids=`, `DELETE /Playlists/{id}/Items?entryIds=`, `POST /Playlists/{id}/Items/{itemId}/Move/{newIndex}`, `DELETE /Items/{id}` (delete playlist) | Always with the kid's own token. **Verified on 12.4 (2026-12-09): `PlaylistItemId` equals the track ID**, so removing by entry ID removes *every* copy of a song and Move moves the first copy. Therefore the app **never adds the same song to a playlist twice** ("Already in this playlist!"). Kid accounts can create, edit and delete their own playlists. |
| Cover art | `GET /Items/{id}/Images/Primary?fillWidth=400&fillHeight=400&quality=85&tag=<ImageTags.Primary>` | Fetched via `jfimg://` in main and cached on disk keyed by `id+tag+size`. |
| Art for card (embedded) | `GET /Items/{albumId}/Images/Primary?maxWidth=300&maxHeight=300&quality=85&format=Jpg` | Embedded small and baseline for cheap players. |
| Original file | `GET /Items/{id}/Download` | Requires the download policy. Fallback: `GET /Audio/{id}/stream?static=true`. |
| Transcoded MP3 | `GET /Audio/{id}/stream.mp3?static=false&audioCodec=mp3&audioBitRate=320000&audioSampleRate=44100&maxAudioChannels=2&deviceId=` | Progressive HTTP with **no reliable Content-Length**, so the size is estimated. Tags and art are stripped by the server and rewritten by us. `/Audio/{id}/universal` (with `container=mp3&transcodingContainer=mp3&transcodingProtocol=http&audioCodec=mp3&maxStreamingBitrate=`) is an alternative, but we decide copy-vs-transcode ourselves so the result is deterministic. |
| Change detection | `fields=DateLastSaved` / `Etag` on items | Used for refreshes. |

**Version concerns:**
- Target 12.0+ only (Q1). Pre-10.9 used `/Users/{userId}/Items` and `/Users/{userId}/Views`; 12.0 removed `GET /QuickConnect/Initiate` and the `/emby` and `/mediabrowser` route prefixes.
- In Phase 1, verify the query parameter names against each test server's `/api-docs/openapi.json`. The `stream` parameters have changed casing and naming across versions. `@jellyfin/sdk` gives you typed names.
- Item `Path` is a server path, so it is informational only. Never use it as a client file path.

### 3.3 State and storage

| Data | Location | Format |
|---|---|---|
| Settings (server URL, serverId, profiles, layout/transcode options, PIN scrypt hash, trusted cert fingerprint, trusted drives) | `app.getPath('userData')/settings.json` | JSON with a zod schema, atomic write (write tmp, fsync, rename) |
| Tokens | `userData/secrets.json`, encrypted with `safeStorage` | On Linux without a keyring (common on Pi), `safeStorage` falls back to `basic_text`. We log a warning and accept that risk, since it's a LAN media token. |
| Library cache | `userData/cache/<serverId>/<userId>/library.json` (one per kid account, Q2) | Artists and albums (no MediaSources). Tracks are fetched per album on demand and cached in `albums/<id>.json`. |
| Image cache | `userData/cache/<serverId>/images/<id>-<tag>-<w>.jpg` | LRU-capped at about 300 MB |
| Staging (downloads before card write) | `userData/staging/<cardId>/` | Cleared after each album is committed. The startup sweep deletes leftovers. |
| Card state | `<card>/.offline-syncer/manifest.json` (+ `manifest.bak.json`) | See §5.7 |
| Card state backup | `userData/cards/<cardId>.json` | A copy of the last good manifest, used to recover from a corrupted card manifest |
| Logs | `userData/logs/` | electron-log, rotating, 5 x 2 MB |

### 3.4 Identifying "a kid's card"

- A card is "ours" if `<mount>/.offline-syncer/manifest.json` exists and validates. Its `cardId` (UUID v4, created on first claim) is the identity, and its `owner` holds a display name, avatar and color. Ownership is stored **on the card**, so it works on any computer.
- The volume serial/UUID (from lsblk `UUID`, diskutil `VolumeUUID`, Windows `VolumeSerialNumber`) is saved as a hint. If the manifest is missing but the serial matches a backup in `userData/cards/`, offer "Restore Maya's card?".
- **Unknown card:** show "New card! Whose card is this?" with big profile buttons. Claiming writes the manifest. If the parent setting "claiming cards needs PIN" is on, ask for the PIN.
- **Two cards inserted at once:** show both as big tiles with the owner name and avatar.

### 3.5 Device detection (DeviceWatcher plus OS adapters)

The watcher polls every 2 s (5 s on Windows, because PowerShell startup is slow) and diffs against the previous snapshot. On Windows we also listen to `WM_DEVICECHANGE`, approximated by an immediate re-poll on window focus.

- **Linux (Pi, Ubuntu):** `lsblk -J -b -o NAME,PATH,PKNAME,RM,HOTPLUG,TRAN,TYPE,FSTYPE,LABEL,UUID,SIZE,MOUNTPOINTS`. `MOUNTPOINTS` needs util-linux 2.37 or newer, which Ubuntu 22.04+ and Bookworm have. Fall back to `MOUNTPOINT`. Mounts come from udisks2 automount under `/media/<user>/<LABEL>` (Pi OS desktop) or `/media/<user>/...` (Ubuntu). **If a card is inserted but not mounted**, offer "Open card" and run `udisksctl mount -b <dev>`, which needs no root for removable media in a desktop session.
- **macOS:** `diskutil list -plist external physical` and then `diskutil info -plist <disk>` for `Removable`/`Ejectable`, `RemovableMediaOrExternalDevice`, `Internal`, `FilesystemType`, `MountPoint` and `VolumeUUID`. Built-in SD slots report `Internal=true` but `RemovableMedia=true`, so accept them via `RemovableMedia`.
- **Windows:** `powershell -NoProfile -Command "Get-CimInstance Win32_LogicalDisk | Where DriveType -eq 2 | Select DeviceID,VolumeName,FileSystem,Size,FreeSpace,VolumeSerialNumber | ConvertTo-Json"`. Some USB card readers report `DriveType=3`, so also query `Win32_DiskDrive` with `InterfaceType='USB'` and `MediaType` containing "Removable", mapped to logical disks through `Win32_DiskDriveToDiskPartition` / `Win32_LogicalDiskToPartition`.
- Free and total space come from `fs.promises.statfs(mount)` on all OSes.
- Fake mode for development and tests: `OFFLINE_SYNCER_FAKE_DEVICES=/path/a:/path/b` replaces the adapters with a `FakeDeviceProvider` that treats those dirs as removable volumes. Removing a dir simulates ejecting the card.

### 3.6 Drive safety rules (enforced in main and re-checked in the SyncEngine)

A volume is an **eligible target** only if **all** of these hold:
1. The OS reports it removable or hotplug, or the transport is USB/SD (`RM=1 || HOTPLUG=1 || TRAN in {usb, mmc}` on Linux; `Removable || Ejectable` on macOS; DriveType 2, or USB removable, on Windows), **or** the parent explicitly "trusted" this volume UUID in parent mode.
2. It is **not** a system volume. On Linux, the device and its parent disk do not host `/`, `/boot`, `/boot/firmware`, `/home`, `/usr`, `/var` or swap. **This is critical on a Pi, whose OS lives on `mmcblk0`.** On macOS, not `/` or `/System/Volumes/*`. On Windows, not `%SystemDrive%`.
3. It does not contain the app's own executable path, `userData` or the staging dir.
4. Total size is at most a parent-configurable maximum (default **256 GB**), which stops it targeting a big external backup disk.
5. It is mounted read-write. A test write of `.offline-syncer/.probe` succeeds and is then deleted.
6. The filesystem is in {vfat/FAT32, exfat, msdos}. Anything else is ignored unless the parent trusts it.
7. It does not hold, or might hold, the folder a music source reads from. Trusting a drive doesn't override this.

Write-confinement rules:
- Every path the engine writes or deletes is built with `path.resolve` and must start with `<mount>/<MusicRoot>/`, `<mount>/Playlists/` or `<mount>/.offline-syncer/`. One `assertInside(root, p)` function enforces this, and it has a unit test.
- The engine **deletes only files listed in the manifest** whose size matches the manifest record. It never runs a recursive delete of a directory. Empty directories are removed one by one with `rmdir`, which fails if they aren't empty.
- **Removing "other stuff"** (files the app didn't write, Q12/Q13) is a separate, explicit operation. It may only delete paths that (a) came from the most recent `CardScanner` result for this card, (b) were explicitly picked by the user, (c) pass `assertInside(<mount>, p)`, (d) are not on the protected list (hidden/system/player-firmware items, the manifest dir), and (e) still match the scanned size and mtime at delete time. Folders are removed by walking them file by file (never following symlinks, re-checking each path) and then `rmdir` bottom-up; there is no `rm -rf`. Each removal is logged in the sync report.
- There is no format feature, and none is planned.

### 3.7 Data flow (happy path)

1. Launch. Load settings, then the library cache (instant browse), then a background refresh from Jellyfin.
2. DeviceWatcher emits `added(volume)`. DriveSafety checks it. CardService reads the manifest, and the UI shows "Hi Maya!".
3. The kid browses (renderer → IPC → LibraryCache) and adds albums to the basket. Main fetches the album's tracks and MediaSources and estimates sizes. The renderer's space meter updates.
4. The kid presses "Put it on my card". Main builds a **SyncPlan** with the pure-function planner (desired selections vs manifest vs actual files) and sends it to the utilityProcess.
5. The engine works per album: download in parallel (2 at a time) to staging, tag, then copy to the card in track order. Each file goes through the journal, a write, fsync, a size check and a manifest update. Progress events go to the UI.
6. Done. The engine writes playlists, cleans macOS junk, does a final manifest write and backs it up to `userData`. The UI shows "Eject" → Ejector → "Safe to take out!".

### 3.8 Eject per OS
- **Several at once:** a player over USB shows its own storage next to its card, and both must be ejected before the cable goes. With more than one in, "Take my card out" lists them all, ticked, and ejects them together. One that is busy stays in the list with the reason. Drives that are never used as cards are left out.
- **Linux:** `udisksctl unmount -b /dev/sdX1`, then `udisksctl power-off -b /dev/sdX`. Power-off can fail for internal SD slots, which is fine.
- **macOS:** `diskutil eject <diskIdentifier>`.
- **Windows:** PowerShell `(New-Object -ComObject Shell.Application).Namespace(17).ParseName('E:').InvokeVerb('Eject')`, then poll until the drive disappears. If it fails (a handle is open), say "Wait a moment and press Eject again". Before ejecting, close all handles and run a `sync` (Linux) or `fsync` on the files.

---

## 4. UX design

### 4.1 Principles
- Touch-sized targets of at least 64 px, cover art at least 160 px, at most one line of text per action, icons plus words, and no typing needed.
- Nothing destructive happens instantly. Everything goes into the basket with **undo**, and the only commit point is one big button.
- Never show raw errors. Each failure maps to a friendly message plus an action ("Put the card back in", "Ask a grown-up"), with technical details in the log.
- High contrast, large fonts (base 20 px), color-blind-safe meter (pattern plus color), keyboard-navigable, and `prefers-reduced-motion` plus a "Pi lite mode" that turns animations off.
- Kids cannot reach the settings, server details or drive lists.

### 4.2 Kid flow

1. **Insert card screen** (no eligible card): a big animated card-into-slot illustration that says "Put your music card in!". If several cards are present, show one tile per card with the owner avatar.
2. **Whose card?** (unknown card only): big avatar buttons per profile. The parent may require the PIN.
3. **Home / Browse** (owner greeting at the top, e.g. "Maya's card" in Maya's color):
   - Top tabs as big pill buttons: **New!**, **Artists**, **Albums**, **Playlists**, plus a **Search** magnifier that opens an on-screen-keyboard-friendly box.
   - A virtualized grid of large covers. Albums already on the card show a green "On card" check. Albums in the basket show a "+ Going on" badge.
   - Artist tile → that artist's album grid. Album tile → album page with a big cover, a track list (optionally pick single tracks, but whole albums are the default), and one giant **Add to my card** / **Take off my card** toggle.
4. **My card panel** (always visible on the right, or a bottom sheet on small screens):
   - **Space meter:** a horizontal "fuel bar" with segments for already-on-card (solid), adding (striped green), removing (striped red-out) and other stuff (grey). The label is friendly: "Lots of room!", "Almost full", "Full!". A parent-only tooltip shows the GB. The space shown leaves out the safety margin and counts what is waiting to load.
   - Lists of "Adding" and "Taking off", each with an undo (x) button.
   - Giant primary button: **Put it on my card!** It is disabled with an explanation when the card is full or the server is offline and there is something to add.
   - If an item would exceed capacity, the add button shakes and shows "Card is full, take something off first!" and nothing is added.
5. **Syncing screen:** a full screen where covers "fly" into a card graphic, with one big progress bar (by bytes) and "Album 3 of 7: The Lion King". A persistent banner says **"Don't take the card out yet!"**. A Cancel button asks "Stop now? Songs already copied stay on your card".
5a. **What's on my card** (a tab next to Browse, also reachable by tapping the space meter): two shelves. **"My music"** lists albums the app put on the card, with covers. **"Other stuff on my card"** lists everything else found by the card scan, grouped by folder, showing tag-derived album/artist names and embedded art where available, otherwise a generic folder/file icon with the name. Every item has a big **Take off my card** toggle that adds it to the basket's "Taking off" list (with undo). Protected system items are not shown.
5b. **Playlist maker** (a "My playlists" tab):
   - **New playlist:** pick a name (type it, or tap a suggestion like "Road Trip", "Dance Party", "Bedtime"), an emoji/sticker and a color. The cover is an automatic 2x2 mosaic of the first four album covers, with the sticker on top.
   - **Adding songs:** every song row and album page gets a big **+ Playlist** button that opens "Which playlist?" (tiles, plus "New playlist"). Adding a whole album adds all its songs. A little confetti burst confirms it. Search results can be added directly.
   - **Editing:** big rows with cover, title and length. Reorder by drag, or with **Up/Down** buttons and keyboard shortcuts (the Pi 400 has no touchscreen). Remove with an undo toast. Shuffle button ("Mix it up!"). The total time shows as "about 47 minutes".
   - **Put it on my card:** the same toggle as albums. The space meter counts only songs not already on the card. Songs that are already on the card show a small green check.
   - Songs the kid's account can no longer see are shown greyed out ("not available any more") and skipped at sync.
6. **Card removed mid-sync:** a full-screen "Oops! Put the card back in to keep going". When the same `cardId` reappears, the sync resumes automatically.
7. **Done screen:** "All done! 42 songs on your card" with a big **Take my card out** button and a smaller **Pick more music**. (Taking a card out with changes not loaded asks first, and never refuses. With more than one card in, it asks which: see §3.8.) After a successful eject: "You can take the card out now!" with an animated hand. If eject fails: "Wait a sec... try again".
8. **Offline server:** a banner "Can't reach the music computer. You can still look and take songs off." Adding is disabled.

### 4.3 Parent / admin mode
- **Entry:** long-press (3 s) a small gear icon in a corner, then a 4 to 6 digit PIN on a big keypad. The PIN is created on first run and stored as an scrypt hash. Five wrong attempts trigger a 60 s cooldown. Recovery is to set `pin` to `null` in `settings.json` (docs/INSTALL.md); deleting the file would also lose every kid and source.
- **First-run wizard** (parent): Welcome → Create PIN → Find server (discovered list plus manual URL; cert trust prompt for self-signed) → Sign in (Quick Connect code shown large, or username/password) → Policy check (download and transcode allowed?) → Pick music libraries → Create kid profiles (name, avatar from a bundled set, color) → Player settings (pick a preset, see §5.3) → Done.
- **Sections:**
  - **Server:** URL, re-login, test connection, server version, refresh library now.
  - **Profiles:** add, rename or delete profiles, avatar and color, an optional separate Jellyfin login per profile.
  - **Cards:** list of known cards (from backups), claim/unclaim the inserted card, "reset card" (removes **only our files** plus the manifest, after a typed confirmation), trust a non-removable drive (shows device, size and label, with a big warning).
  - **Player and format:** player preset, transcode bitrate, copy-MP3-as-is threshold, ASCII-only filenames, folder layout, playlist format, embed art size, write `folder.jpg`.
  - **Behavior:** whether kids may remove items, whether claiming a card needs the PIN, max eligible drive size, Pi lite mode.
  - **Diagnostics:** view the last sync report, export a zip of logs and redacted settings, app version, check for updates.
  - **Settings import/export** (for setting up a second computer).

---

## 5. Sync engine details

### 5.1 Card layout

```
<card root>/
  Music/
    <AlbumArtist>/
      <Album> (<Year>)/
        01 - <Title>.mp3
        02 - <Title>.mp3
        folder.jpg                 (optional, off by default)
  Playlists/
    <Playlist Name>.m3u            (relative paths: ../Music/Artist/Album/01 - Title.mp3)
  .offline-syncer/
    manifest.json
    manifest.bak.json
    README.txt                     ("This card is managed by Tune Loader. Don't delete this folder.")
```

- "Various Artists" compilations go under `Music/Various Artists/<Album>/` with the track artist in the ID3 tag.
- Multi-disc albums use a single folder with filenames `1-01 - Title.mp3` (disc-track) when DiscCount > 1. This keeps the depth at 3 for players with depth limits.
- Playlist tracks reuse the album path when the album is also synced. Otherwise they still go to `Music/<Artist>/<Album>/` with only those tracks, recorded as owned by the playlist selection.
- Alternative layout preset "Flat albums": `Music/<Artist> - <Album>/` (depth 2) for very dumb players.

### 5.2 Filename sanitization (FAT32 and exFAT safe)

These are pure functions with heavy unit tests.
1. Unicode NFC normalization. If the "ASCII-only" option is on, transliterate (ä→ae, é→e, ß→ss, smart quotes→' ") and drop the rest. This needs a small built-in table; avoid heavy dependencies.
2. Replace `< > : " / \ | ? *` and control chars 0x00–0x1F and 0x7F with `_`. Collapse whitespace.
3. Strip leading and trailing spaces and dots (FAT rejects or strips trailing dots and spaces).
4. Reserved device names (case-insensitive, with or without extension): `CON PRN AUX NUL COM1–COM9 LPT1–LPT9`. Append `_`.
5. Truncate each component to **64 chars** (configurable, hard max 255 UTF-16 units) without splitting surrogate pairs. Keep the extension.
6. Total path relative to the card root is at most **180 chars**, which keeps Windows under MAX_PATH 260 even with `E:\`. If too long, shorten the album, then the artist, with a `~N` suffix. The album's folder leaves room for its longest song name, so an album stays in one folder; only a longer name that joins later is shortened itself.
7. Empty result becomes `Unknown`.
8. **Case-insensitive collision handling** (FAT is case-insensitive): dedupe within each directory by lowercased name, appending ` (2)`.
9. Paths are decided once at plan time and stored in the manifest, so they stay stable across syncs even if the sanitizer changes. A sanitizer change counts as a manifest schema migration, not a silent rename.

### 5.3 Transcoding rules (decided per track from `MediaSources[0]`)

| Source | Action |
|---|---|
| MP3, bitrate ≤ 320 kbps, sample rate ≤ 48 kHz | **Copy original** (`/Items/{id}/Download`), then rewrite tags |
| MP3 with a bad sample rate or bitrate (rare) | Transcode |
| FLAC, ALAC, WAV, AIFF, OGG, Opus, WMA, APE, WavPack | **Transcode on server** to MP3 CBR 320k, 44.1 kHz, stereo |
| AAC/M4A | Transcode by default. Copy if the player preset says it supports AAC. |
| Anything with `Size` missing or a codec unknown | Transcode |

- **Player presets** (data-driven JSON): "Generic cheap MP3 player" (default; MP3 only, ID3v2.3 + ID3v1, 300 px art, `.m3u`, ASCII off), "Very basic" (flat layout, ASCII on, no art, no playlists), "Modern player" (MP3 + AAC, 500 px art, `.m3u8` UTF-8). More presets once the models are known (Q6).
- **Tagging** (always, after download, in staging): strip existing tags and write **ID3v2.3** (the broadest compatibility; many cheap players don't read v2.4) plus **ID3v1.1** with title, artist, album, album artist (TPE2), track "n/total", disc, year, genre, and embedded cover (APIC, baseline JPEG, ≤ 300 px, ≤ 100 KB) using `node-id3`. Text encoding is UTF-16 with BOM in v2.3, and Latin-1 when ASCII-only is on.
- **Optional local ffmpeg** (Phase 7): only for when the server can't transcode (the policy is off or the server is overloaded). Use `ffmpeg-static`, which has linux arm/arm64 builds, or the system `ffmpeg` on a Pi (`apt install ffmpeg`).

### 5.4 Planning, idempotency and resume

- **Desired state** = the kid's selections (album, playlist and track IDs) expanded to tracks with planned paths.
- The **planner** is a pure function `plan(desired, manifest, cardScan) → {deletes[], adds[], keeps[], retags[]}`:
  - In the manifest, file exists, size matches, still desired: **keep**.
  - In the manifest, still desired, file missing or size mismatched (the kid deleted it on the player, or corruption): **re-add**.
  - In the manifest, no longer desired: **delete**, but only after the size check.
  - Desired but not in the manifest: **add**. If a file already sits at the planned path and is *not* in the manifest, it belongs to someone else: never overwrite it. Pick an alternate name with ` (2)`.
  - Files on the card that aren't in the manifest are ignored and count as "Other stuff".
- **Order:** all deletes first (to free space), then adds album by album, in the kid's basket order.
- **Write-ahead journal:** before writing file X, set `manifest.inProgress = {path, itemId, startedAt}` and persist. After a successful write, fsync and verify, add X to `files[]`, clear `inProgress` and persist. On startup or resume, if `inProgress` is set, delete that path (if inside the root) and redo it.
- **Manifest persistence:** write `manifest.tmp.json`, fsync, rename over `manifest.json`. Copy the previous version to `manifest.bak.json` every N=10 files and at the end. FAT rename isn't truly atomic, so on read: if `manifest.json` is missing or invalid, use `.tmp`, then `.bak`. If none will do, the `userData` backup is offered, not applied by itself; a list from a newer version, or one that can't be read, is left alone.
- **Re-running a completed sync is a no-op.** This is tested.

### 5.5 Write ordering for cheap players

Many players play in **FAT directory-entry order**, not alphabetically. So:
1. Download the whole album into **local staging** first (in parallel, 2 at a time), and tag it there.
2. Copy to the card **sequentially in track order**, straight to the final filename, so directory entries are created in play order.
3. Never write `.part` files on the card and rename them, because renames can reorder or relocate FAT entries.
4. Card writes use a single stream per file, then `fsync`, then close. Only one card write happens at a time.

Staging also means a slow or failed transcode never leaves half-written files on the card. Staging space needed is about one album (≤ 300 MB), which is fine on a Pi.

### 5.6 Verification and failure handling

- **After each file:** the `fs.stat` size equals the staged size. **After each load** the new songs are read back and compared (SHA-256): a worn-out or fake card can take a file, report the right size and still lose it. Reading straight after writing may be answered from the computer's memory, so the card is closed and opened again first (macOS `diskutil unmount`/`mount`, Linux `udisksctl`). A song that differs is taken off the card and its list, and the load ends with "This card isn't keeping your music". If something keeps the card from closing, the load still counts and the Done screen says it wasn't double-checked. Songs of a load that was cut short are checked with the next one, unless the app was closed in between. **Not on Windows**, which can't close and open a card without administrator rights. Transcoded streams have no Content-Length, so the staged file size is the source of truth. A truncated download is caught by comparing the duration (from the MP3 frame count, cheap to parse) with `RunTimeTicks` within ±2 s. An original that arrives whole (the stated size) is accepted whatever length the server states.
- **Download errors:** retry 3 times with backoff, then mark the track failed, continue with the rest, and show a summary like "2 songs couldn't be copied, try again later".
- **Card removed mid-sync:** `ENOENT`, `EIO`, `EROFS`, `ENODEV` or `EBUSY` on a card op, *or* a DeviceWatcher `removed` event, makes the engine pause and emit `cardLost`, and the UI shows "Put the card back". On `added` with the same `cardId`, resume from the journal. A timeout of 10 minutes leaves the job paused but resumable from the Home screen ("Finish putting music on Maya's card?").
- **ENOSPC:** stop adds, keep the manifest consistent, and tell the kid "Card got full. Some songs didn't fit". Then recompute the space meter from the real `statfs`.
- **App crash or power loss:** the next launch finds `inProgress` on that card or staging leftovers, cleans up and offers to resume.
- **macOS junk:** write `.metadata_never_index` at the card root to stop Spotlight indexing. After sync, delete any `._<name>` AppleDouble files that sit next to files we own. Also delete `.fseventsd` and `.Trashes` only if empty. This matters because cheap players list `._01 - Song.mp3` as broken tracks.
- **Linux mount options:** if a vfat mount uses `flush`, writes are slow but safe. Otherwise we rely on fsync plus eject.

### 5.7 Manifest format (`.offline-syncer/manifest.json`)

```json
{
  "schema": 1,
  "app": { "name": "offline-syncer", "version": "0.3.0" },
  "cardId": "6f1c2b9e-0c7e-4b8a-9a52-3f0f3c1d2a11",
  "owner": { "profileId": "p-maya", "name": "Maya", "avatar": "fox", "color": "#FF7A00" },
  "server": { "id": "a1b2c3...", "name": "Home Jellyfin" },
  "createdAt": "2026-12-09T18:00:00Z",
  "updatedAt": "2026-12-10T08:12:44Z",
  "volumeHint": { "uuid": "1234-ABCD", "fs": "vfat", "sizeBytes": 31914983424 },
  "layout": { "preset": "generic-mp3", "musicRoot": "Music", "asciiOnly": false, "sanitizerVersion": 1 },
  "selections": [
    { "type": "MusicAlbum", "id": "e3f...", "name": "The Lion King", "addedAt": "..." },
    { "type": "Playlist",   "id": "9ab...", "name": "Car Songs",     "addedAt": "..." }
  ],
  "files": [
    {
      "path": "Music/Elton John/The Lion King (1994)/01 - Circle of Life.mp3",
      "itemId": "77c...",
      "ownedBy": ["MusicAlbum:e3f..."],
      "size": 7012345,
      "sha1": "optional",
      "source": { "container": "flac", "etag": "..." },
      "output": { "codec": "mp3", "bitrate": 320000, "transcoded": true },
      "writtenAt": "..."
    }
  ],
  "playlists": [ { "id": "9ab...", "path": "Playlists/Car Songs.m3u" } ],
  "inProgress": null
}
```

- A file's `ownedBy` can hold several selections (album plus playlist). It is deleted only when `ownedBy` becomes empty.
- The schema is validated with zod, and migrations are keyed on `schema`.

### 5.8 Free-space estimation
- **Copy-original tracks:** `MediaSources[0].Size`, plus about 120 KB for the art tag and about 4 KB of tag overhead.
- **Transcoded tracks:** `RunTimeTicks / 1e7 * bitrate / 8 * 1.01`, plus the art and tag overhead.
- Round each file up to the cluster size (32 KB default for FAT32 cards of 16 to 32 GB, read from `statfs.bsize`).
- **Available** = `statfs.bavail * bsize` + sizes of the files we're deleting − safety margin (max(2%, 64 MB)).
- Before sync, the engine re-checks and refuses to start if the plan doesn't fit. Live accounting during sync uses the real staged sizes.

---

## 6. Testing and packaging

### 6.1 Testing without hardware
- **Unit (Vitest):** sanitizer (table-driven: reserved names, Unicode, collisions, length), planner (every state combination), size estimator, `assertInside`, DriveSafety classifier, and lsblk/diskutil/PowerShell parsers (fed with **recorded JSON/plist fixtures** from real machines, including a Pi with `mmcblk0` root, a Mac with a built-in SD slot, and Windows with a USB reader), manifest read/migrate/recover.
- **Mock Jellyfin:** a small Fastify/MSW fake server with fixtures recorded from a real 12.4 server: users, views, albums, tracks with MediaSources, images, and download and stream endpoints that serve tiny generated MP3/FLAC files. The stream endpoint omits Content-Length on purpose.
- **Real Jellyfin integration (CI, Linux):** a `jellyfin/jellyfin` Docker container started with a scripted setup (the startup wizard API: `/Startup/Configuration`, `/Startup/User`, `/Startup/Complete`, then add a library via `/Library/VirtualFolders`) over a test library of **generated** tracks (ffmpeg sine tones, tagged, mixed FLAC/MP3/M4A, Unicode and illegal-char titles, multi-disc). Tests run login, browse, download and transcode end to end.
- **Fake removable drives:** `OFFLINE_SYNCER_FAKE_DEVICES` (see §3.5). Playwright E2E drives the full kid flow: insert (mkdir), claim, add albums, sync, remove the dir mid-sync, recreate it, resume, then verify the files and manifest.
- **Real FAT32 behavior:**
  - **Linux CI:** `truncate -s 256M card.img && mkfs.vfat -F 32 card.img && udisksctl loop-setup -f card.img`, or `sudo mount -o loop,uid=$(id -u)`. Tests run against the real vfat, including case-insensitive collisions, ENOSPC with a 32 MB image, and illegal names.
  - **macOS:** `hdiutil create -size 256m -fs "MS-DOS FAT32" -volname TESTCARD card.dmg && hdiutil attach card.dmg` mounts under `/Volumes`. This also checks `._` cleanup.
  - **Windows:** a VHD via `New-VHD`/`diskpart` is optional and manual. Use a real USB stick for release QA.
- **Fault injection:** a wrapper around `fs` in the engine (`CardFs` interface) that can throw EIO/ENOSPC/ENOENT after N bytes. Used in unit tests of the resume logic.

### 6.2 CI build matrix (GitHub Actions)

> **Superseded (2026-12-10):** release packaging moves to Woodpecker; see `docs/CI-WOODPECKER.md`. GitHub Actions keeps the PR and push checks.

| Job | Runner | Outputs |
|---|---|---|
| lint, typecheck, unit | ubuntu-24.04 | n/a |
| integration (Docker Jellyfin, loopback FAT32) | ubuntu-24.04 | n/a |
| e2e (Playwright Electron, xvfb) | ubuntu-24.04, windows-latest, macos-14 | n/a |
| package win | windows-latest | NSIS `.exe` (x64; arm64 optional) |
| package mac | macos-14 | `.dmg` universal (x64+arm64) |
| package linux x64 | ubuntu-24.04 | AppImage, `.deb` |
| package linux arm64 | **ubuntu-24.04-arm** (native; free for public repos, check availability for private) or cross from x64 | AppImage, `.deb` |
| package linux armv7l | ubuntu-24.04 (cross; possible only because there are **no native modules**) | `.deb` (AppImage optional) |
| smoke arm64 | ubuntu-24.04-arm: install the `.deb` and launch with `--smoke-test` under xvfb, which exits 0 after the window loads | n/a |

- Releases happen on tag `v*` to GitHub Releases, with `latest*.yml` for electron-updater.
- A CI guard fails the build if `node_modules` contains any `.node` binary (it scans for native addons).

### 6.3 Testing on a Pi
- Hardware: Pi 4 (4 GB) and Pi 5, 64-bit Raspberry Pi OS (Bookworm, and Trixie when available) with desktop. One 32-bit image for armv7l.
- Install with `sudo apt install ./offline-syncer_x.y.z_arm64.deb`. Note that AppImage on Pi OS needs `libfuse2` (`sudo apt install libfuse2`, or `libfuse2t64` on newer releases), which is one reason `.deb` is preferred there.
- Pi OS now defaults to Wayland (labwc). Test both the default and `--ozone-platform-hint=auto`.
- Measure cold start (target under 8 s on a Pi 4), memory (target under 400 MB), scrolling through 500 album covers (target smooth with virtualization), and a 1 GB sync wall time.
- **Mandatory safety test:** confirm the boot `mmcblk0` is never listed, using a USB card reader and also the Pi's own SD slot.
- Remote debugging is available via `--remote-debugging-port=9222` from a laptop over SSH tunnel.

### 6.4 Packaging specifics
- electron-builder config: `appId`, `productName`. Linux targets `deb` and `AppImage` for `x64, arm64, armv7l`, plus `.desktop` and icon sizes (the Pi menu category is AudioVideo). Windows target `nsis` (per-user install, no admin). Mac target `dmg` (universal).
- Linux `.deb` dependencies: `udisks2`, `util-linux`, `libnss3`, `libgtk-3-0`, `libasound2` (or `libasound2t64` on Trixie/Ubuntu 24.04; use an OR-dependency).
- Signing: unsigned by default (Q19). Hooks are ready for `notarize` (Apple ID plus app-specific password in CI secrets) and Azure Trusted Signing.
- Auto-update: on for NSIS, AppImage and signed DMG. For `.deb`, a "new version available" banner with a link (parent mode).

---

## 7. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Writing to the wrong drive (especially the Pi boot SD or an external backup disk) | Catastrophic | Multi-rule DriveSafety (§3.6), max size cap, write confinement with `assertInside`, delete-only-manifested-files with a size check, no format feature, fixture tests for the Pi's `mmcblk0`, and a manual Pi safety test in the release checklist |
| Player is MTP, not mass storage | The feature doesn't work for that player | Ask in Q6/Q7. A card reader is the supported path. MTP is a possible later project (libmtp on Linux only, so not worth it) |
| Player plays in FAT entry order, or needs FAT32/ASCII | Songs out of order, or not visible | Sequential writes in track order from staging (§5.5), presets, ASCII option, filesystem warning |
| Server transcode strips tags and has no Content-Length | No metadata on the player, wrong progress | Always retag locally. Byte-agnostic progress by estimate, then correct from the staged size |
| Jellyfin API drift (12.x minor releases; future removals of obsolete endpoints) | Broken browse or download | Use `@jellyfin/sdk`, the modern auth header only, a version check on connect, and a CI integration test against the pinned `jellyfin/jellyfin:12.4` image plus `latest` (allowed to fail, as an early warning) |
| User policy disallows download or transcode | Sync fails | Policy check in the setup wizard with exact instructions. Fallback `/Audio/{id}/stream?static=true` for originals |
| Electron is too heavy on a Pi 3 or 32-bit | Sluggish UI | Pi lite mode (no animations, smaller thumbnails 200 px, a stricter virtualization window). Document Pi 4 or newer. Tauri stays a fallback |
| Native-module creep breaks armv7 builds | ARM releases blocked | A CI guard against `.node` files, and pure-JS dependencies only |
| `safeStorage` without a keyring on Pi | Token stored weakly | Accept it for a LAN media token, log a warning, and use restricted per-kid Jellyfin users (least privilege) |
| Card pulled mid-write, card corruption | Partial files, bad manifest | Journal, fsync, size verify, manifest `.tmp`/`.bak` plus a `userData` backup, auto-resume, never `.part` renames on the card |
| macOS `._` files and Spotlight on the card | Ghost tracks on the player | `.metadata_never_index` and cleanup of `._*` next to owned files |
| Windows eject unreliable | Kid pulls the card before the flush | fsync per file plus a final flush, so pulling after "Done" is safe even if eject fails. The message stays friendly |
| Windows PowerShell polling cost | CPU spikes, slow detection | 5 s interval, re-poll on focus, one persistent PowerShell child process reading commands from stdin (optimization) |
| Unsigned builds scare parents or get blocked | Install friction | Clear install docs per OS, and optional signing later |
| Library changes on the server (album re-ripped, IDs change) | Orphaned files on cards | Re-identify by itemId first. If an itemId is gone, keep the files and mark the selection "missing on server". The kid can still remove it. Relink automatically by **MusicBrainz release ID** (rips are Picard-tagged, Q4), falling back to album name + artist in parent mode |
| Kid frustration (full card, offline server) | Bad experience | Always explain *what to do next*, with undo everywhere and no dead ends |

---

## 8. Phased TODO list

### Phase 0: Decisions and scaffolding
- [x] **Record answers to the open questions** in `docs/DECISIONS.md`. *Done when:* every Q1–Q23 has a chosen answer, even if it's the default.
- [ ] **Innioasis Y2 hands-on check** (Q6 unknowns): note the card's filesystem as shipped/formatted by the Y2; plug the Y2 in over USB and see if it mounts as a drive (mass storage) or MTP; copy 3 tagged MP3s in reversed write order and see how it sorts; check that a VBR MP3 shows the right length and seeks correctly; test a 1000 px vs 500 px embedded cover; import a hand-made relative-path `.m3u`. *Done when:* `presets/innioasis-y2.json` is updated with the findings and Q6's "still unknown" list is resolved.
- [x] **Scaffold the Electron + electron-vite + React + TS project** with strict TS, ESLint, Prettier and Vitest. *Done when:* `npm run dev` opens a window that says "Hello", and `npm test` runs one passing test.
- [x] **Security baseline:** contextIsolation, sandbox, CSP, preload with a typed `window.api`, single-instance lock. *Done when:* the renderer can't `require`, and a typed IPC ping-pong test passes.
- [x] **Shared types package** (`src/shared/`): IPC contract types, zod schemas for settings and manifest. *Done when:* main and renderer import the same types and schema tests pass.
- [x] **Persistence utility** `atomicWriteJson(path, data)` (tmp, fsync, rename) and `readJsonWithFallback`. *Done when:* unit tests cover a crash between steps (simulated) and recovery from `.bak`.
- [x] **Logging** with electron-log (rotation) and an IPC log bridge. *Done when:* main and renderer logs land in `userData/logs`.
- [x] **CI skeleton**: lint, typecheck and unit on ubuntu. Native-addon guard script. *Done when:* CI is green on a PR and the guard fails if a `.node` file is introduced. *(Workflow and guard written and verified locally; "green on a PR" pending until a GitHub remote exists.)*

### Phase 1: Jellyfin connect and browse
- [x] **Docker Jellyfin dev fixture**: `scripts/dev-jellyfin.sh` starts a container, runs the startup wizard via API, creates two restricted kid users with different library access, and generates a test music library with ffmpeg (FLAC/MP3/M4A, Unicode titles, multi-disc, compilation). *Done when:* one command gives a browsable server at localhost:8096.
- [x] **JellyfinService: connect** with `/System/Info/Public`, version gate and serverId. *Done when:* the app rejects a 10.11 fixture with a friendly "please update" message and accepts 12.4.
- [ ] **HTTPS via `net.fetch`** (Q3): axios adapter for `@jellyfin/sdk` built on Electron `net.fetch`, plus the parent-mode CA-pin fallback. *Done when:* the app connects to a dev Jellyfin behind nginx with a cert from a throwaway private CA, (a) trusted in the OS/NSS store and (b) untrusted but pinned in the app; an unpinned untrusted cert shows a friendly "can't verify this server" message.
- [ ] **UDP discovery as a hint only** on port 7359 with a 2 s timeout; prefer the server's Published Server URL, otherwise ask for the HTTPS address. *Done when:* a unit test passes using a fake UDP responder and the wizard never saves a plain `http://` discovered address without the parent confirming it.
- [x] **Login via AuthenticateByName** with token stored via safeStorage. *Done when:* restarting the app stays logged in, and a bad password shows a friendly error.
- [ ] **Per-profile Jellyfin accounts** (Q2): one token per kid profile, the active account follows the inserted card, library cache keyed by userId. *Done when:* with the two dev-fixture kid users, inserting kid A's card shows only A's libraries, swapping to kid B's card shows only B's, and neither token reaches the renderer.
- [ ] **`ContentSource` interface** (Q9) with `JellyfinSource` as its first implementation; library, planner and downloader depend only on the interface, and manifest items carry `source` + server ID. *Done when:* a fake second source in tests can feed albums through the planner with no Jellyfin-specific code involved.
- [x] **Verify the SDK against Jellyfin 12.4** *(done: SDK 1.0.2 is generated from 12.3.0; all calls pass integration tests on 12.4)*: check `@jellyfin/sdk` 1.0.x covers every endpoint we use with non-obsolete parameters; if not, generate a typed client from the 12.4 `/api-docs/openapi.json`. *Done when:* a typecheck plus an integration test against the 12.4 container pass for every call in §3.2.
- [ ] **Quick Connect login** (`POST /QuickConnect/Initiate` only). *Done when:* the parent approves the code in the Jellyfin web UI and the app logs in.
- [x] **Policy check** through `/Users/Me` for download and transcode permissions. *Done when:* the wizard shows a specific fix-it message when either is disabled.
- [ ] **Library fetch**: views (music only), album artists, all albums, written to the `library.json` cache. *Done when:* a cold fetch of 500 fixture albums takes under 3 s and a warm start renders from cache with no network.
- [x] **Per-album track fetch** with MediaSources, cached per album. *Done when:* opening an album shows its tracks with durations and per-track size and format available in main.
- [x] **`jfimg://` image protocol** with disk cache and LRU cap. *Done when:* covers load in the renderer without the token ever appearing in the renderer, and the second launch loads them from disk.
- [x] **Basic browse UI** (unstyled) *(done 2026-12-09 with a temporary kid picker in place of card detection; 500-album smoothness still to measure)*: tabs for Artists/Albums/New!/Playlists, a virtualized grid, album page. *Done when:* you can reach every fixture album in at most 3 clicks and scrolling 500 covers is smooth on a laptop.
- [x] **Playlists browse** via `/Playlists/{id}/Items`. *Done when:* fixture playlists list their tracks.
- [x] **Search.** *Done when:* typing "lion" finds the album and the artist.
- [x] **Offline mode**: the server is unreachable, so the app browses from cache and shows a banner. *Done when:* the app starts and browses with the container stopped.

### Phase 2: Device detection and safety
*Order (Q21): macOS adapter and ejector first, then Linux (Pi), then Windows.*
- [x] **`DeviceProvider` interface plus `FakeDeviceProvider`** driven by an env var. *Done when:* creating or removing a fake dir emits added/removed events within 2 s.
- [x] **Linux adapter** (lsblk JSON parse plus statfs). *Done when:* the parser passes fixtures for Ubuntu with a USB reader, a Pi with an `mmcblk0` root plus a USB reader, and a Pi with a second SD in a USB reader. *Done 2026-12-10 with hand-built fixtures in the real lsblk format (checked against util-linux 2.41 output); still needs a run on the actual Pi 400.*
- [x] **macOS adapter** (diskutil plist). *Done when:* fixtures pass for a USB reader, the built-in SD slot and an hdiutil FAT image, and a manual test detects a real card.
- [ ] **Windows adapter** (PowerShell CIM). *Done when:* fixtures pass for a DriveType 2 reader and a USB reader reported as DriveType 3, and a manual test detects a real card. *Progress 2026-12-10: adapter, eject and fixture tests done (`adapters/windows.ts`, hand-built fixtures); the manual test on a real Windows PC is still open.*
- [x] **DriveSafety classifier** implementing all rules in §3.6, with a reason string per rejection. *Done when:* table tests cover the system disk, Pi boot SD, a 2 TB external, a read-only card, NTFS and a trusted override.
- [x] **`assertInside` write confinement.** *Done when:* tests reject `..` traversal, absolute paths, symlink escapes (realpath) and other drive letters on Windows.
- [x] **DeviceWatcher** (polling, diffing, debounce) with IPC events to the renderer. *Done when:* the UI "Insert card" screen switches within 3 s of a real card insert on all 3 desktop OSes. *(macOS + fake devices done 2026-12-09; Linux/Windows adapters pending)*
- [ ] **Unmounted card helper (Linux):** offer `udisksctl mount`. *Done when:* a card with automount disabled can be opened from the app. *Progress 2026-12-10: built ("📂 Open card" button, `LinuxDeviceProvider.mount`); needs a check on a Pi with automount off.*
- [ ] **Ejector** for all OSes. *Done when:* eject works on a real card on Ubuntu, a Pi, macOS and Windows, and a busy-drive failure shows a retry message.

### Phase 3: Sync MVP
- [x] **Filename sanitizer** (§5.2) with ASCII option. *Done when:* more than 40 table tests pass, including reserved names, trailing dots, surrogate pairs, length limits and case collisions.
- [x] **Path planner**: album and tracks mapped to card paths (multi-disc, compilations, flat preset). *Done when:* snapshot tests over the fixture library are stable. *Done 2026-12-10 (`test/integration/planPaths.test.ts`, Y2/very-basic/ASCII snapshots).*
- [x] **Card manifest module**: create/claim, read with fallback chain, write atomically, `userData` backup, schema v1. *Done when:* tests for a corrupted, missing or `.tmp`-only manifest recover correctly.
- [x] **Space estimator** (§5.8). *Done when:* the estimate for the fixture library is within 5% of the actual synced size. *Done 2026-12-10 (`test/integration/estimate.test.ts`): the audio estimate is within 0.24% across the 23 fixture tracks. The total never under-estimates; the fixed 124 KB per-track tag/art allowance dominates the 6-second fixtures but is about 1.5% of a real 4-minute song.*
- [x] **Sync planner** (a pure function, §5.4). *Done when:* tests cover add, keep, delete, re-add of a missing file, foreign file at the target path, a shared `ownedBy`, and a no-op second run.
- [x] **Transcode decision** per track (§5.3). *Done when:* the table test across codecs, bitrates and presets passes.
- [x] **Downloader** (Download vs stream.mp3, retries, staging, concurrency 2). *Done when:* the fixture album with FLAC and MP3 downloads to staging, with FLAC tracks arriving as MP3.
- [x] **Tagger**: ID3v2.3 + v1.1 + embedded 300 px art via node-id3. *Done when:* `ffprobe` on the output shows correct tags and art, and a v2.4-only source gets rewritten as v2.3.
- [ ] **Truncation check**: compare MP3 frame duration with `RunTimeTicks`. *Done when:* a deliberately cut download is detected and retried.
- [x] **Card writer** *(verified on an hdiutil FAT32 image: names, track order, no-op re-run)* with sequential track-order copy, fsync, size verify, journal, and a manifest update per file. *Done when:* on a loopback FAT32 image, `ls -U` (directory order) matches track order.
- [x] **CardScanner**: walk the whole card (no symlink following, skip protected items), group non-manifest files by folder, read ID3 tags and embedded art for audio, record size and mtime. *Done when:* a fixture card with app files, foreign MP3 albums, loose files and system folders produces the expected "My music" / "Other stuff" split, and protected items never appear. *Done 2026-12-10 (`cards/otherStuff.ts`); embedded cover art for other stuff is not shown yet (icons instead).*
- [x] **Remove "other stuff"** operation (§3.6 rules a–e). *Done when:* tests show it deletes only picked, scanned, unchanged, unprotected paths inside the mount; a path changed since the scan, a symlink pointing outside the card, and a protected item are all refused.
- [x] **Deletes** that only remove manifest files with a size match, then `rmdir` empty dirs. *Done when:* a test with a foreign file inside an album dir leaves that file and the dir intact.
- [ ] **SyncEngine in utilityProcess** with progress events, pause, resume and cancel. *Done when:* the UI stays responsive (no frame above 100 ms) during a 1 GB sync on a laptop. *Deferred 2026-12-10:* tagging plus the duration scan cost about 1–6 ms of CPU per 12.8 MB track on the Mac, and the renderer draws in its own process, so the engine stays in main for now. Each sync logs main-process lag (p99/max); revisit if the Pi 400 log shows more than 100 ms.
- [x] **Card-removal handling and auto-resume.** *Done when:* an E2E test that removes the fake dir mid-file and restores it finishes with a valid card and no duplicate or partial files.
- [x] **ENOSPC handling.** *Done when:* syncing too much to a 32 MB loopback image stops cleanly with a consistent manifest and a friendly summary.
- [x] **Startup recovery**: stale staging cleanup and `inProgress` resume offer. *Done when:* killing the app mid-sync and relaunching offers to finish, and finishing succeeds.
- [x] **Playlist writer** (`.m3u` relative paths, encoding per preset). *Done when:* the fixture playlist file references existing paths and plays on the real player (manual).
- [x] **macOS junk cleanup** and `.metadata_never_index`. *Done when:* no `._*` files remain next to owned files after a sync on an hdiutil FAT image.
- [ ] **Innioasis Y2 preset** (Q6) as the default preset. *Done when:* the planner and tagger output for the fixture library matches the Y2 preset (MP3s copied as-is, FLAC at 256k, v2.3 tags with track numbers, 500 px art, `.m3u` UTF-8 relative).
- [ ] **First real-hardware test**: sync 3 albums to the kids' actual player card. *Done when:* the albums play in the correct order with correct titles and art on the real player.

### Phase 4: Kid-friendly UI polish
- [ ] **Design system**: colors, type scale, 64 px targets, button and tile components, reduced-motion support. *Done when:* a Storybook-like demo page shows all components (use the frontend-design skill for direction).
- [x] **Insert card screen** with illustration and multi-card picker. *Done when:* both states show correctly with fake devices.
- [x] **Whose card? claim flow.** *Done when:* claiming writes the owner to the manifest and the greeting uses the owner's color and name.
- [ ] **Basket ("My card" panel)** with add/remove, undo and badges on tiles. *Done when:* every action is undoable and the state survives an app restart (persisted per cardId in `userData`).
- [x] **"What's on my card" view** with "My music" and "Other stuff on my card" shelves and Take-off toggles (§4.2 step 5a). *Done when:* on a fake card with foreign files, a kid can find and stage removal of a foreign album and a loose file, undo one, sync, and see only the other removed. *Done 2026-12-10 as a shelf in the My card tab (E2E `otherStuff.spec.ts`).*
- [ ] **Space meter** with segments, friendly labels and full-card shake. *Done when:* it's impossible to add past capacity and the meter matches the estimator. *Progress (2026-12-10):* picks that don't fit are refused (estimate stored per selection, `sync/budget.ts`); the meter shows on-card and coming segments. Still to do: the shake and friendlier labels.
- [ ] **Syncing screen** with flying covers, progress bar and "don't remove" banner. *Done when:* progress moves smoothly and is accurate within 5% by bytes.
- [x] **"Put the card back" screen** with automatic resume. *Done when:* the E2E removal test passes through the real UI.
- [ ] **Done and eject screens.** *Done when:* the full kid flow works with only mouse or touch and no text input.
- [ ] **Friendly error catalog**: map every engine error code to kid text plus an action. *Done when:* no raw error string can reach the kid UI (a test asserts that unknown codes map to a generic friendly message).
- [ ] **i18n scaffolding** (all strings in `locales/en.json`). *Done when:* a pseudo-locale run shows no hard-coded strings.
- [ ] **Playlist service** (main): list, create, rename, delete, add, remove by entry ID, move, using the kid's token; refuses duplicate songs (12.4 entry IDs equal track IDs); offline draft queue that replays when the server is back. *Done when:* integration tests against the 12.4 container cover every operation, including a rejected duplicate and a replay after a simulated outage. *Progress 2026-12-10: every operation works with the kid's token (`test/integration/playlists.test.ts`). Found that 12.4 does **add** duplicate songs, so the app skips songs already in the playlist itself. Kids can't edit each other's playlists. Still to do: the offline draft queue.*
- [ ] **Playlist maker UI** (§4.2 step 5b): name suggestions, sticker and color, auto mosaic cover, + Playlist from songs/albums/search, drag and Up/Down reordering, undo, shuffle, total time. *Done when:* the younger kid can make a 5-song playlist using only the mouse, and the older kid can reorder it with the keyboard, in the usability session. *Progress 2026-12-10: built (`screens/Playlists.tsx`): name ideas, new playlist from the Playlists tab or the add menu, add a whole album or single songs (album page and search), ▲▼ reordering that works from the keyboard, take out, rename, delete with an in-app confirm, one-step undo, total time. E2E `playlists.spec.ts`. Not built yet: stickers and colors, drag to reorder, shuffle. The usability session with the kids is still to come.*
- [ ] **Playlist sync**: playlists as selections in the planner (partial albums, shared `ownedBy`, playlist order), `.m3u` written per playlist. *Done when:* tests cover a playlist that overlaps a synced album, removing the playlist (only its exclusive songs are deleted), a reordered playlist (`.m3u` rewritten, no re-copy) and an unavailable song (skipped, reported).
- [ ] **Y2 playlist import guide** on the Done screen. *Done when:* the guide appears only when a playlist was added or changed, and the steps match the real Y2.
- [ ] **Song preview** (Q22): `jfaudio://` protocol proxy with Range support, ▶ on songs and albums, mini player bar, volume cap and clip-length settings, auto-pause on sync. *Done when:* a song starts within 2 s on the Mac over the nginx HTTPS URL, seeking works, the token never appears in the renderer, and it plays on the Pi 400. *Progress 2026-12-10: built: `jfaudio://` passes Range through and copies back only safe headers (`library/preview.ts`); ▶ on every song row; a mini player bar; stops when a load starts. E2E plays FLAC and MP3. 2026-12-24: volume and clip length are on the Settings page. Still open: ▶ on album tiles, nginx and Pi timing checks.*
- [ ] **Usability session with the kids** (observe and take notes). *Done when:* the top 5 issues are logged as follow-up tasks.

### Phase 5: Parent mode
- [x] **PIN creation and entry** (scrypt hash, long-press gear, lockout). *Done when:* a wrong PIN 5 times triggers a 60 s cooldown and the PIN is never stored in plain text. *Done 2026-12-10 (`app/parentLock.ts`, E2E `pin.spec.ts`). Main enforces the PIN for server and kid changes; unlocking lasts 10 minutes or until Done is pressed. Instead of a long-press on a gear icon, the plain Grown-ups button opens the PIN pad.*
- [ ] **First-run wizard** (PIN → server → login → policy → libraries → profiles → preset). *Done when:* a fresh install reaches the kid UI with no file editing.
- [ ] **Profiles management** (add, edit, delete, avatar, color, optional per-profile Jellyfin login). *Done when:* two profiles with different logins see different libraries.
- [ ] **Player and format settings** (preset, bitrate, ASCII, art size, playlists, folder.jpg). *Done when:* changing a setting changes the planned output of the next sync, and existing files stay unless parent mode's "re-encode card" runs. *Progress 2026-12-24: the Settings page has the preset (for new cards) and the bitrate; the preset decides the rest.*
- [ ] **Cards page**: list cards, unclaim, reset (our files only, typed confirmation), trust a drive. *Done when:* reset on a card with foreign files removes only manifest files and the manifest.
- [ ] **Self-signed HTTPS trust** (fingerprint pin via `setCertificateVerifyProc` scoped to the server host). *Done when:* the app connects to a self-signed test server after parent approval and refuses when the fingerprint changes.
- [ ] **Diagnostics export** (logs plus redacted settings zip). *Done when:* the zip contains no token or PIN hash.
- [ ] **Settings import/export.** *Done when:* exporting on machine A and importing on machine B gives a working setup after re-login.
- [ ] **Optional PIN gates for removal** (both off by default, Q13). *Done when:* with a gate on, pressing sync with gated removals shows the PIN keypad; a correct PIN removes them; cancel drops only those removals and the rest of the sync runs; enforced in main, not just the UI.
- [ ] **Permission toggles** (kids may remove, claim needs PIN). *Done when:* each toggle is enforced in main, not just hidden in the UI.

### Phase 6: Packaging and platforms
*Order (Q21): macOS local build first, then the Pi 400 `.deb`, then Windows and Ubuntu.*
- [ ] **macOS removable-volume permission handling**: detect a denied "removable volume" privacy permission and show a parent-facing hint with the System Settings path. *Done when:* with access denied, the app explains how to fix it instead of showing an empty card.
- [ ] **electron-builder config** for all targets, icons and the `.desktop` file. *Done when:* local builds produce installers on each OS. *Progress 2026-12-10: `electron-builder.yml`, icon in `resources/`. Built locally: a universal unsigned DMG and the arm64 .deb. The packaged Mac app passes `test/e2e/packaged.spec.ts` (`TUNE_LOADER_PACKAGED=…`). Windows and Ubuntu builds are not tried yet.*
- [ ] **CI packaging matrix** (§6.2), including linux arm64 native and armv7l cross. *Done when:* tagging `v0.1.0` publishes all artifacts to a draft GitHub Release. *Replaced 2026-12-10 by the Woodpecker plan in `docs/CI-WOODPECKER.md` (release builds at home, PR checks on GitHub Actions).* *Built 2026-12-10: `.woodpecker/release.yml` (manual pipeline) and the `scripts/release/` uploader; verified locally except the Windows step. Waiting for the repo to be added to the home Woodpecker server.*
- [ ] **ARM smoke test job** (`--smoke-test` flag). *Done when:* the arm64 job installs the `.deb` and the app launches and exits 0. *Progress 2026-12-10: checked by hand in an arm64 Debian 13 container: `apt install` of the .deb pulls in udisks2, and the app starts under xvfb with the Linux card provider and no errors. The CI job is not written yet.* *Built 2026-12-10: `--smoke-test` flag (E2E-tested for exit 0 and 1) and `docs/ci/pi-smoke.yml`, which passed locally on arm64 Docker against a real draft release. Goes live once the Pi agent exists.*
- [ ] **Windows installer** (per-user NSIS) plus SmartScreen install notes. *Done when:* a fresh Windows 11 VM installs, runs and syncs to a USB stick.
- [ ] **macOS DMG** plus unsigned install notes (right-click > Open, or System Settings > Privacy & Security > Open Anyway). *Done when:* a fresh macOS install runs it and syncs to a card.
- [ ] **Ubuntu `.deb` and AppImage.** *Done when:* both run on Ubuntu 24.04, and the deb pulls in udisks2.
- [ ] **Pi 64-bit `.deb`** (Pi 4 and Pi 5, Bookworm, and Trixie when available). *Done when:* cold start is under 8 s, RAM under 400 MB, a full sync succeeds, the boot SD is never listed, and eject works.
- [x] **Pi 32-bit armv7l `.deb`** (best effort). *Done when:* it installs and completes one sync, or limitations are documented. *Resolved 2026-12-10: not possible. Electron 45 publishes Linux builds only for x64 and arm64 (no armv7l download exists), so 32-bit Raspberry Pi OS is unsupported; INSTALL.md says to use the 64-bit OS (any Pi 3 or newer can run it).*
- [ ] **Pi lite mode** auto-suggested on ARM with 2 GB RAM or less. *Done when:* the toggle disables animations and reduces thumbnail size, and scrolling 500 albums is acceptable on a Pi 4 2 GB.
- [ ] **Auto-update** (electron-updater) for NSIS, AppImage and DMG (if signed), plus an update banner for `.deb`. *Done when:* v0.1.0 updates to v0.1.1 on Windows and AppImage. *Progress 2026-12-10: the update banner is done (Grown-ups screen, published GitHub releases only, the right installer per OS and architecture). electron-updater for NSIS and AppImage is not started.*
- [ ] **INSTALL.md** for each OS, including Jellyfin user setup steps (one restricted user per kid, library access, parental rating, download and transcode permissions, Quick Connect). *Done when:* a second adult sets everything up from the doc alone. *Progress 2026-12-10: `docs/INSTALL.md` covers Jellyfin user setup, Mac, Pi, Ubuntu and Windows. Not yet checked on real machines.*
- [ ] **Optional signing** (Apple notarization, Azure Trusted Signing), wired up but disabled without secrets. *Done when:* builds succeed both with and without secrets.

### Phase 7: Nice-to-haves
- [ ] **Audiobookshelf support** (Q9): `AudiobookshelfSource` (login per kid, libraries, items, covers, file download), an "Audiobooks" tab in the kid UI, and an audiobook layout preset. First test whether the Y2 plays `.m4b` with chapters; if not, transcode to MP3 per chapter (needs the local ffmpeg item). *Done when:* a kid can put a book from Audiobookshelf on the same card as their music and it plays on the Y2 in `Audiobooks/<Author>/<Title>/` with chapters in order.
- [ ] **Local ffmpeg fallback** (system ffmpeg on Linux, `ffmpeg-static` elsewhere). *Done when:* sync works with the server transcode policy disabled.
- [ ] **"Sort my card" tool** (FATSort-style: rewrite directory order for existing folders). *Done when:* a card with scrambled order plays correctly after the tool runs.
- [x] **Per-track picking UX** (select single songs). *Done when:* a kid can put 3 songs from an album on the card and the meter is accurate. *Done 2026-12-24 (`sync/pickTracks.ts`).*
- [ ] **"Favorites" shelf** using Jellyfin favorites (`IsFavorite` filter) per kid user. *Done when:* favorites marked in Jellyfin show as a shelf.
- [ ] **Relink missing items** after a server re-scan: match by MusicBrainz release/track IDs first, then by album and artist name. *Done when:* the re-ripped fixture album is relinked without re-copying unchanged files.
- [ ] **Persistent PowerShell worker on Windows** for cheaper polling. *Done when:* idle CPU drops measurably and detection latency is at most 2 s.
- [ ] **Second language** (for example German). *Done when:* the whole kid UI and the wizard are translated.
- [ ] **Y2 over USB via MTP** (only if the Phase 0 check shows the Y2 is MTP-only). Spike first: `libmtp` CLI tools (`mtp-*`) via child_process on Linux/macOS and PowerShell + Windows Portable Devices on Windows, keeping the no-native-modules rule. *Done when:* a spike syncs one album to a Y2 over USB on the Pi 400, or the item is dropped with a written reason.
- [ ] **"Make room" suggestions** (Q14): when an add doesn't fit, offer a short list of things to take off that would free enough space: least recently added first, then albums not changed in the longest time, never items added in the current session. The kid picks; nothing is removed automatically. *Done when:* on a full fake card, adding a large album shows suggestions that free enough space, and accepting one stages exactly that removal with undo.
- [ ] **Kiosk mode** (fullscreen, no window controls, quit via parent PIN) for a dedicated family Pi. *Done when:* a kid can't leave the app without the PIN.

---

### Critical Files for Implementation
Greenfield project; these are the files to create first, relative to the repo root:
- src/main/devices/driveSafety.ts (eligibility rules, `assertInside`)
- src/main/devices/adapters/{linux,macos,windows,fake}.ts (OS drive detection)
- src/main/jellyfin/jellyfinService.ts (auth, browse, download/stream URLs via `@jellyfin/sdk`)
- src/sync/{planner,sanitize,manifest,engine}.ts (pure planner and sanitizer, manifest I/O, utilityProcess engine)
- electron-builder.yml (targets: nsis, dmg, AppImage/deb for x64/arm64/armv7l)
