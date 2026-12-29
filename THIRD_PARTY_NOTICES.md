# Third-party notices

This repository's own code is licensed under the MIT License in [LICENSE](LICENSE).
The following third-party components are included in or fetched by this repository and keep their own terms.

## mgu-inputgate

`tools/mgu-inputgate/prebuilt/mgu-inputgate.so` is copied unchanged from the original kit
`idrive7-apps` (`kit/renderd/inputgate/tool/mgu-inputgate.so`, commit `33ee020`), by
cauliflowermossgrape. The controller gate and its original guard are MIT-licensed; the license
text and the exact source commit are in `tools/mgu-inputgate/prebuilt/LICENSE.mgu-renderd` and
`tools/mgu-inputgate/prebuilt/SOURCE.txt`.

## Downloaded renderers

`mgu-render` and `cluster-render` are not committed in this repository. Their `tool.json` files
download the published upstream packages at build time:

- `mgu-render` — robertnisipeanu/mgu-store. It is GPL-3.0-or-later with MIT-licensed legacy
  parts; the upstream package includes its `LICENSE`, `LICENSE.mgu-renderd` and `NOTICE`.
- `cluster-render` — robertnisipeanu/idrive-apps. It keeps its upstream license terms; check the
  upstream package and repository before redistributing it.

The local tool packer does not embed either renderer package or change its license files.
