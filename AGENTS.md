# SDK repository guidance

Read [workspace instructions](workspace/AGENTS.md) and the current [workspace README](workspace/README.md), including TODO and relevant app sections, at the start of each session. Then read any scoped instructions beneath this Git root.

The SDK owns the shared contract, schemas, SDKs, publisher, fixtures and operations. Maintain matching fixture outcomes and the static validator digest whenever changing the protocol. Run the verification command in the workspace README before handing off. Keep app-specific UI and policy in consumers. Keep private signing material and generated files out of Git. See [SDK guidance](sdk/AGENTS.md) and [publisher guidance](publisher/AGENTS.md).
