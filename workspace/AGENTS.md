# App Broadcast workspace guidance

At the start of every session, read the canonical [workspace README](README.md), its TODO and applicable app sections. Then read the applicable repository and nested AGENTS files. Root links are convenience links. Edit the canonical files directly under app_broadcast_sdk/workspace. Read the latest README before editing and merge with the user's current notes. Review both repositories for related documentation and broken links.

The workspace TODO is authoritative. Retain unfinished items and move completed work to formal docs and concise history. Keep all affected documentation current, including app docs only where work is authorized. Separate SDK availability, integration, local verification and deployment.

Only process the app notes requested by the user. Split distinct behaviors, retain stable IDs, and update the same workspace README with implementation and acceptance evidence. Preserve unresolved, inaccessible, partially implemented and unverified text verbatim. Remove a raw instruction only once its corresponding scope has been implemented, verified and recorded. Keep the notes headings for reuse. Treat backlog items and tentative notes as planning.

The two sibling repositories are independent local Git roots. Keep the parent unversioned. Use temporary keys and isolated checkouts for tests. External push, publishing, deployment and edits to consuming repos require authorization. Bootstrap without them.
