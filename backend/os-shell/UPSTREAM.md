# OpenSphere Shell contract provenance

Imported from opensphere-platform/OpenSphere-console, commit dd70d2158c5461a6bc5864da1ee0cfff0555cea4.
`vendor/bounded-schema.cjs` is an unchanged copy of `packages/contracts/runtime/bounded-schema.cjs`.
PolyON adapts the common command boundary rather than importing the legacy agent executor or terminal Pod infrastructure.
Input validation, owner/request binding, fresh authorization, durable mutation receipts, unknown-outcome refusal and proposal-vs-applied distinction are retained in the PolyON adapter.
