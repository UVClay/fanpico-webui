# fanpico-webui

> **This is a UX redesign of [FanPico](https://github.com/tjko/fanpico), not a new fan controller.**
> The hardware, the fan control logic and the configuration format are all upstream's work, by Timo Kokkonen.
> For the boards, wiring, sensors, displays and everything else about FanPico, see the
> [upstream project](https://github.com/tjko/fanpico) and its [wiki](https://github.com/tjko/fanpico/wiki).
> A copy of the upstream README is kept here as [README.upstream.md](README.upstream.md).

This fork swaps out how you talk to a FanPico:

- **A new web UI** served by the FanPico itself: a live dashboard, drag-to-edit fan curves, and every setting on a
  real form. Works on phones, with light and dark themes. You shouldn't need the CLI or MQTT to configure anything.
- **A JSON REST API** (`/api/...`) that the UI uses and that you can script against, with persistent API keys.
- **No telnet or SSH servers.** They're compiled out by default. The USB serial console still works, mainly for
  first-time Wi-Fi setup.

The fan, sensor and mapping logic is upstream's own code, unchanged. Configuration is read and written through
upstream's `config_to_json()` / `json_to_config()`, so a setting means exactly the same thing here as it does from
the upstream CLI, and config files move between the two firmwares in either direction. This fork tracks upstream
and doesn't send changes back, so bugs in fan control itself belong [upstream](https://github.com/tjko/fanpico/issues);
bugs in the UI or API belong [here](../../issues).

## What it looks like

![Overview: live fan, motherboard input and sensor tiles](docs/screenshots/overview.png)

| Fan settings and response curve | Sensor curve, dark theme |
|---|---|
| ![Fan page with source picker and draggable curve](docs/screenshots/fan-curve.png) | ![Thermistor settings and temperature curve in dark mode](docs/screenshots/sensor-dark.png) |

| System: save, backup, restore, API keys | Phone: overview | Phone: fan curve |
|---|---|---|
| ![System page in dark mode](docs/screenshots/system-dark.png) | ![Overview on a phone, dark theme](docs/screenshots/phone-overview.png) | ![Fan page on a phone](docs/screenshots/phone-fan.png) |

Changes apply live as soon as you press **Apply**. A banner then offers **Save** to keep them across reboots, and
settings that only take effect after a reboot say so. The orange marker on each curve is the live operating
point. These screenshots come from the built-in mock (`tools/mock_api.py`), so the readings are simulated.

## Installing


1. Download the `.uf2` for your board and Pico from the [releases](../../releases), e.g.
   `fanpico-webui-0401D-pico2_w.uf2`. Only Wi-Fi Picos (Pico W, Pico 2 W) get the web UI.
2. Hold **BOOTSEL**, plug the Pico in over USB, and copy the `.uf2` onto the `RPI-RP2` / `RP2350` drive.
   Your saved configuration is kept.
3. If Wi-Fi isn't configured yet:
   ```sh
   tools/set-wifi.py --ssid "YourNetwork" --country US
   ```
   It asks for the password, saves, and reboots.
4. Open `http://<fanpico-ip>/`. Viewing is open to your network. The first time you change something, you'll be
   asked to set a web password.

The original page is still available at `/classic.shtml`, and `/status.json` / `/status.csv` are unchanged for
anything that scrapes them.

## REST API

Reads are open. Writes need `Authorization: Bearer <token>`, where the token is either a session token from
`/api/auth/login` (lost on reboot) or an **API key** created under System → API keys (persistent). An API key is
either *full access* or *push sensor values only*, which allows `POST /api/vsensor/<n>` and nothing else.

| Method | Path | Body | Purpose |
|---|---|---|---|
| GET | `/api/info` | | model, firmware, uptime, network, memory |
| GET | `/api/status` | | live fans, MB inputs, sensors, virtual sensors, 1-Wire devices |
| GET | `/api/config` | | full configuration (passwords shown as `********`) |
| GET | `/api/config/default` | | the board's factory default configuration |
| POST | `/api/auth/setup` | `{"password"}` | set the first password (only when none is set) |
| POST | `/api/auth/login` | `{"password"}` | returns `{"token"}` |
| POST | `/api/auth/password` | `{"old","password"}` | change password |
| POST | `/api/auth/logout` · `/api/auth/check` | `{}` | |
| POST | `/api/config` | partial config | deep-merged and applied live; returns `reboot_required` |
| POST | `/api/config/save` | `{}` | write the live configuration to flash |
| POST | `/api/config/revert` | `{}` | reload the saved configuration |
| POST | `/api/config/defaults` | `{}` | load factory defaults (not saved) |
| POST | `/api/config/replace` | full config | restore a backup |
| POST | `/api/vsensor/<n>` | `{"temperature"}` | push a value to a manual virtual sensor |
| POST | `/api/reboot` | `{}` | |
| POST | `/api/command` | `{"command"}` | run an upstream CLI command, returns its output |
| POST | `/api/keys/list` · `/create` · `/delete` | `{}` · `{"name","scope"}` · `{"id"}` | manage API keys (`scope`: `full` or `vsensor`) |
| GET / POST | `/api/tls` | `{"type":"cert"\|"key","pem"}` or `{"type","delete":true}` | TLS certificate and key for HTTPS / MQTT |

Partial updates merge by key. `fans`, `mbfans`, `sensors` and `vsensors` merge by `id`:

```sh
curl -X POST http://fanpico/api/config -H "Authorization: Bearer $TOKEN" \
  -d '{"fans":[{"id":0,"name":"CPU","pwm_map":[[0,20],[60,40],[100,100]]}]}'
curl -X POST http://fanpico/api/config/save -H "Authorization: Bearer $TOKEN" -d '{}'
```

### Home Assistant: feed a temperature into a virtual sensor

Set the virtual sensor's mode to *Manual*, create a *push sensor values only* API key, then:

```yaml
# configuration.yaml
rest_command:
  fanpico_vsensor1:
    url: http://fanpico.lan/api/vsensor/1
    method: POST
    headers:
      Authorization: !secret fanpico_api_key   # "Bearer fpk_..."
    content_type: application/json
    payload: '{"temperature": {{ temperature }}}'

automation:
  - alias: FanPico rack temperature
    triggers:
      - trigger: state
        entity_id: sensor.rack_temperature
    actions:
      - action: rest_command.fanpico_vsensor1
        data:
          temperature: "{{ states('sensor.rack_temperature') | float }}"
```

If nothing is pushed for longer than the sensor's timeout, it falls back to its default temperature. For reading
values into Home Assistant, upstream's MQTT discovery still works unchanged (Integrations page).

Every POST needs a body (send `{}` when there's nothing to say); lwIP's HTTP server rejects POSTs without a
`Content-Length`. The device handles one write at a time; a concurrent write gets `503` and should retry.

## How the fork stays mergeable

Fork code lives in new files:

| Path | What |
|---|---|
| `src/api/` | REST API (lwIP glue, handlers, config merge, auth, command capture) |
| `src/lwipopts_webui.h` | lwIP httpd options the API needs |
| `cmake/fork.cmake` | build additions, `FANPICO_TELNET` / `FANPICO_SSH` options, web file system generation |
| `web/` | UI source (Preact + Vite); `web/dist` is committed so firmware builds don't need Node |
| `tools/` | `mkfsdata.py`, `mock_api.py`, `set-wifi.py`, `build-env/` (container) |
| `.github/workflows/webui*.yml` | fork CI and the upstream sync job |

Upstream files are touched in only these places, each marked `fanpico-webui`:

| File | Change |
|---|---|
| `CMakeLists.txt` | `include(cmake/fork.cmake)` at the end |
| `src/lwipopts.h` | `#include "lwipopts_webui.h"` at the end |
| `src/network.c` | include `api.h`; call `api_init()` after the SSI handler and `api_poll()` in `wifi_poll()`; `#if` guards around the telnet and SSH server start |
| `README.md` | replaced by this file; upstream's is kept as `README.upstream.md` (see below) |
| `.gitignore` | build directories |

Nothing in upstream's config schema is changed. The fork's own settings (the web password hash) live in a
separate flash file, `webui.cfg`. The upstream `src/fanpico_fsdata.c` is left alone; the build generates its own
file system image from `web/dist` plus upstream's `src/httpd-fs`.

### Merging upstream

A scheduled workflow (`webui-upstream-sync.yml`) merges `tjko/fanpico` `main` daily. A clean merge that builds
becomes a pull request; a conflict becomes an issue. By hand:

```sh
git fetch upstream
git merge upstream/main        # merge, never rebase: this branch is public
tools/build-env/run.sh sh -c 'cmake -S . -B build -DPICO_BOARD=pico2_w -DFANPICO_BOARD=0401D && cmake --build build'
```

`README.md` is ours: `.gitattributes` marks it `merge=ours`, so upstream README edits never conflict, and the sync
job copies upstream's current README into `README.upstream.md` after each merge. For that driver to work in a
local merge, run `git config merge.ours.driver true` once in your clone.

After a merge, check whether upstream added config keys or commands that the UI should expose (`git diff` on
`src/config.c` and `commands.md`). Anything the UI doesn't cover yet can still be set from the UI's **Advanced** page.

## Releases and versioning

Release tags are `v<upstream release>-webui.<n>[+<upstream commit>]`:

- `<upstream release>` is the latest upstream release tag our code includes, e.g. `1.7.9`.
- `<n>` counts our releases on that upstream base, starting at 1 and resetting when the base changes.
- `+<upstream commit>` is the short upstream commit we're built on, added when that's newer than the release
  tag (i.e. we're on upstream `main` between releases). It's left off when we're exactly on a release.

Examples: `v1.7.9-webui.1+4bd8003` (upstream main after 1.7.9), `v1.7.10-webui.1` (exactly upstream 1.7.10).
The release workflow writes the upstream base into the release notes.

`v1.7.10-webui.1` predates this scheme. It's built on upstream `main` at `4bd8003` (1.7.9 + 21 commits, which
upstream's source already calls 1.7.10); under the scheme it would be `v1.7.9-webui.1+4bd8003`.

To cut a release: make sure CI is green on `main`, then `git tag -a <tag> -m "..." && git push origin <tag>`.

## Building

Everything builds in a container, so you don't need a local toolchain:

```sh
podman build -t fanpico-build tools/build-env        # once: toolchain, Pico SDK 2.3.0, picotool, Node
tools/build-env/run.sh sh -c 'cmake -S . -B build -DPICO_BOARD=pico2_w -DFANPICO_BOARD=0401D && cmake --build build'
# -> build/fanpico.uf2
```

Options: `-DFANPICO_TELNET=ON` / `-DFANPICO_SSH=ON` bring the upstream servers back.

### Working on the UI

```sh
cd web && npm install
npm run mock               # terminal 1: simulated FanPico on :8088
npm run dev                # terminal 2: UI with hot reload, API proxied to the mock
FANPICO=http://192.168.1.50 npm run dev   # or proxy to a real device
npm run build              # updates web/dist; commit it with your change
```
