# Installing Tune Loader

Tune Loader is unsigned (PLAN Q19), so each computer asks once whether to trust it.

## 1. Get your music ready (once)

Tune Loader can use Jellyfin, Plex, a plain folder, or several of these. Follow the part you need.

### Jellyfin

Do this in the Jellyfin web dashboard, as an administrator.

1. **One Jellyfin user per kid** (Dashboard → Users → +). Tune Loader shows exactly what that
   account can see, so restrictions you set here are the restrictions in the app.
2. On each kid's user, under **Access**: tick only the music libraries they should see.
3. Under **Parental control** (optional): a maximum rating, blocked tags, or allowed tags.
4. On the same user page, these must be ticked, or loading cards fails:
   - **Allow media downloading**
   - **Allow audio playback that requires transcoding** (FLAC is converted to MP3 on the
     server; Jellyfin 12.4 makes 256 kbps MP3s)
5. Leave **Is administrator** off for kids.

Two kids can't use the same Jellyfin user: Jellyfin would sign the first one out.

Tune Loader checks both settings in step 4 when you add a kid and warns you if either is off.

### Plex

1. Add each kid to your **Plex Home** (Plex settings → Users & Sharing) and share only the music
   libraries they should see.
2. Allow **downloads** for them. Tune Loader warns you if they are off.
3. The computer needs internet access: Plex sign-in goes through plex.tv.

### A folder

1. Any folder of music works, best with one folder per album. Tune Loader reads the tags and never
   changes your files.
2. For a network drive, **connect it on this computer first** (Finder → Go → Connect to Server, the
   Files app, or Explorer), then pick the folder in Tune Loader.
3. To show a kid only some of it, keep their music in its own top-level folder. This hides the rest
   in Tune Loader; it doesn't protect the files.

### Audiobookshelf (audiobooks)

1. Make one Audiobookshelf user per kid, with only the libraries they should see.
2. Turn on **Can Download** for them.
3. In Tune Loader: Grown-ups → **Add music or audiobooks** → Audiobookshelf, then **Add audiobooks**
   next to the kid.

Songs and books from Plex, folders and Audiobookshelf are converted to MP3 on this computer with **ffmpeg**. The Mac and
Windows apps include it, and the `.deb` installs it. With the AppImage, install it yourself
(`sudo apt install ffmpeg`).

## 2. Install the app

### Mac

1. Open `Tune Loader-<version>-universal.dmg` and drag **Tune Loader** to Applications.
2. The first time, right-click Tune Loader → **Open** → **Open**. (Or: System Settings →
   Privacy & Security → "Tune Loader was blocked" → **Open Anyway**.)
3. If macOS asks whether Tune Loader may access **removable volumes**, click **Allow**. Without
   it the app can't see cards.

### Raspberry Pi (Raspberry Pi OS, 64-bit)

Tune Loader needs the **64-bit** Raspberry Pi OS (Electron no longer makes 32-bit ARM builds).
Check with `uname -m`: it must print `aarch64`. If it prints `armv7l`, reinstall the 64-bit OS
with Raspberry Pi Imager (any Pi 3, 4, 400 or 5 can run it).

```sh
sudo apt install ./tune-loader_<version>_arm64.deb
```

`apt` also installs `udisks2`, which opens and ejects cards. Start Tune Loader from the menu
(Sound & Video). Cards in a USB card reader open by themselves on the Pi desktop; if one
doesn't, the app shows an **Open card** button. The SD card the Pi runs from is never offered
as a music card.

### Ubuntu

`sudo apt install ./tune-loader_<version>_amd64.deb`, or run the AppImage.

### Windows

Run `Tune Loader Setup <version>.exe` (installs just for you, no admin). If SmartScreen
says "Windows protected your PC", click **More info** → **Run anyway**.

## 3. First start

1. Choose where your music is: type your Jellyfin address (for example
   `https://jellyfin.home.example`), sign in to Plex in your browser, or pick a folder. You can add
   more later under Grown-ups → **Add music**.
2. Add each kid: name, animal, color, and their account (Jellyfin username and password, Plex Home
   user, or folders). You do this once; the kid never needs it.
3. Grown-ups → **Settings** → **Set a PIN** so kids can't change these settings.
4. Put a card in, pick whose it is, and start choosing music.

While a card loads you can use other apps: Tune Loader's icon shows how far it is, and a notification
says when it is done. On a Mac you can even close the window. The Mac app isn't signed, so macOS may
not show the notification; the Dock icon bounces instead.

## If you forget the grown-ups PIN

The PIN can't be looked up, only taken out. Kids, music sources, sign-ins and cards all stay.

1. **Quit Tune Loader.** On a Mac use Tune Loader → **Quit** (⌘Q): closing the window isn't enough.
   Edited while it runs, the file is written over.
2. **Open the settings folder:**
   - **Mac:** in Finder, Go → **Go to Folder…**, and type `~/Library/Application Support/Tune Loader`.
   - **Windows:** press Windows+R and type `%APPDATA%\Tune Loader`.
   - **Linux and Raspberry Pi:** in the Files app press Ctrl+L and type `~/.config/Tune Loader`.
3. **Copy `settings.json`** to your desktop, in case something goes wrong. (Windows may show it as
   just `settings`. Leave `settings.json.bak` alone.)
4. **Open `settings.json` in a plain text editor:** TextEdit, Notepad or Text Editor. Find the part
   that looks like this:

   ```json
   "pin": {
     "algo": "scrypt",
     "salt": "…",
     "hash": "…",
     "N": 16384,
     "r": 8,
     "p": 1
   },
   ```

   Replace all of it with this one line, comma included, and save:

   ```json
   "pin": null,
   ```

5. **Start Tune Loader.** Grown-ups opens without a PIN, and offers to set a new one.

If it still asks for the old PIN, or Tune Loader says it couldn't read its old settings, there was a slip
in the edit and it went on without that file. Quit it, put your copy from step 3 back in the folder, and
do step 4 again.

## If your settings are gone

If Tune Loader says it **couldn't read its old settings**, `settings.json` and its backup are damaged, or
the disk couldn't be read just then. Cards and music are fine.

1. **Quit Tune Loader, restart the computer, and open it again.** Until you set something up, the old
   file is left as it is.
2. Still gone, and you have a backup of the computer? Quit Tune Loader and put `settings.json` from the
   backup in the settings folder (step 2 above says where that is).
3. Otherwise set it up again, with the **same music and the same names** for the kids. Tune Loader then
   knows their cards again, and playlists they made here are back.

What it couldn't read is kept beside it as `settings.unreadable-<date>.json`. A kid's playlists for a
music folder are kept the same way, inside its `playlists` folder. Sign-ins never are: if those can't be
read, sign the kids in again under Grown-ups.

## Where things are

|                   | Mac                                         | Linux / Pi              | Windows                 |
| ----------------- | ------------------------------------------- | ----------------------- | ----------------------- |
| Settings and logs | `~/Library/Application Support/Tune Loader` | `~/.config/Tune Loader` | `%APPDATA%\Tune Loader` |
| Logs              | `…/logs/main.log`                           | same                    | same                    |

Jellyfin, Plex and Audiobookshelf sign-ins are stored encrypted with the OS keychain where there is one. On a Pi without
a desktop keyring they are only obfuscated; they are media-server tokens for the home network.
