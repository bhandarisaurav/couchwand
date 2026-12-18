# Couchwand

[![CI](https://github.com/bhandarisaurav/couchwand/actions/workflows/ci.yml/badge.svg)](https://github.com/bhandarisaurav/couchwand/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/bhandarisaurav/couchwand)](https://github.com/bhandarisaurav/couchwand/releases)
[![License: MIT](https://img.shields.io/github/license/bhandarisaurav/couchwand)](LICENSE)
[![Stars](https://img.shields.io/github/stars/bhandarisaurav/couchwand)](https://github.com/bhandarisaurav/couchwand/stargazers)
[![Docker pulls](https://img.shields.io/docker/pulls/sauravbhandari/couchwand)](https://hub.docker.com/r/sauravbhandari/couchwand)
![Visitors](https://visitor-badge.laobi.icu/badge?page_id=bhandarisaurav.couchwand)

A self-hosted web remote for Apple TV. Open it on your phone, add it to your home screen, and
it works like an app. It runs in Docker and uses [pyatv](https://pyatv.dev) and
[aiohttp](https://docs.aiohttp.org).

On iPhone and iPad, Apple's own remote in Control Center is the better choice. Couchwand is for
everything else: Android phones, desktops, tablets and guests' phones, with nothing to install
and pairing done in the browser.

<p>
  <img src="docs/screenshots/remote-light.jpg" width="24%" alt="Remote, light theme">
  <img src="docs/screenshots/apps-light.jpg" width="24%" alt="App launcher, light theme">
  <img src="docs/screenshots/more-light.jpg" width="24%" alt="Sleep timer, audio output, profiles and casting, light theme">
  <img src="docs/screenshots/setup-light.jpg" width="24%" alt="Pairing in the browser, light theme">
</p>
<p>
  <img src="docs/screenshots/remote-dark.jpg" width="24%" alt="Remote, dark theme">
  <img src="docs/screenshots/apps-dark.jpg" width="24%" alt="App launcher, dark theme">
  <img src="docs/screenshots/more-dark.jpg" width="24%" alt="Sleep timer, audio output, profiles and casting, dark theme">
  <img src="docs/screenshots/setup-dark.jpg" width="24%" alt="Pairing in the browser, dark theme">
</p>

- **Touchpad**: swipe to move (long swipes move several steps), tap to select, hold for the
  context menu
- **Buttons**: Back (hold for the top menu), Home (hold for Control Center), Play/Pause,
  previous/next, skip back/forward, volume (hold to repeat), power on/off, plus Screensaver,
  Control Center, App switcher and Mute
- **Type**: send text to whichever text field is open on the TV. The tab pulses when the TV is
  waiting for text. Recent searches are one tap away, and Paste reads the phone's clipboard
  (HTTPS only).
- **Apps**: list and filter the installed apps, with icons from the App Store, tap to launch.
  Recently used apps come first; star an app to pin it to the main screen.
- **Now playing**: title, show/episode or artist, app, progress and artwork (or the app's icon
  when the app publishes no artwork, as YouTube does), updated live. Drag the progress bar to
  seek; shuffle and repeat toggles appear for music. While a phone or computer mirrors its
  screen, the card says "Screen mirroring" (tvOS reports no title or progress for it).
- **Volume level**: when the TV reports its volume (sound going to AirPlay speakers or a
  HomePod), the percentage shows between the volume buttons with a slider under it, and Mute
  appears. With HDMI-CEC volume (the TV's own volume) tvOS does not report the level, so only
  the buttons show.
- **Sleep timer**: turn the TV off after 15/30/60/90 minutes or when the current show ends
- **Audio output**: send the TV's sound to AirPlay speakers or HomePods, or back to the TV
- **Profiles**: list the tvOS user profiles and switch between them
- **Cast a link**: play a video or audio URL on the TV over AirPlay. On Android, links shared to
  the installed app land here (see [Install as an app](#install-as-an-app)).
- **Scenes**: one tap runs several steps, for example power on, open an app, wait, set the
  volume
- **Several Apple TVs**: tap the TV's name in the header to switch between paired TVs
- **Wake**: when the remote cannot reach the TV, the power button sends a Wake-on-LAN packet
  and reconnects
- **Setup in the browser**: find Apple TVs, pair with the PIN shown on the TV, choose which TV
  to control, forget a TV.
- **Light and dark themes**: follows the system setting by default; the half-circle button in
  the header cycles System → Light → Dark, and each browser remembers its choice
- Optional access token, mobile-first layout, adjustable touchpad step, keyboard shortcuts on
  desktop (arrows, Enter, Esc, Space)

Features the TV does not support at the moment (seek while nothing plays, a volume level with
HDMI-CEC volume, and so on) are hidden rather than shown as broken buttons.

## Requirements

- Docker with Compose, on **Linux**. The container uses host networking so it can find the
  Apple TV with mDNS. Docker Desktop on macOS or Windows does not give containers the host's
  network in the same way; there, set `TV_HOST` to the Apple TV's IP.
- The Docker host on the **same LAN (same subnet)** as the Apple TV. mDNS does not cross
  routers or VLANs without a reflector.
- An Apple TV running tvOS. Pairing needs the TV switched on, so you can read the PIN.

## Quick start

No clone needed: the image is on GHCR (`ghcr.io/bhandarisaurav/couchwand`) and Docker Hub
(`sauravbhandari/couchwand`), for amd64 and arm64.

```sh
mkdir couchwand && cd couchwand
curl -fsSLO https://raw.githubusercontent.com/bhandarisaurav/couchwand/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/bhandarisaurav/couchwand/main/.env.example -o .env
# optional: edit .env to set REMOTE_TOKEN, PORT
docker compose up -d
```

Without Compose, the same with plain `docker run` (add `-e REMOTE_TOKEN=...` and the other
settings from [Configuration](#configuration) as needed):

```sh
docker run -d --name couchwand --network host --restart unless-stopped \
  -e HOME=/data -v "$PWD/data:/data" \
  ghcr.io/bhandarisaurav/couchwand:latest
```

To build the image yourself, Docker can build straight from the repo without a clone:

```sh
docker build -t couchwand https://github.com/bhandarisaurav/couchwand.git
```

then use `couchwand` in place of `ghcr.io/bhandarisaurav/couchwand:latest` above. With a clone,
`docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build` builds and starts
it in one step.

Open **`http://couchwand.local:8095`** on your phone or computer. The server announces that name
on your network (mDNS), so you don't need its IP. If the name doesn't open (some older Android
phones don't support `.local` names), use `http://<docker-host-ip>:8095`; the server also prints
both addresses when it starts (`docker compose logs couchwand`). Docker Desktop on macOS or
Windows keeps the container in a VM, so there `couchwand.local` does not work: turn on host
networking in Docker Desktop and open `http://localhost:8095` on that computer.

On first run the setup screen opens by itself:

1. Your Apple TV appears in the list. If it doesn't, type its IP address under
   "Not listed?".
2. Tap **Pair**. A PIN appears on the TV; type it on your phone.
3. Tap **Pair now playing** and type the second PIN. This step is optional: without it the
   remote works, but cannot show what is playing.
4. The remote connects. The dot at the top turns green.

Open setup again any time with the sliders icon in the header.

## Configuration

Set these in `.env` (see `.env.example`):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8095` | Port the web remote listens on. With host networking this is a port on the host. |
| `REMOTE_TOKEN` | empty | Access token. Empty means no login. See [Security](#security). |
| `TV_ID` | empty | Pin one Apple TV by identifier. Overrides the choice made in the UI and hides "Use this TV". |
| `TV_HOST` | empty | The Apple TV's IP. Use it when mDNS discovery does not work. |
| `APP_ICONS` | `on` | Show app icons, looked up on the App Store. `off` keeps letter tiles and makes no outside requests. See [App icons](#app-icons). |
| `APP_ICONS_COUNTRY` | `us` | App Store country searched first (`ca`, `gb`, ...). The US store is always tried as a fallback. |
| `PUID` / `PGID` | `1000` | Owner of `./data` and the user the app runs as. |
| `LOG_LEVEL` | `INFO` | Python log level (`DEBUG` shows pyatv detail). |
| `BIND` | `0.0.0.0` | Address to listen on. |

After changing `.env`, run `docker compose up -d`.

## Data

Everything the app keeps is in `./data`, bind-mounted at `/data` (`HOME=/data` in the
container):

| File | Contents |
|---|---|
| `data/.pyatv.conf` | pyatv `FileStorage`: pairing credentials for each Apple TV. |
| `data/icons/` | Cached app icons (`<bundle-id>.img`); `<bundle-id>.none` marks apps with no App Store icon, retried after a week. Safe to delete. |
| `data/couchwand.json` | Which paired TV the remote uses (set by "Use this TV" or the last Companion pairing), its MAC address for Wake-on-LAN, pinned apps, recently used apps and scenes. |

Per-browser settings (theme, touchpad step, recent searches) live in the browser's
`localStorage`, not on the server.

**The credentials are secrets**: anyone holding them can control your Apple TV from the LAN.
`data/` and `.env` are git-ignored; keep them that way. Back up `./data` to avoid pairing again
after a rebuild.

On start the entrypoint creates `./data` if needed and `chown`s it to `PUID:PGID`, then drops
root.

## Security

- **No token** (default): anyone who can reach the port can use the remote and its setup
  page, including pairing and forgetting TVs. That is usually fine on a trusted home LAN.
- **With `REMOTE_TOKEN`**: each browser asks for the token once and then remembers it for
  about a year (an HttpOnly, SameSite=Strict cookie holding a value derived from the token,
  not the token). You can also sign in with a link: `http://<host>:8095/?token=<token>`.
  Scripts can send `Authorization: Bearer <token>`.
- Cross-site WebSocket connections and setup requests are refused (Origin check, JSON-only
  setup API), with or without a token.
- Without a token, the server only answers when it is opened by IP address, `localhost`, a
  single-label name or a name ending in `.local`, `.lan`, `.home.arpa` or `.internal`. This
  blocks DNS rebinding, where a website points its own domain at your server. To use any other
  domain name (for example through a reverse proxy), set `REMOTE_TOKEN`.
- Do not expose the port to the internet. For remote access use a VPN (WireGuard, NetBird,
  Tailscale) or a reverse proxy with its own authentication, and set `REMOTE_TOKEN`.

## App icons

The Apple TV only reports each app's name and bundle ID (for example `com.netflix.Netflix`),
not its icon. With `APP_ICONS=on` the server looks each bundle ID up with Apple's public
[iTunes Lookup API](https://performance-partners.apple.com/search-api)
(`https://itunes.apple.com/lookup?bundleId=...&country=...`), downloads the icon and caches it in
`data/icons/`. Each app is looked up once; the phone never contacts Apple directly.

- **What leaves your network**: the bundle IDs of your installed apps, sent to Apple from the
  server's IP. Nothing else. Set `APP_ICONS=off` to turn it off.
- **Apps without an icon** keep a coloured letter tile: Apple's built-in apps (TV, Settings,
  Photos, Arcade, ...) are not in the App Store, and some apps exist only in other countries'
  stores. Set `APP_ICONS_COUNTRY` to your store.
- To refetch icons, delete `data/icons/`.

## Using the extra features

All of these are in the **More** tab unless noted.

- **Sleep timer**: pick a duration, or **End of show** to turn the TV off when playback ends
  (stopping, or reaching the last two seconds; it gives up after 6 hours). A banner on the main
  screen shows the countdown and has **Cancel**. The timer runs on the server, so it works
  with the phone locked.
- **Audio output**: **Choose speakers** lists the TV and the other AirPlay receivers on the
  network. Tick the ones to play on and **Apply**; **TV only** puts the sound back on the TV.
- **Profiles**: **Show profiles** lists the tvOS user profiles; **Switch to** changes profile.
  With one profile there is nothing to switch.
- **Cast a link**: paste an `http(s)` link to a video or audio file or stream (for example an
  `.mp4` or `.m3u8`). The Apple TV fetches it itself, so it must be reachable from the TV. Web
  pages (a YouTube page, say) do not work; use a direct media link. **Stop** ends it.
  Casting is a pyatv AirPlay feature, and **recent tvOS versions may refuse it**: the TV
  accepts the link but does not play it, and the remote then says so. Screen Mirroring from an
  iPhone always works. Casting takes over the TV, so whatever was playing stops.
- **Scenes**: **New scene**, give it a name, and add steps: Power on, Power off, Open app,
  Press button, Wait (seconds), Set volume (%), Type text. Scenes appear as buttons on the main
  screen. "Power on" wakes the TV and waits for it to connect. "Set volume" needs a TV that
  reports volume (see above).
- **Pinned apps**: in **Apps**, tap the star on an app. Pinned apps show as a row of icons on the
  main screen.
- **Several TVs**: pair each TV in setup, then tap the TV's name in the header to switch.
- **Wake**: the remote learns the TV's MAC address when it first connects. If it later cannot
  connect, the power button sends a Wake-on-LAN packet (UDP broadcast, ports 9 and 7) and
  reconnects. Whether the TV wakes this way depends on the model and network (Ethernet works
  best).
- **Touchpad step**: how far to swipe per step, under **Touchpad** in More.

## Install as an app

Open the remote in the phone's browser and use **Add to Home Screen** (iOS: Share menu;
Android: browser menu). It opens full screen without browser bars.

Served over **HTTPS** (for example behind a reverse proxy with a certificate), it also:

- opens instantly from the home screen and shows a proper "Can't reach the remote" page when
  the server is down (service worker `/sw.js`; browsers only allow these on HTTPS or
  `localhost`)
- enables **Paste** in the Type sheet (clipboard access also needs HTTPS)
- on Android, appears in the **share sheet**: sharing a link to it opens **Cast a link** with
  the link filled in (Web Share Target; iOS does not support this)

Over plain `http://` on the LAN everything else works.

## Running in a Proxmox LXC

Run Docker inside an **unprivileged** LXC with `nesting=1` and `keyctl=1`, with its network on
a bridge (for example `vmbr0`) on the same LAN as the Apple TV. Do not install Docker on the
Proxmox host itself. Host networking inside the LXC is enough for mDNS.

## Reverse proxy

The remote uses a WebSocket at `/ws`; enable WebSocket support in the proxy (in Nginx Proxy
Manager: "Websockets Support"). The proxy must pass the original `Host` header, because the
Origin check compares it with the browser's `Origin`. On a public domain name (anything not
listed under [Security](#security)), set `REMOTE_TOKEN`; without it the server refuses the
request.

## Troubleshooting

| Symptom | Fix |
|---|---|
| The TV is not in the list | Check the TV is on and on the same subnet as the Docker host, and that the container uses `network_mode: host`. Or search by IP under "Not listed?" / set `TV_HOST`. |
| "Pairing is disabled" | On the Apple TV: Settings > AirPlay and HomeKit > Allow Access > "Anyone on the Same Network", then pair again. |
| PIN rejected / pairing failed | Each attempt shows a new PIN; use the latest one. The PIN screen times out after a while, so start again if it has gone. |
| Worked before, now "Not connected" or "not found" | The Apple TV may have a new IP or MAC address (tvOS can use a private Wi-Fi address). Open setup, search, and pair again if needed. If `TV_ID` is set, update it. |
| Remote works but no now-playing info | Pair "Now playing" (AirPlay) in setup. |
| No artwork while something plays | Some apps (YouTube, for one) publish none; the card shows the app's icon instead. |
| No volume percentage, slider or Mute | With HDMI-CEC volume, tvOS reports no level (the server log shows `Volume reported: 50% (level not available)` once and nothing when the volume changes). Use the + and − buttons. |
| Cast fails | Use a direct media link the Apple TV can reach (not a web page, not `localhost`). If it says the TV "accepted the link but did not play it", that tvOS version refuses pyatv's AirPlay video (it also answers `GET /playback-info` with 403, which the remote works around); use Screen Mirroring from an iPhone. |
| Power button does not wake the TV | Wake-on-LAN depends on the model and network; Ethernet works best. Or wake it with the Siri Remote once, then the remote reconnects. |
| After removing the remote in tvOS (Settings > Remotes and Devices) | Pair again. |
| Pairing fails with `SRPClientSession.__init__() takes 2 positional arguments` | `srptools` 2.x is installed, which pyatv 0.18 does not support. `requirements.txt` pins `srptools<2`; pull the current image (`docker compose pull && docker compose up -d`). |
| Permission errors on `./data` | Set `PUID`/`PGID` to the owner you want and restart; the entrypoint fixes ownership. |

Logs: `docker compose logs -f couchwand`.

## How it works

The server keeps one pyatv connection to the chosen Apple TV and shares it with every open
browser. If the connection drops it reconnects with backoff.

| File | Role |
|---|---|
| `app/server.py` | Entry point: builds the aiohttp app and runs it |
| `app/config.py` | Environment variables, file locations, limits |
| `app/remote.py` | `Remote`: the shared connection, pyatv listeners, the state pushed to browsers |
| `app/commands.py` | WebSocket commands, one handler each, registered with `@command("name")` |
| `app/pairing.py`, `sleep.py`, `cast.py`, `scenes.py`, `outputs.py` | One feature each, holding a reference to the `Remote` |
| `app/settings.py`, `devices.py`, `icons.py` | Settings file, pyatv helpers, App Store icon cache |
| `app/routes.py` | Access token, HTTP endpoints, the WebSocket |
| `app/announce.py` | Announces `couchwand.local` on the LAN (mDNS) |
| `app/static/js/` | Browser ES modules: `main.js` wires them; `store.js` holds the latest state and notifies the modules that render it |

To add a command: write a handler in `commands.py` with `@command("name")`, then call
`fire("name", {...})` from a module in `static/js/`.

| Endpoint | Purpose |
|---|---|
| `GET /` | The remote (`app/static/`) |
| `GET /ws` | WebSocket: the client sends `{"rid", "cmd", ...}`; the server replies with `{"type":"result", "rid", "ok", "result"\|"error"}`, pushes `{"type":"state"}` (status, power, keyboard focus, now playing, features, volume, sleep timer, cast, pinned apps, recents, scenes) and `{"type":"toast"}` messages |
| `GET /api/artwork` | Artwork of what is playing |
| `GET /api/icon/<bundle-id>` | App icon from the cache or the App Store (404 if none or `APP_ICONS=off`) |
| `POST /api/setup/scan` | `{host?}` → devices with pairing status |
| `POST /api/setup/pair` | `{id, protocol: "companion"\|"airplay", host?}` → `{session, mode}`; the TV shows a PIN |
| `POST /api/setup/pin` | `{session, pin}` → finishes pairing and saves credentials |
| `POST /api/setup/cancel` | `{session}` |
| `POST /api/setup/select` | `{id, host?}` → use this paired TV |
| `POST /api/setup/forget` | `{id}` → delete that TV's credentials |
| `GET /share` | Web Share Target: redirects to `/?cast=<first link in the shared text>` |
| `GET /sw.js` | Service worker (offline page, instant start; HTTPS only) |
| `GET /healthz` | `{"status": "connected" \| "searching" \| "setup" \| "error", "version": "1.0.0"}`; used by the Docker healthcheck |

WebSocket commands:

| Group | Commands |
|---|---|
| Navigation | `up` `down` `left` `right` `select` `menu` `home` (each with optional `action: tap\|double\|hold`), `top_menu` |
| Playback | `play_pause` `next` `previous` `skip_forward` `skip_backward` `stop` `seek {position}` `shuffle {state: Off\|Songs\|Albums}` `repeat {state: Off\|Track\|All}` |
| Volume | `volume_up` `volume_down` `set_volume {level}` `mute` |
| System | `power` `wake` `screensaver` `control_center` `app_switcher` `guide` `channel_up` `channel_down` |
| Text | `text_set {text}` `text_clear` `text_get` |
| Apps | `apps` `launch {id}` `favorite {id, name, on}` |
| Outputs, profiles | `outputs` `outputs_set {ids}` `accounts` `account_switch {id}` |
| Sleep, cast | `sleep {minutes}` / `sleep {mode: "end"\|"cancel"}` `cast {url}` `cast_stop` |
| Scenes | `scenes_save {scenes}` `scene_run {index}` |

## Development

```sh
pip install -r requirements-dev.txt           # app deps + ruff
npm ci                                        # ESLint + Prettier (dev only)
python -m unittest discover -s tests          # tests
HOME=$PWD/data python app/server.py           # run without Docker (pairings go to ./data)
```

Before opening a pull request, run the same checks CI runs:

```sh
ruff check . && ruff format --check .         # Python lint and format (ruff format . fixes)
npm run lint                                  # browser code lint and format (npm run format fixes)
python -m unittest discover -s tests
```

CI (`.github/workflows/ci.yml`) runs on every pull request and push to `main`: Python lint,
format and tests; ESLint and Prettier; shellcheck and actionlint; and a Docker build that
starts the container and checks `/healthz`. Dependabot opens monthly update PRs.

`git config blame.ignoreRevsFile .git-blame-ignore-revs` hides formatting-only commits
from `git blame`.

## Updating

```sh
docker compose pull
docker compose up -d
```

Pairings in `./data` are kept. To stay on one version, replace `latest` in
`docker-compose.yml` with a release tag such as `1.0.0`. Changes are listed in
[CHANGELOG.md](CHANGELOG.md).

## Known limits

- Couchwand depends on [pyatv](https://github.com/postlund/pyatv) keeping up with tvOS. A
  tvOS update can break a feature until pyatv catches up; casting a link is already refused by
  recent tvOS versions.
- With HDMI-CEC volume, tvOS reports no volume level, so only the + and − buttons show.

## How this was built

I designed Couchwand and wrote most of its code with Claude Code. The test suite runs in CI, and I
maintain it and answer issues myself.

## Credits

Built on [pyatv](https://github.com/postlund/pyatv) by Pierre Ståhl. Apple TV, tvOS and AirPlay
are trademarks of Apple Inc.; this project is not affiliated with Apple.
