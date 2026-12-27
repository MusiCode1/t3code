# Built-in browser

T3 Code includes a built-in preview browser beside your conversation so you and your agents can inspect local dev servers, annotate UI issues, record flows, and test web apps without leaving the thread.

## Remote Chrome

In an environment configured with **Remote Chrome**, choose that profile when adding a browser tab. It uses the running browser's persistent sign-ins. To use a tab already open in Chrome, open the browser menu and choose **Attach Chrome tab**. An agent can choose the profile by its ID, `t3:remote-cdp`, or ask `preview_status` for `discoverRemoteTabs`. Passing a returned `remoteTabRef` to `preview_open` attaches to the existing document. Closing this preview leaves the original tab open. Closing a tab created in T3 closes it in Chrome.

Configure the T3 server with `T3CODE_CDP_WS_ENDPOINT`, a private browser-level WebSocket URL or HTTP(S) discovery address for a dedicated Chrome instance. An HTTP discovery address remains stable across browser restarts. Use an instance reserved for people and agents trusted with its sign-ins. Keep the debugging listener on a private, access-controlled route. To use Chrome for every tab, set `T3CODE_BROWSER_MODE=remote-only` and restart the server. **Default** shares the dedicated profile. Each **Incognito** tab starts with separate temporary storage. Both stream from Chrome, including on desktop. HTML rendering uses a separate temporary context. If Chrome is unavailable, restore the connection and try again. T3 will not download or start a local browser as a fallback. Remove the mode to restore local browser support, or remove both variables to disable Remote Chrome.

To offer existing tabs for attachment, set `T3CODE_CDP_TAB_ORIGINS` to a comma-separated list of exact origins, such as `https://preview.example`. Use `*` to offer all available HTTP and HTTPS tabs in the dedicated profile. Everyone with permission to operate the browser can then see their titles and interact with their contents. Incognito tabs and tabs in use by T3 stay out of the list. With an empty list the remote profile can still create tabs. Origins control discovery and attachment. The browser's network policy governs where an attached tab may navigate.

For dev servers reachable from Chrome at the same port on another host, set `T3CODE_CDP_DEV_HOST` to that hostname or IP address. This rewrites loopback addresses and requires the service to listen on an interface reachable from Chrome. Otherwise open a browser-reachable URL directly. Downloads handled by the browser use Chrome's own download destination.

## Open and navigate

- Open the right panel in a thread and choose **Browser** (or click a running dev server in the thread's **Servers** list).
- **Local vs. remote**: Unless the environment requires Remote Chrome, desktop tabs for your local environment run natively. On web, mobile, or remote environments, tabs stream from the host's headless Chromium (~120 MB one-time download; see [Browser host setup](./remote-access.md#browser-host-setup)). On desktop, tabs you open for a remote environment can also load locally over the [preview tunnel](./remote-access.md#browser-on-a-remote-environment).
- **Passkeys**: Streamed tabs can't use passkeys from the device you're viewing on. If nothing answers a passkey sign-in or registration you start, it fails after about 30 seconds. Use another sign-in method or your own browser.
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).
- **Default browser (macOS)**: You can set the desktop app as your [default web browser](./default-browser.md).
- **From the terminal**: On Linux hosts, pages that commands in a thread's terminal open, like sign-in links, can open as tabs here. On the desktop app this follows **Open links in** ([details](./terminal.md#links-that-open-a-browser)).

## Profiles, viewports, and settings

Configure defaults in **Settings → Browser**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**. Desktop users can copy signed-in cookies from Chrome, Safari, Firefox, Zen, or Helium ([Import browser sessions](./browser-import.md)).
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

## Pick elements, annotate, and record

- **Element picker & annotations**: Pick elements or annotate regions on the page to attach them directly into the composer as inline context chips.
- **Screen recordings**: Record browser interactions directly from the tab toolbar. Configure **Browser recording frame rate**, **Show key presses in recordings**, and **Show mouse presses in recordings** in **Settings → Browser**.

## Agent browser access

Agents can open tabs, navigate, click, type, inspect accessibility snapshots, and take screenshots using T3 Code's `preview_*` tools.

- Toggle **Settings → Browser → Agent browser access** (per environment or project override; takes effect when the next agent session starts). When it is off, T3 Code also stops turning on [Claude in Chrome](./providers-claude.md#claude-in-chrome) automatically. Your own Claude in Chrome settings, such as `--chrome`, still apply.
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.
