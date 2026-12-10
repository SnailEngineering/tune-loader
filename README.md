# Tune Loader

A kid-friendly desktop app for picking music from a [Jellyfin](https://jellyfin.org) server and
loading it onto microSD cards for offline MP3 players (built around the Innioasis Y2).

- Each kid signs in with their own restricted Jellyfin account; the app shows only what that
  account can see.
- Pick albums, songs or playlists; FLAC is converted to MP3 on the server and tagged locally.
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

Integration tests need a local Jellyfin 12.4 (`npm run dev:jellyfin`, then
`npm run test:integration`).

## License

MIT
