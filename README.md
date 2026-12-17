# Couchwand

A self-hosted web remote for Apple TV. Open it on your phone, add it to your home screen, and
it works like an app. It runs in Docker and uses [pyatv](https://pyatv.dev) and
[aiohttp](https://docs.aiohttp.org).

- **Touchpad**: swipe to move (long swipes move several steps), tap to select, hold for the
  context menu
- **Buttons**: Back (hold for the top menu), Home (hold for Control Center), Play/Pause,
  previous/next, skip back/forward, volume (hold to repeat), power on/off
- **Type**: send text to whichever text field is open on the TV. The tab pulses when the TV is
  waiting for text.
- **Apps**: list and filter the installed apps, with icons from the App Store, tap to launch
- **Now playing**: title, show/episode or artist, app, progress and artwork, updated live
- **Setup in the browser**: find Apple TVs, pair with the PIN shown on the TV, choose which TV
  to control, forget a TV.
- **Light and dark themes**: follows the system setting by default; the half-circle button in
  the header cycles System → Light → Dark, and each browser remembers its choice
- Optional access token, mobile-first layout, keyboard shortcuts on desktop (arrows, Enter,
  Esc, Space)

## Requirements

- Docker with Compose, on **Linux**. The container uses host networking so it can find the
  Apple TV with mDNS. Docker Desktop on macOS or Windows does not give containers the host's
  network in the same way; there, set `TV_HOST` to the Apple TV's IP.
- The Docker host on the **same LAN (same subnet)** as the Apple TV. mDNS does not cross
  routers or VLANs without a reflector.
- An Apple TV running tvOS. Pairing needs the TV switched on, so you can read the PIN.

## Quick start

```sh
git clone <this repo> && cd couchwand
cp .env.example .env          # optional: set REMOTE_TOKEN, PORT
docker compose up -d --build
```

Open `http://<docker-host-ip>:8095`. On first run the setup screen opens by itself:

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
| `data/couchwand.json` | Which paired TV the remote uses (set by "Use this TV" or the last Companion pairing). |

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

## Running in a Proxmox LXC

Run Docker inside an **unprivileged** LXC with `nesting=1` and `keyctl=1`, with its network on
a bridge (for example `vmbr0`) on the same LAN as the Apple TV. Do not install Docker on the
Proxmox host itself. Host networking inside the LXC is enough for mDNS.

## Reverse proxy

The remote uses a WebSocket at `/ws`; enable WebSocket support in the proxy (in Nginx Proxy
Manager: "Websockets Support"). The proxy must pass the original `Host` header, because the
Origin check compares it with the browser's `Origin`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| The TV is not in the list | Check the TV is on and on the same subnet as the Docker host, and that the container uses `network_mode: host`. Or search by IP under "Not listed?" / set `TV_HOST`. |
| "Pairing is disabled" | On the Apple TV: Settings > AirPlay and HomeKit > Allow Access > "Anyone on the Same Network", then pair again. |
| PIN rejected / pairing failed | Each attempt shows a new PIN; use the latest one. The PIN screen times out after a while, so start again if it has gone. |
| Worked before, now "Not connected" or "not found" | The Apple TV may have a new IP or MAC address (tvOS can use a private Wi-Fi address). Open setup, search, and pair again if needed. If `TV_ID` is set, update it. |
| Remote works but no now-playing info | Pair "Now playing" (AirPlay) in setup. |
| After removing the remote in tvOS (Settings > Remotes and Devices) | Pair again. |
| Pairing fails with `SRPClientSession.__init__() takes 2 positional arguments` | `srptools` 2.x is installed, which pyatv 0.18 does not support. `requirements.txt` pins `srptools<2`; rebuild with `docker compose up -d --build`. |
| Permission errors on `./data` | Set `PUID`/`PGID` to the owner you want and restart; the entrypoint fixes ownership. |

Logs: `docker compose logs -f couchwand`.

## How it works

`app/server.py` keeps one pyatv connection to the chosen Apple TV and shares it with every
open browser. If the connection drops it reconnects with backoff, and it rereads
`.pyatv.conf` whenever the file changes, so command-line pairings and re-pairings are picked
up automatically.

| Endpoint | Purpose |
|---|---|
| `GET /` | The remote (`app/static/`) |
| `GET /ws` | WebSocket: the client sends `{"id", "cmd", ...}`; the server replies with `{"type":"result"}` and pushes `{"type":"state"}` (status, power, keyboard focus, now playing) |
| `GET /api/artwork` | Artwork of what is playing |
| `GET /api/icon/<bundle-id>` | App icon from the cache or the App Store (404 if none or `APP_ICONS=off`) |
| `POST /api/setup/scan` | `{host?}` → devices with pairing status |
| `POST /api/setup/pair` | `{id, protocol: "companion"\|"airplay", host?}` → `{session, mode}`; the TV shows a PIN |
| `POST /api/setup/pin` | `{session, pin}` → finishes pairing and saves credentials |
| `POST /api/setup/cancel` | `{session}` |
| `POST /api/setup/select` | `{id, host?}` → use this paired TV |
| `POST /api/setup/forget` | `{id}` → delete that TV's credentials |
| `GET /healthz` | `{"status": "connected" \| "searching" \| "setup" \| "error"}`; used by the Docker healthcheck |

WebSocket commands: `up` `down` `left` `right` `select` `menu` `home` (each with optional
`action: tap|double|hold`), `play_pause` `next` `previous` `skip_forward` `skip_backward`
`top_menu` `stop` `volume_up` `volume_down` `power` `text_set` `text_clear` `text_get` `apps`
`launch`.

## Updating

```sh
git pull
docker compose up -d --build
```

Pairings in `./data` are kept.

## Credits

Built on [pyatv](https://github.com/postlund/pyatv) by Pierre Ståhl. Apple TV, tvOS and AirPlay
are trademarks of Apple Inc.; this project is not affiliated with Apple.
