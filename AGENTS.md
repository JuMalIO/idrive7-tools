# idrive7-tools

The tools the App manager installs on the head unit, one folder each in `tools/`. Split from `../idrive7-app-manager`
(its `unit/tools/`) on 2026-12-25, with their history. [README.md](README.md) has the layout, the build and what each
tool is; the workspace's rules, folders and skills are in `~/Apps/AGENTS.md` (the `build-and-deploy` skill
for anything here; the App manager's AGENTS.md has the older history).

`shared/` has the code that several tools are built with (`one-request-server.ts`: mgu-hmi-fonts, mgu-hmi-pictures). Each
tool's `tool.json` lists the built file among its own, so every package still stands alone. The repo is self-contained:
`build-tools/` holds the local tool package and stick builders, and `tsconfig.base.json` is its TypeScript base.

The helper (`app-manager-helper`) stays in the App manager's repo: the PC installer sends only it and the App manager.
