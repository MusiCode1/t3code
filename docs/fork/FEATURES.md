# Fork Features & Module Architecture

This document is the canonical registry of all features added on top of upstream T3 Code in this fork. Every module listed here has a matching manifest in `fork/registry/<module>.json`, enforced by `scripts/check-fork-registry.ts` in `check:changed`.

## Branch Topology

| Branch | Role | Policy |
| --- | --- | --- |
| `upstream/main` | Read-only mirror of `pingdotgg/t3code:main` | Fast-forward mirror only; never commit fork code here |
| `upstream/rtl` | Read-only mirror of `ttv20/t3code:patched` (RTL & Hebrew base) | Fast-forward mirror only; direct upstream merge source |
| `fork/main` | Primary fork branch (parallel to upstream `main`) | Mature, verified modular features only; builds releases via `.github/workflows/fork-build.yml` |
| `sync/auto` | Automated upstream sync staging branch | Receives merges from `upstream/rtl` (`ttv20/t3code:patched`); promotes to `fork/main` only after `fork-check.yml` (`full_tests=true`) passes |
| `feature/<name>` | Immature or experimental features | Developed off `fork/main`; never merged into `fork/main` until mature and passing all fork checks |
| `task/<name>`, `fix/<name>` | Short-lived task and bugfix branches | Deleted immediately after merge |

## Stable Modules (`fork/main`)

| Module | Summary | Primary Packages & Paths | Migrations / Patches / Workflows |
| --- | --- | --- | --- |
| `gateway-auth` | Cloudflare Access sign-in, mTLS client certificates, and authenticated HTTP/WebSocket/WebView transports across server, web, desktop, and Android. | `packages/gateway-auth-*` (7 packages), `apps/server/src/auth/gatewaySession.ts`, `apps/desktop/src/window/gateway*.ts`, `apps/web/src/connection/gateway*.ts`, `apps/mobile/src/connection/gateway/`, `oxlint-plugin-t3code/rules/no-mobile-environment-transport-bypass.ts` | Patch: `patches/react-native-webview@14.0.1.patch` · Enforced by `scripts/check-gateway-auth.ts` |
| `peer-link-gateway` | Environment-to-environment peer links, CLI approval prompts, and client pickers over gateway-protected routes. | `apps/server/src/peer/{PeerLinkGateway,gatewayRequest}.ts`, `apps/server/src/cli/gatewayLink.ts`, `packages/contracts/src/peerLinkGateway.ts`, `packages/client-runtime/src/peerLinkGateway.ts`, web & mobile link pickers | Migration: `ForkMigrations/002_PeerLinkGateway.ts` |
| `realtime-voice` | Bidirectional live voice conversations over WebRTC (Codex) and PCM WebSocket (Antigravity) with turn handoff adoption and server audio routing. | `apps/server/src/voice-controls/`, `apps/server/src/antigravity/live/`, `apps/server/src/orchestration-v2/{RealtimeVoice,VoiceHandoffAdoption,VoiceTranscript}.ts`, `packages/provider-core/src/server/voiceTypes.ts`, `packages/provider-acp/src/server/realtimeVoice.ts`, `PcmVoiceCallEngine.kt` | Pure cores: `apps/server/src/voice-controls/core`, `apps/server/src/antigravity/live/core` |
| `read-aloud-tts` | Cloud TTS catalog, Gemini speech synthesis, MP3/WAV streaming, `voice-kit` text preparation, and low-latency continuous read-aloud playback. | `packages/cloud-speech-gemini`, `packages/voice-kit`, `apps/server/src/speech/{catalog,CloudTts,ttsHttp,cloudTts*}.ts`, `packages/contracts/src/cloudTts*.ts`, `packages/client-runtime/src/readAloudQueue.ts`, mobile read-aloud modules | Patch: `patches/expo-audio@58.0.12.patch` · Sync check: `scripts/sync-voice-kit.mjs --check` |
| `android-assistant` | Android floating voice controls, default digital assistant integration, durable assistant audio recovery, media button controls, screen wake-lock, Claude tool summaries, and voice prompt notes. | `apps/mobile/modules/{t3-voice-overlay,t3-media-buttons,t3-view-preallocation}`, `apps/mobile/src/features/voice-controls/`, `apps/mobile/src/AssistantVoiceRoot.tsx`, `packages/client-runtime/src/{assistantLaunch.ts,voice-controls/}`, `packages/provider-core/src/server/voicePromptNotes.ts`, `apps/server/src/orchestration-v2/Adapters/ClaudeToolSummaries.ts` | Expo plugins: `withAndroidVoiceAssistant.cjs`, `withAndroidVoiceOverlay.cjs` |
| `phone-control` | MCP device toolkit for Android phone actions (notifications, apps, media, messages) with server-enforced requirement for a new human chat turn before `reply_send`. | `apps/server/src/device/{phoneControl,phoneReply}.ts`, `apps/server/src/mcp/toolkits/device/{phoneReply,phoneTool}.ts`, `apps/server/src/orchestration-v2/{dispatchProvenance,runOrdinal}.ts`, `packages/contracts/src/phoneControl.ts` | — |
| `environment-grouping` | Groups sidebar and mobile thread lists by environment with per-environment shelves, custom ordering, and shared thread application state. | `packages/client-runtime/src/state/{environmentGrouping,threadApplicationFacts,threadApplications,threadTextDeltaApplications}.ts`, web & mobile environment shelf modules | — |
| `remote-browser` | Connects preview automation and headless HTML rendering to a remote Chrome CDP instance with remote tab discovery and client tab menus. | `apps/server/src/preview/{RemoteBrowser,RemoteBrowserTabs,remoteBrowserConfig}.ts`, `apps/server/src/htmlRender/remoteRenderer.ts`, `packages/client-runtime/src/state/remotePreviewPolicy.ts`, web & mobile remote tab menus | Patch: `patches/playwright-core@1.64.1.patch` |
| `mcp-apps-access` | Shared load-attempt state machine and UI notices for loading MCP App frames and WebViews through authenticated gateways across web, mobile, and mobile-nitro. | `packages/client-runtime/src/mcpApps/load/`, web, mobile, and mobile-nitro `McpAppLoad*` modules | — |
| `fork-infra` | Isolated fork database migration history, fork RPC definitions, Linux x64 Bun AOT packaging/updater, automated upstream sync, footprint guard, and fork CI workflows. | `apps/server/src/persistence/ForkMigrations*`, `apps/server/src/cloud/bunAotRuntime.ts`, `packages/contracts/src/forkRpc.ts`, `.github/actions/bun-aot/`, `scripts/{check-fork-registry.ts,fork-footprint.*,fork-merge.py,fork-sync.sh}` | Workflows: `fork-build.yml`, `fork-check.yml`, `fork-android.yml`, `fork-android-test.yml`, `fork-desktop-test.yml`, `fork-server-test.yml` |

## Experimental Modules (Feature Branches Only)

| Module | Branch | Summary | Retained on `fork/main` |
| --- | --- | --- | --- |
| `openshell-sandbox` | `feature/openshell-sandbox` | Provider sandbox isolation via OpenShell and interactive sandbox permission requests. Kept off `fork/main` until mature. | `apps/server/src/persistence/ForkMigrations/001_SandboxPermissions.ts` only, so existing databases that already recorded fork migration `1` continue to open cleanly (the table remains empty). |

## Module & Contribution Rules

1. **Separate modules, narrow upstream hooks.** Place cross-app fork code in its own `packages/<name>` package and new app-local fork code under `src/fork/<module>/` (or an existing dedicated module directory). Upstream files should keep only a brief import/call annotated with `// fork(<tag>):` and registered in `fork/registry/<module>.json`.
2. **Pure core / IO / composition root.** Keep deterministic domain rules in `core` modules free of I/O, clocks, randomness, UI, or SDK imports. Declare pure-core directories in `pureCorePaths` inside the module's manifest so `scripts/check-fork-registry.ts` enforces them.
3. **Effect conventions.** New stateful services use `Context.Service`, `Layer`, `Scope`, `Effect.fn("Service.operation")`, and `Schema.TaggedError<Self>()`.
4. **Automated enforcement (`check:changed`).** Every change must pass:
   - `node scripts/check-gateway-auth.ts`
   - `node scripts/check-fork-registry.ts`
   - `node scripts/sync-voice-kit.mjs --check`
   - `python3 -I scripts/fork-footprint.py`
   - `node scripts/check-changed.ts`
