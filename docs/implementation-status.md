# Implementation status

## Implemented and locally testable

The dashboard, student roster, shared gradebook, import preview/commit, identity matching, original downloads, summary corrections, result history, explicit publication, published-only exports, HMAC request verification, replay rejection, private file adapter, database RLS/grants, queue leases, checkpoint recovery, and live provider adapter are implemented. Twelve original rubric definitions are preserved in the shared package as version 1.

The original `index.html`, `api/claude.js`, and `vercel.json` are preserved. The new secure backend does not serve the old generic Claude proxy. Use the Node application deployment for the new product.

Local mode stores records in embedded PostgreSQL and files under `.data/`. It uses simulated AI by default; `LOCAL_AI_MODE=live` enables the provider while retaining local storage. Production uses Supabase Postgres and private Storage with a separately configured worker and existing WordPress login.

Class scanning is implemented for one or more pages per student, a handwritten name on every page, and one module selected for the entire file. The app performs real PDF splitting, preserves page provenance, combines all confirmed pages per student in scan order, offers a live handwritten-name transcription adapter, suggests organization-roster matches, and requires explicit teacher confirmation. Simulated local recognition is labelled and never auto-selects a student in the review form. Local live AI can be enabled explicitly without changing the local database. See `class-scans.md`.

## Design decisions in this build

- One codebase, separate API/worker deployment processes; plain JS dashboard shared with the WordPress plugin.
- A PostgreSQL jobs table provides the initial durable queue instead of requiring pgmq in the local engine.
- Bounded server-mediated base64 uploads (5 MB / 8 MB request for single worksheets; 20 MB / 32 MB request for class scans) instead of direct signed browser uploads. WordPress proxies the exact signed JSON bytes. Downloads also go through authenticated backend requests.
- Original files are retained unchanged and verified by SHA-256. No client-side resizing changes the saved evidence.
- Correcting aggregate scores creates a summary-only revision linked to its original detailed result. This avoids claiming the old per-question points sum to the newly corrected aggregate. Full question evidence is available by selecting the original result version.
- Official exports include all published worksheet attempts. The dashboard explicitly labels its average as the mean percentage across published attempts. A latest-attempt-only report is a future feature.
- Imports retain each original record in the batch and result provenance; absent historic worksheet/model/rubric information remains absent.

## Not yet verified against live services

Real Anthropic output quality, PHP/WordPress behavior, and live application hosting still need verification. PHP syntax lint is configured in CI; PHP is not available in the current local build environment.

Supabase staging connectivity, restricted-role writes, private Storage transfers, retrieval through fresh connections, and a scoped synthetic backup/restore were verified on 2026-11-20. Seven pages produced four saved student results and twelve private PDFs. All 18 local automated tests, type checks, production compilation, and plugin packaging passed. Named classes, terms, enrollment, reports, module filtering, and CSV summaries are implemented and browser-tested. See `classes-and-staging.md` for evidence and boundaries. Those checks used simulated grading; no live provider calls were made.

## Remaining before production use

- Agree retention, deletion workflow, recovery objectives, region, provider data handling, and client account ownership. Automated retention/deletion and orphan-file reconciliation are not implemented yet.
- Class scan PDFs are parsed, page-count limited, and checked for unsupported encryption/corruption. Image dimension validation, equivalent single-upload PDF validation, and the client's malicious-file scanning policy still need production hardening. Keep inputs restricted to trusted staff during a staging pilot.
- Evaluate extraction accuracy, including ambiguous marks, against human-reviewed worksheets. Current extraction represents single/blank/multiple marks; explicit unreadable/unclear detection needs evaluation and an expanded schema.
- Exercise load and set model-specific limits. Daily submission quota is transactionally protected; per-user request throttling is process-local, so a multi-instance API needs a shared limiter.
- Add operational alerts, orphan cleanup, key rotation with overlapping key IDs, and comprehensive restore reconciliation before an unattended production rollout.
- Expand roster administration, staff self-service membership management, and large dataset SQL pagination when the actual client workflow requires them. Named classes and enrollment are implemented. Current roster reads are capped at 500, gradebook listing at 10,000; the UI reports gradebook truncation.
- Batch imports currently commit in a bounded transaction (up to 1,000 rows) rather than an asynchronous import worker. Exact-file repeats are prevented; cross-file duplicate candidates require staff review.

The Supabase staging project is configured with synthetic records. The regular local app still saves locally; existing local records are not automatically migrated to Supabase. Production API/worker hosting, the live WordPress connection, and scheduled production backups are not deployed.
