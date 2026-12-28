# Client setup and compatibility

| App | Package | Confirmed baseline | Verification scope |
| --- | --- | --- | --- |
| Mewjong | com.appbroadcast.client 0.1.0 | Unity 6000.3.29f1, .NET Standard 2.1 | Standalone C# and Unity reference compilation passed. Editor import and EditMode are pending a valid license. |
| Ora | app_broadcast 0.1.0 | Flutter 3.44.2 and Dart 3.12.2, Android and iOS | Native Dart package check on Windows, device verification pending |
| Swisher | app_broadcast 0.1.0 | Dart 3.12.2, Windows first | Native Dart package check on Windows, consuming app verification pending |

The initial Unity batch run reported no valid Editor license and exited with code 198. With an activated Editor, add `-RequireUnity` to the workspace verification command. This imports the sample package into a disposable project and runs its EditMode tests.

The native clients use .NET HTTP or Dart IO. WebGL and Flutter Web have no adapter in this release. Run the package verification command in the [workspace README](../workspace/README.md).

## Unity

In a consumer's `Packages/manifest.json`, set `"com.appbroadcast.client": "file:../relative/path/to/sdk/unity"` using a path relative to `Packages`, or add the package's `package.json` through Package Manager. Use the 0.1.0 release checkout or pack it with `npm pack ./sdk/unity --pack-destination <output-directory>` from the SDK root. For a private Git UPM install, use the authorized SDK URL with `?path=/sdk/unity#<reviewed-commit>`. The Unity package pins `com.unity.nuget.newtonsoft-json` 3.2.1.

Populate the app's key map with `Protocol.PublicKey(n, e)` from the app's pinned public JWK. Build a `BroadcastClient`, give it installation-scoped `FileStorage` and `HttpsTransport`, and call `Initialize` before any refresh. The `BroadcastHost` sample initializes local state and invokes callbacks on the Unity main thread. Report resume/idle/update or named events at app-owned lifecycle points. Call `CloseStartup` as soon as late UI is unwelcome. Choose platform strings explicitly, aligned to publisher rules. Use the same generated session ID for all events within a session.

## Flutter and Dart

Pin the local SDK commit, and add `app_broadcast` with `path: ../relative/path/to/sdk/dart` under dependencies. For private Git use `git` with the authorized `url`, `path: sdk/dart`, and the reviewed commit in `ref`. Run `flutter pub get`. `dart pub publish --dry-run` is not needed for path/Git installation. Reproduce a source archive with `git archive --format=tar.gz --output=<output-path> <reviewed-commit>:sdk/dart`. Dart package dependencies are pinned in its pubspec.

Use a per-installation application support directory, `FileStorage`, `HttpTransport` and the app's pinned `BroadcastPublicKey` values. Call `initialize()` synchronously, report `BroadcastEvent` values, and run `refresh()` without awaiting it during the first frame. Flutter can dispatch startup and resume from a widget lifecycle observer and use `mounted` and an app-owned startup-window flag before displaying after refresh. On Android and iOS, verify HTTPS reachability and persistence with the application's actual platform configuration. On Swisher, start with the Windows runner and confirm behavior using its installed app profile.

## App integration checklist

1. Provision the app ID, public key map and origin from build configuration. Retain local defaults when content is missing or expired.
2. Report app version, platform, supported presentations and approved action types. Approval of a type does not approve every target. Resolve local route/store identifiers through allowlists and validate trusted link origins before navigation.
3. Query `Evaluate`/`evaluate` for eligible notices. Use `TryClaim`/`tryClaim` to reserve one, render on the app's UI thread, and call `Confirm`/`confirm` only after a successful render. Call `Release`/`release` on failure. If local persistence fails after rendering, keep the claim reserved and retry confirmation when appropriate. Use `Dismiss`/`dismiss` for an acknowledged claim. Keep a single client per installation and app process.
4. Read typed flags with `Flag<T>`/`flag<T>` and caller defaults (bool, string or double). Read optional links and version or availability hints with `LocalHints`/`localHints`. Keep service hints advisory.
5. Request the selected notice's PNG with `AssetAsync`/`asset`. Catch IO/validation/timeouts and fall back to plain text. Render images with bounded native decoding. Use `CancellationToken` or Dart `Cancellation` to end work when the caller is no longer active.
6. Verify the use case in the authorized consumer. Run startup and resume, late refresh closure, installed app restart offline, approved and rejected action targets, expiry, and renderer failure. Record the app, build, target and results in the workspace use case.
