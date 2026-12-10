# Plan: release builds on Woodpecker CI

Status: **built 2026-12-10; your Woodpecker server isn't connected yet.** Covers PLAN Phase 6
"CI packaging matrix", "ARM smoke test job" and the update banner. It replaces the GitHub Actions
packaging matrix in PLAN §6.2.

## 0. Decisions (2026-12-10)

1. **Forge:** your Woodpecker server already uses GitHub.
2. **Trigger:** the server is home-only, so no webhooks reach it. Releases are **manual pipelines**
   (Run pipeline → branch `main`), as for your other apps. `.woodpecker/release.yml` only matches
   `event: manual`, so pushes to this repo start nothing in Woodpecker.
3. **Pi 400 agent:** optional. `docs/ci/pi-smoke.yml` is ready to move into `.woodpecker/` once an
   arm64 agent exists.
4. **Mac DMG:** built on your Mac with `npm run release:mac`.

## Setting it up (your side)

1. **Token:** GitHub → Settings → Developer settings → Fine-grained tokens → Generate. Choose
   repository access **Only select repositories: tune-loader**, and the permission **Contents:
   Read and write**. Nothing else is needed.
2. **Woodpecker:** add the repo `SnailEngineering/tune-loader`. In its settings:
   - **Secrets:** add `github_release_token` with the token, limited to the `manual` event;
   - **Project:** "require approval" = all forks; leave **Trusted** off.
3. **Release:** set `"version"` in package.json (for example `0.1.0`), commit and push, wait for
   GitHub Actions to go green. Then Woodpecker → tune-loader → **Run pipeline** → `main`. When it
   finishes, run `npm run release:mac` on the Mac, then publish the draft on GitHub.
4. **Pi agent (optional):** install `woodpecker-agent` on the Pi with the Docker backend and
   `WOODPECKER_AGENT_LABELS=platform=linux/arm64`, then
   `git mv docs/ci/pi-smoke.yml .woodpecker/pi-smoke.yml`.

## Verified locally (2026-12-10)

With `woodpecker-cli exec` and Docker on the Mac, against the real GitHub repo:

- `release.yml` without the Windows step: check, Linux packaging, then a draft `v0.0.1` with
  the amd64 and arm64 `.deb` and both AppImages.
- `pi-smoke.yml` on native arm64 Docker: downloaded the arm64 `.deb` from the draft, installed it
  on Debian 13 (it pulled in udisks2) and printed `smoke ok`.
- `npm run release:mac` added the DMG to the same draft. The test draft was then deleted, and no
  tag was ever created.
- **Not verified:** the Windows step. Wine crashes under x86 emulation on Apple silicon
  (`anon_mmap_fixed` assertion), after electron-builder had prepared the installer. It should work
  on the x86 VM; the first real run will show.

## 1. Who does what

| Job                                                    | Where                     | Trigger                      |
| ------------------------------------------------------ | ------------------------- | ---------------------------- |
| Format, types, lint, unit tests, build                 | GitHub Actions (existing) | every push and pull request  |
| E2E (macOS)                                            | GitHub Actions (existing) | every push and pull request  |
| Jellyfin integration tests                             | GitHub Actions (new job)  | every push                   |
| **Pi arm64 `.deb`, Ubuntu `.deb` + AppImage, Windows** | **Woodpecker, x86 agent** | **release (manual or tag)**  |
| **Install and launch smoke test on real ARM**          | **Woodpecker, Pi agent**  | **after the Linux packages** |
| macOS DMG                                              | your Mac                  | `npm run release:mac`        |
| Publish the release (makes it public)                  | you, on GitHub            | after everything is attached |

Why this split:

- **Pull requests never run on home hardware.** The repo is public, so anyone can open a PR with
  arbitrary code. GitHub's free runners handle all PR checks, and Woodpecker never sees
  `pull_request` events. (Keep "require approval for fork PRs" on anyway.)
- **The integration tests stay on GitHub.** `scripts/dev-jellyfin/setup.mjs` starts Jellyfin with
  `docker run` and mounts generated music into it. That works as-is on GitHub's Ubuntu runners.
  In Woodpecker it would need a service container that can see files from the workspace (§8).
- **Releases are built at home**, where secrets and build caches already live. Nothing there depends
  on GitHub's paid minutes.

## 2. Release flow

```
you: bump version in package.json, commit, push        (GitHub Actions goes green)
you: Woodpecker → tune-loader → Run pipeline (branch main)
  └─ release.yml (x86 agent)
       check ──► package-linux ─┐
             └─► package-win ───┴─► upload  (creates DRAFT release v<version>, attaches files)
  └─ pi-smoke.yml (Pi agent, depends_on: release)
       download arm64 .deb from the draft ──► apt install ──► launch under xvfb ──► check log
you: npm run release:mac       (builds DMG, attaches it to the same draft)
you: GitHub → Releases → draft → Publish     (GitHub creates tag v<version> now)
app: "New version available" banner appears for everyone
```

A draft release is invisible to the update banner and to the public, so nothing ships until you
press Publish.

## 3. Pipelines (draft)

Woodpecker v3 syntax. Pin images to digests when building this; the tags below are for reading.

### `.woodpecker/release.yml`

```yaml
when:
  - event: manual
    branch: main
  - event: tag # only if webhooks can reach the server (Q2)
    ref: refs/tags/v*

labels:
  platform: linux/amd64

steps:
  - name: check
    image: node:24-bookworm
    commands:
      - npm ci
      - node scripts/release-version.mjs check # tag (if any) must equal package.json
      - npm run check
      - npm run build

  - name: package-linux
    image: electronuserland/builder:22
    depends_on: [check]
    commands:
      - npx electron-builder --linux --publish never # deb arm64/x64 + AppImage

  - name: package-win
    image: electronuserland/builder:wine
    depends_on: [check]
    commands:
      - npx electron-builder --win --publish never

  - name: upload
    image: node:24-bookworm
    depends_on: [package-linux, package-win]
    environment:
      GITHUB_TOKEN:
        from_secret: github_release_token
    commands:
      - node scripts/release-upload.mjs release/*.deb release/*.AppImage release/*.exe
```

### `.woodpecker/pi-smoke.yml`

```yaml
when:
  - event: [manual, tag]
depends_on: [release]
labels:
  platform: linux/arm64 # the Pi 400 agent

steps:
  - name: smoke
    image: debian:trixie
    environment:
      GITHUB_TOKEN:
        from_secret: github_release_token
    commands:
      - apt-get update && apt-get install -y nodejs xvfb xauth
      - node scripts/release-download.mjs --arch arm64 --to /tmp/pkg
      - apt-get install -y /tmp/pkg/tune-loader_*_arm64.deb
      - useradd -m kid
      - su kid -c 'xvfb-run -a "/opt/Tune Loader/tune-loader" --smoke-test --no-sandbox'
```

Workflows on different agents don't share a workspace. So the Pi downloads the `.deb` from the
draft release instead of reading the x86 agent's files.

## 4. Repo changes this needs

- **`scripts/release-version.mjs`**: prints `v<package.json version>`. `check` fails if
  `CI_COMMIT_TAG` is set and differs, or if a _published_ release with that tag already exists.
- **`scripts/release-upload.mjs`**: GitHub REST with `fetch`, no new dependencies. It finds or
  creates the **draft** release `v<version>` (target: the commit being built) and uploads each file,
  replacing an asset with the same name. Used by Woodpecker and by `release:mac`.
- **`scripts/release-download.mjs`**: fetches one asset from the draft (needs the token, because
  drafts are private).
- **`--smoke-test` flag** in `src/main/index.ts`: start, load the renderer, list cards once, write
  "smoke ok" to the log, then exit with code 0. Any error exits with code 1. This is PLAN's ARM smoke
  item.
- **`npm run release:mac`**: `package:mac`, then `release-upload.mjs release/*.dmg`. It gets the
  token from `gh auth token` locally, so no new secret is needed on the Mac.
- **Update banner** (main): on start and every 24 h, call
  `GET https://api.github.com/repos/SnailEngineering/tune-loader/releases/latest`. It needs no
  token and skips drafts. If the release is newer, show the grown-ups banner with a link to the
  right download for this OS and architecture.
- **GitHub Actions**: add an `integration` job (Ubuntu: `npm run dev:jellyfin`, then
  `npm run test:integration`). Remove the packaging matrix from PLAN §6.2.

## 5. Secrets and server settings

| Name                   | What                                                                                   | Allowed events  |
| ---------------------- | -------------------------------------------------------------------------------------- | --------------- |
| `github_release_token` | fine-grained GitHub token, **only this repo**, permission **Contents: read and write** | `manual`, `tag` |

- Repo settings in Woodpecker:
  - leave **trusted** off: the pipelines need no privileged mode and no host volumes;
  - "require approval": **all forks**;
  - pull-request events: not enabled.
- An optional Electron download cache would need a host volume, which means "trusted". Without it,
  each release downloads about 100 MB of Electron per target. That's fine for a few releases a
  month, so skip the cache.
- The token can't reach anything but this repo's releases and contents. Rotate it yearly.

## 6. Agents

- **x86 agent** (the existing Docker VM): `platform=linux/amd64`. Needs roughly 6 GB free disk per
  run for the Electron downloads, the Wine image (~3 GB, pulled once) and the outputs.
- **Pi 400 agent** (optional): `woodpecker-agent` with the Docker backend, `platform=linux/arm64`,
  `WOODPECKER_MAX_WORKFLOWS=1`. It only installs and launches the app, which takes about a minute.
  It never builds.

## 7. Alternative considered: GitHub Actions for everything

The repo is public, so GitHub Actions is free and includes macOS runners and native arm64 Linux
runners. It could build every installer, the DMG included, with no home setup and no token
handling. Woodpecker is still the plan because you asked for it and already run it. It keeps release
builds and the release token at home, and it gives real Pi hardware tests. If keeping Woodpecker
running turns out to be a chore, the packaging steps in §3 map one to one onto an Actions matrix.
A hybrid also works: Woodpecker for Linux and Windows, plus an Actions macOS job that only builds
and uploads the DMG to the draft.

## 8. Risks

| Risk                                                            | Mitigation                                                                                                                                                     |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webhooks can't reach the home server                            | Manual "Run pipeline" is the default trigger (Q2)                                                                                                              |
| Fork PR runs code on home machines                              | No `pull_request` events in Woodpecker; approval required for forks                                                                                            |
| Wine NSIS build differs from a Windows-built one                | Same electron-builder and NSIS version; check on a real Windows PC before the first public release                                                             |
| AppImage arm64 built on x86 fails                               | Drop AppImage arm64; the `.deb` is the Pi path anyway                                                                                                          |
| Integration tests ever need to move to Woodpecker               | Use a `jellyfin` service plus a step that writes the generated library into the shared workspace; verify that services see the workspace on your version first |
| Release asset name clashes between Woodpecker and `release:mac` | One upload script; distinct names per OS and architecture (already the case)                                                                                   |

## 9. Todo list

- [ ] **Answer the open questions** (§0). _Done when:_ forge, trigger, Pi agent and Mac route are
      decided here.
- [ ] **Connect Woodpecker to the GitHub repo.** _Done when:_ the repo shows in Woodpecker, a
      manual run of a hello-world pipeline succeeds, and "require approval" is set to all forks.
- [ ] **Release scripts** (`release-version`, `release-upload`, `release-download`) with unit
      tests that use a mocked `fetch`. _Done when:_ a dry run against a throwaway draft creates the
      draft, replaces an asset on re-upload and deletes nothing.
- [ ] **`--smoke-test` flag.** _Done when:_ `tune-loader --smoke-test` exits 0 on the Mac build and
      exits 1 when the renderer fails to load (forced in a test).
- [ ] **`.woodpecker/release.yml`.** _Done when:_ a manual run on main produces a draft release
      `v0.1.0` with the arm64 and amd64 `.deb`, the AppImages and the Windows installer.
- [ ] **Pi agent plus `.woodpecker/pi-smoke.yml`.** _Done when:_ the Pi job installs the `.deb`
      from the draft, the app logs "smoke ok" and the job is green. Breaking the `.deb` on purpose
      turns it red.
- [ ] **`npm run release:mac`.** _Done when:_ the DMG appears on the same draft next to the
      Woodpecker files.
- [ ] **Integration job on GitHub Actions.** _Done when:_ it runs the 12.4 tests on every push.
- [ ] **Update banner.** _Done when:_ an app at 0.1.0 shows the banner after 0.1.1 is published,
      not while 0.1.1 is still a draft. The link opens the right file for the OS and architecture.
- [ ] **First public release v0.1.0**, after the Y2 and Pi hands-on checks. _Done when:_ published,
      and installed on the Mac and the Pi from the release page by following INSTALL.md.
