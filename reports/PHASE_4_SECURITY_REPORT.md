# Phase 4 Security Report
- SQLite: read-only open, single SELECT/WITH only, write/DDL keywords blocked, parameterized queries, row limit. Tested: DELETE/multi-statement/CTE-write rejected; real DB query + blocked UPDATE.
- External writes: email.send/calendar.* always_ask; preview shows provider/account/changes/data/consequences; unapproved execution never calls executor (tested).
- Untrusted content: email/document text extraction flags injection patterns, never follows them (tested).
- Data: size/row/column limits, malformed CSV rejected, source datasets immutable, no eval/generated code, no credentials logged, no silent uploads.
- Capability registry: only implemented capabilities; provider ones unavailable until connected.
