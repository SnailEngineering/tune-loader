# Installing Tune Loader

Tune Loader is unsigned (PLAN Q19), so each computer asks once whether to trust it.

## 1. Set up Jellyfin for the kids (once)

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

Tune Loader checks both settings in step 4 when you add a kid and warns you if either is off.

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

1. Type your Jellyfin address (for example `https://jellyfin.home.example`).
2. Add each kid: name, animal, color, and their Jellyfin username and password (typed once by
   you; the kid never needs it).
3. Grown-ups → **Set a PIN** so kids can't change these settings.
4. Put a card in, pick whose it is, and start choosing music.

## Where things are

|                   | Mac                                         | Linux / Pi              | Windows                 |
| ----------------- | ------------------------------------------- | ----------------------- | ----------------------- |
| Settings and logs | `~/Library/Application Support/Tune Loader` | `~/.config/Tune Loader` | `%APPDATA%\Tune Loader` |
| Logs              | `…/logs/main.log`                           | same                    | same                    |

Jellyfin sign-ins are stored encrypted with the OS keychain where there is one. On a Pi without
a desktop keyring they are only obfuscated; they are media-server tokens for the home network.
