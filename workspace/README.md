# App Broadcast

## TODO

### Needs my input

- [ ] Define Mewjong notifications and independent use cases, including when each fires and how it behaves.
- [ ] Define Ora notifications and independent use cases, including when each fires and how it behaves.
- [ ] Define Swisher notifications and independent use cases, including when each fires and how it behaves.

### Active work

- [ ] Integrate and verify the Unity SDK in Mewjong once a use case is defined and the app changes are authorized.
- [ ] Integrate and verify the shared Dart SDK in Ora on Android and iOS once a use case is defined and the app changes are authorized.
- [ ] Integrate and verify the shared Dart SDK in Swisher on Windows once a use case is defined and the app changes are authorized.

### Blocked or awaiting verification

- [ ] Activate a valid Unity Editor license and rerun package import and EditMode verification. Unity 6000.3.29f1 exited with code 198 before package import.
- [ ] Enable file symlink privileges to replace the two generated root pointers with relative links. Setup reports the exact conflicts and verifies link targets when privileges are available.

- [ ] Provision app-scoped production keys and the production HTTPS origin before a signed deployment.

### Backlog

- [ ] Kyndred
- [ ] Dollworks
- [ ] ForeverGM

## How I work with Codex

At the start of every session, read this README, TODO, relevant app sections and applicable instructions. At the end of every change, keep **all documentation in all locations** current. This includes workspace and repository READMEs, agent guidance, protocol, schemas, SDK examples, publisher help, tests, changelog, decisions, deployment instructions and affected authorized app docs. Check contradictions and broken links. The workspace TODO is authoritative. Update status, blockers, next actions and backlog as work proceeds. Retain unfinished items. Move completed work to formal docs and concise history.

Type free-form instructions under an app's **My implementation notes** and tell Codex which notes to process. Codex processes them when you invoke it. Use either of these requests.

> Process the latest App Broadcast implementation notes for Mewjong.

> Process all pending App Broadcast implementation notes for Mewjong, Ora and Swisher.

Codex reads the latest text only for the requested apps, splits distinct behaviors into independent cases, assigns stable IDs such as MEW-001, ORA-001 and SWI-001, and links TODO entries to them. Retain IDs when behavior changes. Treat tentative ideas and questions as unresolved. Ask only for decisions that materially block work. Unrelated notes and backlog items grant no implementation authorization.

Implement requested cases across all affected components and authorized consuming apps. Test the behavior and record it under the corresponding app in this same README. Each case has its own heading and applicable fields from the template below. Describe actual behavior in enough detail to use it without opening other files.

Remove corresponding raw instructions only after implementing, verifying and documenting the requested scope. Preserve pending, ambiguous, partial, inaccessible and untested portions verbatim, with a blocker and next step. Keep the empty notes heading for reuse. SDK tests establish SDK behavior. An inaccessible app remains unverified. Record local and deployment verification separately. Re-read the latest README and merge before editing the tracked target directly. Preserve links and unrelated edits. Review the diff. Record changes in Git history or the changelog without duplicating raw notes.

## Apps and use cases

| App | Stable ID | Confirmed stack | SDK | Integration status | Verified use cases |
| --- | --- | --- | --- | --- | ---: |
| [Mewjong](#mewjong) | `mewjong` | Unity 6000.3.29f1 / C# | `com.appbroadcast.client` 0.1.0 | SDK available | 0 |
| [Ora](#ora) | `ora` | Flutter 3.44.2 / Dart 3.12.2+, Android and iOS | `app_broadcast` 0.1.0 | SDK available | 0 |
| [Swisher](#swisher) | `swisher` | Flutter / Dart 3.12.2+, Windows first | `app_broadcast` 0.1.0 | SDK available | 0 |

**Planned** means a target or defined case. **SDK available** means there is an installable package. **Integrated** means the consuming app uses it. **Verified** means its acceptance tests ran in the consuming app. Package tests and deployment checks have separate evidence.

### Mewjong

#### My implementation notes

#### Documented use cases

No cases defined.

### Ora

#### My implementation notes

#### Documented use cases

No cases defined.

### Swisher

#### My implementation notes

#### Documented use cases

No cases defined.

<details>
<summary>Use-case template</summary>

#### APP-000 — [Behavior name]

- Purpose and status
- Trigger and local eligibility
- App, platform and version scope
- Schedule, frequency and priority
- Presentation, allowed actions and dismissal
- Offline and failure behavior
- Configuration example and implementation references
- Acceptance tests and verification status

</details>

## Setup and local verification

Use PowerShell 7, Git and Node.js 24. Clone the two independent repositories side by side as `app_broadcast_sdk` and `app_broadcast_webcontent`. From the parent, run:

```powershell
pwsh -NoProfile -File ./app_broadcast_sdk/workspace/setup.ps1
```

If the web content sibling is missing, pass `-WebContentUrl <authorized-url>`. On a Windows host without file symlink privileges, setup leaves pointer files. Review and remove those two generated pointers after enabling Developer Mode or using a symlink-capable PowerShell session, then rerun setup. The canonical editable files are [workspace README](README.md) and [workspace instructions](AGENTS.md) in the SDK repository.

Run local verification from the parent. Use the Unity editor path and Dart executable for your installation.

```powershell
pwsh -NoProfile -File ./app_broadcast_sdk/tools/verify.ps1 -UnityEditor '<path-to-Unity.exe>' -Dart '<path-to-dart.exe>'
```

Start the Windows publisher in browse and draft mode.

```powershell
pwsh -NoProfile -File ./app_broadcast_sdk/publisher/start.ps1
```

To start with signing enabled, add `-PrivateKey '<private-key-path-outside-checkouts>'`. From the content checkout, run `node build.mjs dist` after the three releases and public trust registry are provisioned.

## Bootstrap verification

The publisher, standalone C# and native Dart passed all 26 shared decision cases. Both SDKs fetched a signed synthetic notice and PNG over loopback HTTP, confirmed and dismissed it, retained suppression after an offline restart, rejected tampering and replay, and kept working with network and storage failures. The Dart sample installed the shared package by path. Unity's compiler built the core, adapter and lifecycle sample, and npm packed the UPM package. Unity Editor package import and device verification are pending.

The Publisher launched in an Edge app window. Its local HTTP workflow passed draft, preview, dry-run, signing, write, scoped commit, push to a temporary local remote and rollback checks. Production packaging failed as expected with the unprovisioned drafts. Setup passed creation with pointers, rerun and file-conflict checks.

## Architecture and operations

Clients load the last verified release from local storage and refresh the static HTTPS endpoint asynchronously. App code owns UI, lifecycle events and approved actions. A closed app cannot poll. Withdrawal is bounded by polls and expiry. Apps retain their local defaults indefinitely.

- [SDK repository](../README.md) and [static repository](../../app_broadcast_webcontent/README.md)
- [Architecture and decisions](../docs/architecture.md)
- [Protocol and worked examples](../protocol/v1.md)
- [Client setup and compatibility](../docs/clients.md)
- [Publisher, signing, hosting and rollback](../docs/operations.md)
- [Verification history](../CHANGELOG.md)
