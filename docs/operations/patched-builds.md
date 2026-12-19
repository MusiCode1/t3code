# Installing the patched fork

The `patched` branch in `ttv20/t3code` carries the changes described in
`PATCH.md`. This downstream fork takes updates from that branch. Use official
upstream as a comparison target. Merging it separately can cause the same
conflicts again when the RTL fork catches up.

## Check a sync

Fetch both targets into a full clone. From the repository root with the
workspace dependencies installed, run:

```sh
git fetch https://github.com/pingdotgg/t3code.git main
official=$(git rev-parse FETCH_HEAD)
git fetch https://github.com/ttv20/t3code.git patched
rtl=$(git rev-parse FETCH_HEAD)
node scripts/fork-sync.ts --official "$official" --rtl "$rtl"
```

The report compares `--head` (default `HEAD`) with each target, prints
ahead/behind counts, simulates both merges with Git's merge-tree and lists
server migration numbers shared by different filenames. It leaves branches,
the index and the working tree alone. Conflicts are findings. A failed Git
command stops the report. The hashes beside paths identify previous conflicts
from replaying the last three first-parent two-parent merges (`--history 0`
skips replay).

For comparable measurements, keep both targets and these four references
fixed across runs. Update them together when changing the baseline:

- `--rtl-base f06ec9f6f8` and `--fork-base e786d17ae4` identify the last RTL
  input and the fork immediately before the direct upstream merge.
- `--official-base 68d4f98606` is the official input to that merge.
  The report counts existing TypeScript and TSX files with over 200 added
  plus deleted lines against it, excluding paths containing `.test.`.
- `--sync-base 619f10cc55` is the resulting merge commit.

Classification estimates ownership by path. Catalogs and generated files
come first. For the RTL target, conflicts between the two historical inputs
count as double merges. Changes from RTL base to fork base or from sync base
to head count as local. Remaining conflicts count as RTL.

Save the pre-merge SHA. Resolve conflicts in a separate integration branch
and review the result before executing any merged code. With the reviewed
merge checked out, repeat the command with `--check-from <pre-merge-sha>`
to run `vp run check:changed` against that commit, including affected package
checks and nearby tests. Inspect migration collisions before publishing.

## Fork hooks

Mark each integration point with `// fork(feature) unique-name` or the
equivalent JSX comment. Register the name under its feature and source
path in `scripts/fork-hooks.json`. Both `vp run check` and
`vp run check:changed` reject missing, repeated and unregistered markers.
List extracted modules by repository path without the extension in
`scripts/fork-modules.json`. Static relative imports and re-exports of these
modules from outside the list need a marker immediately above the statement.
Run `node scripts/check-fork-hooks.ts` to check the registry and these imports.

## Daily sync

The scheduled workflow merges ttv20 into `patched`. Before merging it saves
the current branch's catalog helper outside the checkout. On conflict the
helper runs in isolated Python without installing dependencies. It stages
only unambiguous three-way merges by message key under desktop, mobile
and web translation directories. Compiled messages (including arrays and
plural forms) are compared as whole values. Duplicate keys, delete/edit
conflicts, competing edits, ambiguous bases and other file conflicts
require manual review. A failed resolution aborts the merge and reports the paths. A
successful push starts the fork build.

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

The Windows workflow forwards the repository's Azure signing secrets to the
existing desktop and CLI signing steps. Without these credentials the EXE is
unsigned. Configured signing failures fail the build rather than publishing an
unsigned fallback.

To configure Microsoft's [Artifact Signing service](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)
(formerly Trusted Signing):

1. Create an Azure subscription and Artifact Signing account. Register the
   `Microsoft.CodeSigning` resource provider if requested.
2. Complete **Public** identity validation in the Azure portal, then create a
   **Public Trust** certificate profile. Private Trust and Public Trust Test
   profiles do not establish trust for public downloads.
3. Under **Microsoft Entra ID → App registrations**, register an application
   for this build. Copy its Directory (tenant) ID and Application (client) ID.
   Under **Certificates & secrets**, create a client secret and copy its
   **Value**, not its secret ID.
4. In the signing account's **Access control (IAM)**, assign that application's
   service principal the **Artifact Signing Certificate Profile Signer** role,
   ideally scoped to this certificate profile. Contributor/Owner alone does
   not grant signing permission. See Microsoft's [role instructions](https://learn.microsoft.com/en-us/azure/artifact-signing/tutorial-assign-roles).
5. In GitHub **Settings → Secrets and variables → Actions → Secrets**, add these
   **Repository secrets**, not Environment secrets:

| Secret                                           | Value                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `AZURE_TENANT_ID`                                | Directory (tenant) ID                                                                       |
| `AZURE_CLIENT_ID`                                | Application (client) ID                                                                     |
| `AZURE_CLIENT_SECRET`                            | Client secret value                                                                         |
| `AZURE_TRUSTED_SIGNING_ENDPOINT`                 | Endpoint for the account's region, e.g. `https://weu.codesigning.azure.net` for West Europe |
| `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`             | Artifact Signing account name                                                               |
| `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME` | Public Trust profile name                                                                   |
| `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME`           | Exact publisher common name (CN) from the validated certificate, e.g. `Your Legal Name`     |

Use the account's actual region endpoint and publisher common name, not the
example values. Renew the client secret before it expires. Run **Actions →
Build patched T3 → Run workflow → patched** to produce newly signed installer
and CLI files. Existing release files do not change automatically.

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

## PostHog for distributed builds

In PostHog US, create or select the fork's project and copy its **Project token**
from **Settings → Project**. Use the public ingestion token starting with `phc_`.

In the GitHub repository, open **Settings → Secrets and variables → Actions**:

| Type                | Name                       | Value                                    |
| ------------------- | -------------------------- | ---------------------------------------- |
| Repository secret   | `T3CODE_POSTHOG_KEY`       | The project's `phc_` token               |
| Repository variable | `T3CODE_POSTHOG_HOST`      | `https://us.i.posthog.com`               |
| Repository variable | `T3CODE_TELEMETRY_ENABLED` | `true` to enable collection in the build |

Push to `patched` or manually run **Build patched T3** after these code changes
are merged. The workflow embeds these defaults in the server bundled with the
Windows, Linux, and npm/Bun release artifacts. Updating GitHub settings does not
change artifacts that were already built. The ingestion token is public in the
distributed binary even though GitHub stores its source value as a secret.

At runtime, `T3CODE_POSTHOG_KEY` and `T3CODE_POSTHOG_HOST` can override the build's
destination. `T3CODE_TELEMETRY_ENABLED=false` disables collection, including in
builds that enable it by default. Source builds and releases without a configured
project token send no product usage events.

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
