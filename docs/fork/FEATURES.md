# Fork Features & Module Architecture

Each row links to the module manifest in the [fork registry](../../fork/registry). The manifests define ownership, integration points and checked core boundaries.

## Branch Topology

| Branch                      | Role                                                           | Policy                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `upstream/main`             | Read-only mirror of `pingdotgg/t3code:main`                    | Fast-forward mirror only; never commit fork code here                                                                                        |
| `upstream/rtl`              | Read-only mirror of `ttv20/t3code:patched` (RTL & Hebrew base) | Fast-forward mirror only; direct upstream merge source                                                                                       |
| `fork/main`                 | Primary fork branch (parallel to upstream `main`)              | Mature, verified modular features only; builds releases via `.github/workflows/fork-build.yml`                                               |
| `sync/auto`                 | Automated upstream sync staging branch                         | Receives merges from `upstream/rtl` (`ttv20/t3code:patched`); promotes to `fork/main` only after `fork-check.yml` (`full_tests=true`) passes |
| `feature/<name>`            | Immature or experimental features                              | Developed off `fork/main`; never merged into `fork/main` until mature and passing all fork checks                                            |
| `task/<name>`, `fix/<name>` | Short-lived task and bugfix branches                           | Deleted immediately after merge                                                                                                              |

## Stable modules

| Module                                                                  | Responsibility                                                                                                                                                               |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`android-assistant`](../../fork/registry/android-assistant.json)       | Android floating voice controls, digital assistant integration, durable recording recovery and media button controls.                                                        |
| [`bun-aot`](../../fork/registry/bun-aot.json)                           | Builds, validates, installs and updates standalone Linux x64 CLI archives.                                                                                                   |
| [`environment-grouping`](../../fork/registry/environment-grouping.json) | Groups web and mobile thread lists by environment with per-environment shelves and custom ordering.                                                                          |
| [`rtl-base`](../../fork/registry/rtl-base.json)                         | Hebrew, RTL layout, mobile notifications and packaging inherited from the RTL fork.                                                                                          |
| [`fork-infra`](../../fork/registry/fork-infra.json)                     | Fork database history, RPC registration, packaging, upstream sync, registry and CI checks.                                                                                   |
| [`gateway-auth`](../../fork/registry/gateway-auth.json)                 | Cloudflare Access sign-in, mTLS client certificates, and authenticated HTTP/WebSocket/WebView transports across server, web, desktop, and Android.                           |
| [`mcp-apps-access`](../../fork/registry/mcp-apps-access.json)           | Shared load-attempt state machine and UI notices for loading MCP App frames and WebViews through authenticated gateways across web, mobile, and mobile-nitro.                |
| [`peer-link-gateway`](../../fork/registry/peer-link-gateway.json)       | Enables environment-to-environment peer links, CLI approval prompts, and client pickers to traverse gateway-protected routes.                                                |
| [`phone-control`](../../fork/registry/phone-control.json)               | MCP device toolkit for Android phone actions (notifications, apps, media, messages) with server-enforced requirement for a new human chat turn before reply_send.            |
| [`read-aloud-tts`](../../fork/registry/read-aloud-tts.json)             | Cloud text-to-speech catalog, Gemini speech synthesis, MP3/WAV streaming, provider prompt notes, voice-kit text preparation, and low-latency continuous read-aloud playback. |
| [`realtime-voice`](../../fork/registry/realtime-voice.json)             | Bidirectional live voice conversations over WebRTC (Codex) and PCM WebSocket (Antigravity) with turn handoff adoption and server audio routing.                              |
| [`remote-browser`](../../fork/registry/remote-browser.json)             | Connects preview automation and headless HTML rendering to a remote Chrome CDP instance with remote tab discovery and client tab menus.                                      |
| [`screen-wake-lock`](../../fork/registry/screen-wake-lock.json)         | Keeps the foreground screen awake during playback, live voice or by preference.                                                                                              |
| [`thread-applications`](../../fork/registry/thread-applications.json)   | Projects thread events and text deltas into shared application facts for consumers including read-aloud.                                                                     |
| [`tool-titles`](../../fork/registry/tool-titles.json)                   | Summarizes Claude tool activity for display in the work log.                                                                                                                 |

## Experimental modules

| Module                                                            | Branch                      | Isolation                                                                                                                                                              |
| ----------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`openshell-sandbox`](../../fork/registry/openshell-sandbox.json) | `feature/openshell-sandbox` | Provider sandbox isolation and permission requests stay on the feature branch. Only migration `001_SandboxPermissions.ts` is retained for existing database histories. |

## Contributing

- Keep new app-local implementations under `src/fork/<module>/` or an existing dedicated module directory. Use a package for a shared runtime boundary. Register every addition, including tests and build files, with exactly one owner in `paths`, `packages`, `migrations`, `patches` or `workflows`. A directory claim must be entirely fork-owned.
- Keep upstream changes small and annotate new connections with `// fork(<tag>):`. List modified files in `upstreamHooks`, including modified patches and workflows. Use `crossModuleHooks` for connections in another module's files. Only translations, the lockfile, documentation and tests are exempt from the modified-file check. Explain other exceptions individually in `hookExceptions`.
- Declare deterministic files or directories in `pureCorePaths`. Supply time and identifiers as inputs. Keep I/O, async work, UI and SDKs in adapters. List any reviewed standalone helper dependencies in `pureCoreImports`.
- Edit [Expo Audio sources](../../fork/patches/expo-audio) and run `python3 -I scripts/build-expo-audio-patch.py` with Python 3.12+, PyYAML, Git and curl. Refresh the lockfile with `pnpm install --lockfile-only`. The generator applies the RTL patch to the locked release before adding the fork hooks and Kotlin files in Expo's Android module. Use `--check` to reproduce the patch and verify the lockfile without writing either file.
- Record Gateway imports, wiring and Android transport coverage with reasons in the Gateway manifest. Run `node scripts/check-gateway-auth.ts` to validate the connections and package boundaries.
- Run `node scripts/check-fork-registry.ts` to check the working tree against the verified upstream merge base. Pass `--upstream <commit>` to select an ancestor explicitly. Both commands run in `check:changed`.
