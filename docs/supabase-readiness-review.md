# Supabase class-results review

Reviewed 2026-11-20. Live Supabase staging verification is now complete for
synthetic class results, private PDFs, restricted runtime roles, reconnecting,
and a scoped backup/restore exercise. Named classes, enrollment, terms, reports,
and CSV summaries are implemented. See classes-and-staging.md for evidence,
commands, and the remaining production deployment boundaries.

## What is saved

- A scan batch identifies the organization, uploading staff member, module,
  original PDF, processing state, and original page count.
- Every page retains its original number, private PDF, name transcription,
  suggested identity, and confirmed submission link or explicit skip reason.
- Confirmed pages are grouped by stable student ID into one submission per
  student per batch. The combined PDF preserves original scan order.
- A durable job produces a result with MCQ/FRQ points, feedback, question
  evidence, model provenance, rubric version, and source hash.
- Results save as drafts immediately after successful grading. Publication is
  separate. Corrections and regrades retain earlier result versions.
- Failed jobs retain their status and submission; they do not become fabricated
  successful results. Review unresolved pages and failed jobs before calling a
  class complete.

## Corrections made during review

1. Restricted worker roles had SELECT access to submissions but lacked the
   PostgreSQL UPDATE privilege needed by SELECT FOR UPDATE. Result finalization
   locks that parent row to serialize version allocation. Fresh role setup now
   grants UPDATE(id) solely for this row-lock requirement; grading code does not
   update IDs. Migration 004 applies the grant to existing worker roles. The
   trusted worker still has no grant to update publication or student columns.
2. Storage setup previously updated only the size of an existing bucket. It now
   also enforces private visibility and the intended PDF/JPEG/PNG MIME list.

## Verification

Type checks and all 17 automated tests passed. The added integration test uses
restricted dts_api and dts_worker roles for upload, recognition, confirmation,
grading, and retrieval: seven source pages become four student submissions and
four saved draft results. It checks page lineage, combined PDF page counts, and
cross-organization denial. Provider responses and file storage are simulated in
these tests; the database engine is embedded PostgreSQL, not hosted Supabase.

## Required live staging verification

1. Apply all migrations, including 004, using the migration owner; seed rubrics.
   For a fresh project, create runtime roles afterward using runtime-roles.sql.
2. Configure separate restricted API and worker Postgres connections using TLS
   and a direct or session connection. Start both managed processes.
3. Apply storage.sql and configure the server-only Storage secret and bucket.
4. Provision WordPress staff memberships. Upload the synthetic class PDF through
   WordPress, confirm identities, and verify four saved results and private files.
5. Restart API and worker, sign in again, and retrieve those same four results.
   Test a second organization, revoked membership, interrupted grading, and retry.
6. Back up and restore database rows AND private Storage objects. Supabase
   database backups do not include the file bytes stored through Storage.

Do not switch the existing local .env to production before supplying the full
production configuration. Local records are not automatically copied to Supabase.

## Product boundaries

Named classes, enrollment, term labels, module-filtered reports, and summary
exports now provide class grouping without discarding existing submissions.
One batch accepts one module and one attempt per student, up to 100 pages/20 MB.
Current daily organization quotas are 20 scans and 1,000 worksheet submissions.
The gradebook UI reads at most 10,000 attempts and the roster at most 500 students;
those display limits do not delete saved records.

Retention/deletion automation, orphan-file reconciliation, operational alerts,
and a tested combined restore remain production rollout work.

References:
- https://supabase.com/docs/guides/database/connecting-to-postgres
- https://supabase.com/docs/guides/storage/security/access-control
- https://supabase.com/docs/guides/platform/backups
