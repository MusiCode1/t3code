# Installing the patched fork

The `patched` branch in `ttv20/t3code` carries the changes described in
`PATCH.md`. Upstream remains the local `origin` remote; `fork` points to
`ttv20/t3code`. Merge upstream into `patched` and resolve overlapping features
before pushing. The fork build runs on pushes to `patched` or manual dispatch.

## Install on another computer

The fork publishes a self-contained Linux x64 archive. It does not need Node,
Bun, npm, or a compiler on the target computer. Install the latest personal
nightly with:

```sh
curl -fsSL https://raw.githubusercontent.com/ttv20/t3code/patched/scripts/install.sh \
  | T3CODE_CHANNEL=nightly sh
```

The installer puts the complete runtime below `~/.t3/runtime/versions` and a
`t3` link in `~/.local/bin`. Install and authenticate provider CLIs separately.
Project directories and conversation history are not included.

Run `t3 service install` to install and start the user service. The fork points
its built-in update checks at `ttv20/t3code`, so `t3 update` and service updates
stay on personal releases instead of replacing the build with upstream.

## Build workflow

The workflow uses standard Ubuntu and Windows runners with dependency caching.
It builds the web client, server single-executable, resource monitor, and Linux
x64 self-contained archive, then packages Linux x64 and Windows x64 desktop
clients. The release becomes the public latest release after both desktop
builds are uploaded. macOS Apple Silicon/Intel installers and the Android ARM64
APK build independently and attach their files to the same release. Their
failures do not block the Windows/Linux release.
No provider credentials or T3 database are required. The fork's inherited
upstream workflows are disabled in GitHub.

Windows x64 also builds a standalone CLI ZIP and `t3-<version>-win32-x64.tgz`.
Download the Windows tarball from the release, then in PowerShell run:

```powershell
npm install --global .\t3-<version>-win32-x64.tgz
t3 --version
t3
```

Choose the Windows tarball, not `linux-x64`. The package contains the executable,
native dependencies, and web UI; npm does not fetch the upstream T3 package.
CI installs the tarball offline into an isolated prefix on Windows and runs its
installed command before publishing it. This publishes a GitHub release asset,
not a package to the public npm registry.

## Windows signing and SmartScreen

Windows builds are unsigned by default. To enable signing, configure the
protected GitHub environment described in [Windows signing](03_release.md#fork-windows-signing)
and set the repository variable `FORK_WINDOWS_SIGNING` to `true`. Only the
Windows job on `patched` uses GitHub OIDC. A signing failure stops the build.
Remove the variable to resume unsigned builds. This does not affect Android.

The existing signing code uses SHA256 and Microsoft's RFC3161 timestamp service.
After downloading a signed build, verify it in PowerShell:

```powershell
Get-AuthenticodeSignature .\T3-Code-RTL-Setup.exe | Format-List Status,SignerCertificate,TimeStamperCertificate
```

Substitute the downloaded filename. Expect `Status: Valid`, your publisher,
and a timestamp certificate. Do not modify the executable after signing.

As of October 2026, Public Trust supports organizations in Israel; individual
developers are supported only in the US and Canada. Check the current
[eligibility requirements](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart#prerequisites)
before paying. A developer outside those individual regions needs an eligible
organization or a publicly trusted code-signing certificate from another CA.

A valid signature identifies the publisher; it does **not** guarantee the
first download avoids SmartScreen. Microsoft says even EV certificates no
longer grant immediate reputation. Use the same validated publisher for every
release while reputation develops. A self-signed certificate does not solve
public SmartScreen warnings. See Microsoft's [SmartScreen guidance](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation).

## Telemetry for distributed builds

The fork defaults to Off for new installs. The release workflow disables telemetry
during the build. Users can choose a level in Settings or set
`T3CODE_TELEMETRY_TIER` on the host at runtime. Opted-in events go to
`https://ingest.t3.codes` unless the host sets `T3CODE_TELEMETRY_HOST`.
See [Telemetry](../user/telemetry.md) for the data sent at each level.

## Additional platforms

macOS builds use GitHub-hosted Apple Silicon and Intel runners and the shared
desktop packaging workflow. The fork does not provide Apple signing or
notarization credentials; macOS may require **System Settings → Privacy &
Security → Open Anyway** for the downloaded app.

Android builds a standalone release APK with package ID `com.ttv20.t3code.rtl`,
so it can coexist with the upstream app. It includes its JavaScript bundle and
does not need Metro or an Expo account. Upstream Expo OTA updates are disabled;
install a newer APK from the releases page to update it.

The APK signing key is stored in the repository secrets
`T3CODE_ANDROID_KEYSTORE_BASE64` (PKCS12, alias `T3CodeRTL`) and
`T3CODE_ANDROID_KEYSTORE_PASSWORD` (store and key password). Retain this key for
future builds so installed apps accept updates. The workflow uses its increasing
run number as Android's version code and verifies the package ID, release mode,
bundled JavaScript, and APK signature before publishing.
