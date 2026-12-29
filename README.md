# iDrive 7 tools

The tools the App manager installs on the BMW MGU head unit (iDrive 7) beside its helper: the renderers, the
controller gate, and our libraries and services for the HMI. Each is a tool package (`<id>@<version>.tgz`) that goes
to the unit from a USB stick; the App manager installs, updates and removes it. They use the standard tool-kit layout
(`component.json`, `files/`, `units/`, `dropins/`), so another installer on the same unit can install them too.

## Layout

| Path                 | What it is                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `tools/<id>/`        | one tool: `tool.json` (the package: files, units, drop-ins), its code (`src/`, `native/`), its services |
| `build-tools/`       | the local tool package and stick builders (`car-make-tool-packages`, `car-make-stick`)                  |
| `shared/`            | code several tools are built with (the socket server of mgu-hmi-fonts and mgu-hmi-pictures)             |
| `tsconfig.base.json` | TypeScript settings shared by the repo's projects                                                       |
| `scripts/`           | `build-mgu-render.sh`: the renderer from mgu-store's source, only to try unreleased changes             |
| `downloads/`         | the published packages, downloaded once and checked against their sha256 (not in git)                   |
| `dist/packages/`     | the built tool packages                                                                                 |

## Build

```sh
npm install                                    # no sibling repo needed
npm run package                                # every tool -> dist/packages/ (the native ones with the PC's gcc)
npm run stick -- /media/$USER/STICK [tool ...] # onto a stick: STICK/mgu-apps/ + catalog.json (builds first)
npm run check                                  # typecheck, ESLint, Prettier
```

`tool.json`'s `from` paths are relative to this folder. The packer is this repo's `build-tools/make-tool-packages.ts`
(copied from idrive7-shared's `car-make-tool-packages` so this repo builds on its own). Every `tool.json` names its
`author`, which the App manager shows (a tool without one is refused). Standard tool-kit fields (`mguHmi`, `mguProvides`,
`mguNeeds`, `postInstall`, `check`, `activate`, `deactivate`, `restart`, `recmgr`, `keepRunning`) are passed through to
`component.json`; the App manager's own optional fields are `onChange`, `actions`, `hmiPreload` and `retires` (see
`../idrive7-app-manager/unit/src/tool-hooks.ts`).

## Installing without the App manager

The packages are standard tool kits: files under `/var/opt/<id>/current`, systemd units and drop-ins, and the standard
`component.json` fields above. Their core behavior does not need the App manager's helper hooks:

- `mgu-inputgate`'s boot guard composes the HMI's `LD_PRELOAD` from the unit's own HMI settings and every installed
  tool's `component.json` `hmiPreload` entry (this repo's convention), so it works at boot under any installer.
- `mgu-hmi-templates` finds apps in the OAP platform's folders (`/var/opt/public/oap/oap_*/source/package.json`) and
  rebuilds its pages before the HMI starts when the installed apps or the renderer changed.
- `mgu-hmi-fonts`, `mgu-hmi-pictures` and `mgu-net-capture` are socket-activated services with no helper hooks.

The App manager still uses the optional `onChange` hook for an immediate rebuild and `actions` for its button, but the
tools are usable without them.

## The tools

| Tool                  | What it is                                                                                                                                                                                                         | Author               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- |
| `mgu-render`          | mgu-store's GPU renderer, its published package as it is                                                                                                                                                           | robertnisipeanu      |
| `cluster-render`      | apps' layers on the instrument cluster and the HUD (robertnisipeanu's idrive-apps, its published package)                                                                                                          | robertnisipeanu      |
| `mgu-inputgate`       | the original kit's controller gate for full-screen apps, behind its boot guard: it holds only the parts of the controller an app names (knob, press, tilt); `prebuilt/SOURCE.txt` names the commit                 | cauliflowermossgrape |
| `mgu-hmi-pictures`    | the HMI's own pictures for apps by GID, read from the unit's files, so no app ships BMW's artwork; runs as nobody with the group `mgu_dataro`, socket-started, ends when idle; client: oap-kit's `hmi-pictures.ts` | JuMalIO              |
| `mgu-hmi-fonts`       | the HMI's two text fonts as glyph atlases at the size an app asks for, made by its own TrueType reader and rasteriser; the font file never goes to an app; client: oap-kit's `hmi-fonts.ts`                        | JuMalIO              |
| `mgu-hmi-templates`   | the page templates apps ask for in their build.json `hmiTemplates`, made from the unit's own HMI files and put next to the renderer's template                                                                     | JuMalIO              |
| `mgu-hmi-home-button` | a library in the HMI that takes away the home button's long shadow, and its tab while an app asks; client: oap-kit's `home-tab.ts`                                                                                 | JuMalIO              |
| `mgu-net-capture`     | records the frames of the unit's Ethernet into pcap files, receive only: from a shell into a RAM ring (`netcap -i socnet0 -d /tmp/x`), or for an app straight onto the USB stick (Network log is its client)       | JuMalIO              |

`mgu-net-capture`'s options from a shell are `NETCAP_ARGS` in `/var/opt/mgu-net-capture/capture.env` on the unit.

Each tool's protocol is at the top of its server's source (`src/server.ts`, or the `.c` file).

## License

The repository's own code is MIT-licensed; see [LICENSE](LICENSE). Third-party components and the downloaded renderer packages keep their own terms; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Client libraries

The app-facing clients for the HMI services live in `idrive7-shared`'s `oap-kit/src/platform/`:
`hmi-fonts.ts`, `hmi-pictures.ts`, `home-tab.ts` and the shared `tool-socket.ts`. They are part of the app runtime,
not examples, and stay in `oap-kit` so apps do not depend on this tools repository. The protocol of each tool is
documented at the top of its server source.

## Releases

Pushing a tag such as `v1.0.0` runs the checks, builds each tool in its own job, and publishes each tool as its own
GitHub Release `<id>@<version>` with just its `.tgz`; the tag's release gets the combined `mgu-apps/` archive, with
its `catalog.json`. The workflow is `.github/workflows/release.yml`; without a tag it can be run manually for build
artifacts.

## Tests

`npm test` builds the TypeScript and runs the Node tests in `test/` (picture parsing, the shared request server and
shell syntax). The package build also compiles the native tools and checks the library's GLIBC ceiling.
