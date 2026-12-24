# Tune Loader

A kid-friendly desktop app for picking music and loading it onto microSD cards for offline MP3
players (built around the Innioasis Y2).

- Music comes from [Jellyfin](https://jellyfin.org), [Plex](https://www.plex.tv), or a plain folder
  on this computer, a drive or a network share. Use one, or several.
- Audiobooks come from [Audiobookshelf](https://www.audiobookshelf.org), one file per chapter, in the
  player's audiobook folder.
- Each kid sees only what their own Jellyfin or Plex Home account can see, or the folders you pick.
- Pick albums, audiobooks or playlists (put single songs in a playlist); FLAC and other formats
  become MP3s with tags and covers the player can read.
- Shows what's already on the card, lets kids remove anything, and resumes if the card is pulled.
- Kid playlist maker, song previews, and a grown-ups PIN for settings.
- Runs on macOS, Linux (including Raspberry Pi) and Windows.

**Install:** see [docs/INSTALL.md](docs/INSTALL.md). **Design and roadmap:** [PLAN.md](PLAN.md).

## Develop

```sh
npm ci
npm run dev            # run the app
npm run check          # format, types, lint, unit tests
npm run package:mac    # or package:pi / package:linux / package:win
```

Integration tests need Docker: `npm run dev:jellyfin`, `npm run dev:plex`, `npm run dev:audiobookshelf`, then
`npm run test:integration`. Converting songs in development needs `ffmpeg` installed.

How the sources and the card format work: [docs/SOURCES.md](docs/SOURCES.md).

## License

MIT
