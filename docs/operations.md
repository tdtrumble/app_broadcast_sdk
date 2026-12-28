# Publisher and release operations

## Local authoring

Run `pwsh -NoProfile -File publisher/start.ps1` from the SDK. The launcher opens a dedicated Edge app window where available. Add `-ContentRoot <checkout>`, `-DraftDirectory <local-directory>` or `-PrivateKey <external-pem>` as needed. `-UrlOnly` starts the server in the foreground and prints the private local launch URL. Keep that URL local.

Open app content, create or duplicate a disabled notice, fill title/body and local rules, and enable it when ready. Additional settings JSON accepts `conditions`, typed `action`, and compatible optional fields. Release metadata JSON accepts flags, links and version or availability hints. Pick a PNG to attach verified integrity metadata. Drafts are saved to a Git-ignored local directory. Preview with an explicit time, version, platform, event and optional local context/history.

Review signed changes for a dry run, then confirm **Write signed release** to update the content checkout. The review lasts five minutes. Repeat the review after changing fields. Only new referenced PNGs and the selected signed manifest are written. Assets are written before the manifest; an interrupted write can leave an unreferenced PNG. The static build excludes unreferenced files. The commit control commits only the release paths. Resolve conflicts locally before retrying. The push control uses a configured remote and the current branch, with a separate confirmation. The publisher refuses a divergent remote tip and outgoing commits that include files outside the selected app release. Seed a new remote branch separately as described below. Keep the content working tree private until release review.

## Trust provisioning

Run `node tools/keygen.mjs <external-existing-directory> <key-id>` from the SDK. Use an access-restricted directory outside both repositories, deployments and synchronized folders. The tool refuses to overwrite existing key files. Store the private PEM with your backup and access controls. Copy only the public JWK to the app-specific map in content `trust.json` and to the client's pinned trust configuration. Set the release's `keyId` to that map key. Keep separate keys per app so a compromised key cannot authorize another app. Distribute new public keys through an authenticated app release before switching the publisher. Keep the previous key during the transition and remove it from future app versions once no longer needed. Recovery after compromise requires rotating trust in the app and replacing affected releases.

Signing uses system time. Renew each app file before its expiry, even when inert. The static build refuses an expired, unsigned, untrusted or malformed file. Temporary verification keys are created at run time and held in isolated test directories. Producing those keys grants no production trust.

## Rollback

Use **Load for review** with the previous content commit hash. The publisher restores the earlier content as a new release with a higher sequence, the current signing key and a fresh validity window. Review old schedules and announcement revisions. Restore missing referenced images from the previous Git revision before publishing. Leave a revision unchanged when preserving its impression/dismissal history and increment it only when a new display cycle is intended. Publish and verify the rebuilt host. Older cached releases can remain usable until a new poll or the earlier expiry.

## Static hosting and verification

The [web content README](../../app_broadcast_webcontent/README.md) gives the build and Cloudflare Pages settings. The output contains validated manifests and assets only. Keep deployment pointed at that exact fresh output. Choose an HTTPS origin and require direct same-origin responses without redirects. Configure `application/json` and `image/png` by path. Let manifest responses revalidate or use a short shared cache lifetime (for example `public, max-age=300, must-revalidate`). Use long immutable cache lifetimes only for content-addressed images. Enable ETag or equivalent conditional GET and confirm an unchanged `If-None-Match` receives 304. SDK requests do not use cookies. If a future browser client needs cross-origin access, allow its approved origin, permit GET, HEAD and `If-None-Match`, and expose `ETag`; current native adapters need no CORS configuration. Apply equivalent settings and verify the same URL paths and MIME types when moving hosts.

Use the Pages build and serving references for current controls. [Build configuration](https://developers.cloudflare.com/pages/configuration/build-configuration/) · [Build image](https://developers.cloudflare.com/pages/configuration/build-image/) · [Custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/) · [Serving Pages](https://developers.cloudflare.com/pages/configuration/serving-pages/)

After deployment check each app URL, signature and release ID, host expiry behavior, ETag and image bytes. Record real consumer results after an online and offline relaunch. Setup and bootstrap leave hosting and consumer integration pending.

## Private Git setup

Create each private GitHub repository separately when authorized. From each matching checkout, use `git remote add origin <private-url>` and inspect `git remote -v`. When authorized to send local history, run `git push -u origin main` from that checkout. Existing hosted histories may require an explicit merge first. Keep the parent outside Git.
