# Gate 3 — Classification

`src/shared/classifier.ts`: deterministic keyword scoring in Arabic/English/German, mixed-domain secondary domains, missing-requirement hints, original request preserved, `correctClassification` (user wins), optional injected small-model fallback for ambiguous requests with failure-safe deterministic fallback. Classification executes nothing and grants no permissions.
