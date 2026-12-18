# Changelog

## 1.0.0 - 2026-12-17

First public release.

- Touchpad, buttons, text entry, app launcher with App Store icons, pinned and recent apps
- Now playing with artwork, seek, shuffle and repeat, and a card for screen mirroring; volume level and slider when the TV reports it
- Sleep timer, audio output picker, tvOS profiles, cast a link, scenes, several Apple TVs, Wake-on-LAN
- Pairing and device choice in the browser; the server announces itself as `couchwand.local`
- Optional access token; without one, the server only answers on an IP address or a local name
  (`.local`, `.lan`, `.home.arpa`, `.internal`, single-label), which blocks DNS rebinding
- Light and dark themes, installable PWA with offline page and Android share target
- Multi-arch images (amd64, arm64) on GHCR and Docker Hub
