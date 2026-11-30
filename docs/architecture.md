# DTS Grader: database and WordPress system design

Design proposal • October 19, 2026 • Based on repository commit `af81f4ff9fff3cc2347b41fd1f1cfbccefe01a51`

**Recommendation:** use Supabase Postgres for application records, Supabase private Storage for worksheets and artifacts, the existing WordPress staff login, a custom WordPress dashboard plugin, and a small TypeScript backend with an asynchronous grading worker. Keep the API and worker in one application repository with shared grading and validation code. They can run as two process types on one managed container platform.

This is a design for review, not a deployed implementation. Provider capabilities and pricing were checked against official documentation on the design date. Workload estimates below are assumptions to validate in a pilot.

## 1. Requirements and assumptions

**Confirmed by the client**

- The existing website uses WordPress and already has staff and administrator logins.
- Staff should see results for their organization.
- The system must support existing result imports and new worksheet submissions.
- There is currently no shared grading database and no established student identifier system.
- This engagement should begin with design before implementation.

**Proposed initial scope**

- Staff create/select a student, select a module, upload a worksheet, and track grading.
- Staff browse their organization's gradebook and student history.
- Authorized reviewers inspect source evidence, correct results, and publish a result.
- Administrators import historical records, reconcile student identities, manage memberships, and export data.
- Begin with one organization if that is the actual deployment; keep organization ownership in the schema from day one.
- Student accounts are unnecessary for this staff-facing first version.

**Assumptions requiring confirmation before production**

| Item | Planning assumption | Design consequence |
|---|---|---|
| WordPress access | Custom PHP plugins can be installed | If hosting prevents this, use a separate portal with an agreed authentication integration |
| Volume | 10,000 worksheets/month for sizing examples | Benchmark with actual daily and classroom peaks |
| Submission format | One student's worksheet per submission; PDF/JPEG/PNG | Mixed-student PDFs require a separate splitting and identification workflow |
| File policy | Initially 10 MB, 10 PDF pages maximum | Proposed product limits, not claims about provider limits |
| Access scope | Staff may view their whole organization | Class-only permissions would add staff-to-class assignments |
| Review | New AI results start as drafts | Organization can later enable automatic publication after evaluation |
| Retention | Client defines retention before launch | Input worksheets, grades, raw model output, and audit logs can have different lifetimes |
| Existing data | Some records may remain in browsers or CSV exports | Inventory and export them before clearing browser data |

## 2. What the repository actually does

The inspected repository contains `index.html`, `api/claude.js`, and `vercel.json`. It does not include an application database, user management, or a persistent background job system.

The browser reads a PDF or image, selects one of twelve financial-literacy rubrics, calls Claude to extract marked answers and written text, scores the three MCQs locally against a hardcoded answer key, then calls Claude again to grade the written response. Images are resized/compressed in the browser; PDF input is encoded for the request. These details come from the [grading implementation](https://github.com/raghavramji/dts-grader/blob/af81f4ff9fff3cc2347b41fd1f1cfbccefe01a51/index.html#L441-L558).

The current saved grade contains:

| Existing field | Meaning |
|---|---|
| `id` | Browser-generated millisecond timestamp |
| `studentName` | Free-text student label |
| `rubricKey`, `rubricName` | Module selection |
| `mcqScore`, `mcqMax` | Multiple-choice aggregate |
| `frqScore`, `frqMax` | Written-response score |
| `totalScore`, `totalMax`, `percent` | Summary totals |
| `feedback` | Written-response feedback |
| `date` | Browser-generated ISO timestamp |

These summaries are saved to `dts_grades` in browser `localStorage`. The gradebook does not persist the worksheet, per-question marked answers, extracted written answer, prompt version, or model request metadata. CSV exports carry summaries too. See [saved records](https://github.com/raghavramji/dts-grader/blob/af81f4ff9fff3cc2347b41fd1f1cfbccefe01a51/index.html#L549-L558), [local storage](https://github.com/raghavramji/dts-grader/blob/af81f4ff9fff3cc2347b41fd1f1cfbccefe01a51/index.html#L596-L617), and [CSV export](https://github.com/raghavramji/dts-grader/blob/af81f4ff9fff3cc2347b41fd1f1cfbccefe01a51/index.html#L708-L720).

The current API route forwards a client-supplied Anthropic API key and request body to Anthropic. It has no application-level staff authorization. The browser chooses the model and submits the prompts. See [the proxy](https://github.com/raghavramji/dts-grader/blob/af81f4ff9fff3cc2347b41fd1f1cfbccefe01a51/api/claude.js).

**Implications for this project:** historical summaries can be preserved, but missing evidence cannot be reconstructed from those summaries. Future grading must move server-side so that the browser cannot submit an authoritative score, select an arbitrary billable model, or change the answer key. Student identification, evidence retention, provenance, and review are part of the database design.

## 3. Architecture and ownership

```mermaid
flowchart LR
    B[Staff browser] -->|WordPress session and REST nonce| W[WordPress dashboard plugin]
    W -->|Signed staff request over HTTPS| A[TypeScript application API]
    A -->|Scoped transactions| P[(Supabase Postgres)]
    A -->|Authorize exact object access| S[Supabase private Storage]
    A -->|Atomic job enqueue in Postgres| Q[Supabase Queue / pgmq]
    B -->|Authorized upload capability| S
    Q --> J[Grading worker]
    J -->|Job-scoped source access| S
    J --> L[Anthropic API]
    J -->|Fenced result commit| P
    W -->|Poll status and read results| A
    A -->|Return authorized result data| W
```

| Component | Owns | Deployment boundary |
|---|---|---|
| WordPress | Staff login, site content, dashboard page/block/shortcode | Existing website |
| Dashboard plugin | Same-origin REST routes, WordPress capability gate, verified identity forwarding, UI assets | Versioned PHP plugin |
| Application API | Domain authorization, student records, upload reservations, imports, results, publishing, exports | Managed Node/TypeScript web process |
| Grading worker | Source validation, extraction, deterministic MCQ scoring, written-response grading, checkpoints | Managed background process using the same codebase |
| Supabase Postgres | Canonical records, memberships, result history, transactional queue | One production project initially |
| Supabase Storage | Private originals, processed inputs, model artifacts, imports, temporary exports | Private buckets with explicit access controls |
| Anthropic | Worksheet interpretation and written-response assessment | External model provider |

**Why Supabase fits.** Student-to-submission relationships, organization membership, transactional writes, and reporting suit Postgres. Supabase also supplies file storage and a Postgres-backed queue. The combination avoids operating a separate database, object store integration, and Redis queue initially. [Database overview](https://supabase.com/docs/guides/database/overview), [Storage overview](https://supabase.com/docs/guides/storage), [Queues](https://supabase.com/docs/guides/queues).

**Why keep an application API.** Imports, authorization, score validation, publication, idempotency, and grading orchestration are application rules. Housing them in one backend keeps WordPress integration thin and allows a future portal or mobile client to use the same API.

**Why use a worker.** Grading consists of multiple network calls and may need file processing and retries. An open browser request is a poor durability mechanism. Use a managed background process whose lifetime does not depend on an HTTP timeout. Supabase Edge Functions can handle bounded orchestration, but their documented runtime and CPU limits make a general worker the more flexible default for this workflow. [Edge Function limits](https://supabase.com/docs/guides/functions/limits).

**Alternatives considered**

| Option | Assessment |
|---|---|
| WordPress MySQL and private file service | Viable if the client wants all application maintenance in PHP; still needs explicit tenant isolation, a durable worker, and private file delivery |
| Standard managed Postgres plus object storage | Also sound; more components to configure independently |
| Supabase-only functions and Auth | Viable for a bounded workload or new portal; existing WordPress login needs a deliberate identity bridge |
| Document database | Adds little value for the primary relational reporting workload; JSONB already accommodates variable extraction output |
| Direct browser writes of completed grades | Reject for authoritative new results: users could change scores and ownership fields |

## 4. WordPress integration and identity

Use a custom plugin with a shortcode or block such as `[dts_gradebook]`. Ship its JS/CSS with the plugin and register `/wp-json/dts/v1/...` routes. The UI can be plain JavaScript or a small React bundle; a separate Next.js application is unnecessary for the initial integration.

**Request flow**

1. Staff log in through the existing WordPress login.
2. The dashboard calls its own WordPress REST routes with the session cookie and `X-WP-Nonce`.
3. Each route's `permission_callback` checks a dedicated capability such as `dts_access_dashboard`.
4. The plugin takes the actor ID from the authenticated WordPress session. It does not accept a browser-supplied actor ID.
5. The plugin signs the outbound backend request using a per-installation secret held in server configuration. The API verifies the signature, registered site, timestamp, and one-use nonce.
6. The backend maps `(registered_site_id, wordpress_user_id)` to an internal `app_user_id`, then checks active membership and the requested operation against its own database.
7. It returns only the authorized response projection.

WordPress officially supports cookie-authenticated REST requests with nonces and custom endpoint permission callbacks. A nonce is CSRF protection; the session and capability checks establish access. [WordPress authentication](https://developer.wordpress.org/rest-api/using-the-rest-api/authentication/), [custom endpoints](https://developer.wordpress.org/rest-api/extending-the-rest-api/adding-custom-endpoints/).

**Signed server request contract:** use a standard HMAC-SHA256 implementation and sign the HTTP method, exact request target including query, timestamp, one-use nonce, authenticated actor ID, and SHA-256 digest of the exact body bytes. Use a key ID for rotation; verify in constant time, enforce a short clock window such as 60 seconds, and reject reused nonces. A retry uses a fresh signature/nonce and the same application idempotency key. Store accepted nonces in a shared TTL store or database table, not process memory. The target backend URL is fixed server configuration.

This is an internal server-request signature, not a WordPress cookie that Supabase understands. The API verifies it before any database query. No custom Supabase JWT or second staff password is required for phase one.

**Domain permission authority:** the backend membership table is canonical for organization roles. WordPress capabilities control entry to the feature; they do not replace backend object authorization. Bootstrap the first organization administrator through a controlled setup operation. An ordinary WordPress administrator does not automatically receive application-wide access across organizations. Organization membership changes and WordPress account disablement must both be exercised in acceptance testing.

**Identity trust limit:** the integration trusts a registered WordPress installation to attest its logged-in users. A compromise of that installation could impersonate users from that installation. Restrict each installation to its registered organizations, protect staff/admin login, and avoid exposing its signing secret to the browser. If the client requires the grading system to resist compromise of WordPress itself, choose an independent identity provider and separately authenticated portal instead.

**Supabase Auth:** not required initially. Internal staff UUIDs belong to `app_users`, not `auth.users`. A future Supabase Auth or enterprise identity integration can attach another external identity to the same internal user; verify linkage explicitly rather than matching email automatically.

**Hosting prerequisite:** confirm custom plugin support, outbound HTTPS, staging access, and reverse proxy/cache controls. Do this before estimating implementation effort.

## 5. Data model

Use relational columns for ownership, identity, scores, lifecycle, and filters. Use versioned JSONB for rubric definitions and variable model output. Keep file bytes in private object storage. Use UUID primary keys and UTC `timestamptz` dates.

```mermaid
erDiagram
    ORGANIZATIONS ||--o{ MEMBERSHIPS : grants
    APP_USERS ||--o{ MEMBERSHIPS : holds
    APP_USERS ||--o{ EXTERNAL_IDENTITIES : maps
    ORGANIZATIONS ||--o{ STUDENTS : owns
    STUDENTS ||--o{ SUBMISSIONS : submits
    SUBMISSIONS ||--o{ FILES : retains
    SUBMISSIONS ||--o{ GRADING_JOBS : schedules
    SUBMISSIONS ||--o{ RESULTS : versions
    RUBRIC_VERSIONS o|--o{ RESULTS : evaluates
    RESULTS ||--o{ QUESTION_RESULTS : contains
    ORGANIZATIONS ||--o{ IMPORT_BATCHES : imports
    IMPORT_BATCHES ||--o{ IMPORT_ROWS : stages
    RESULTS ||--o{ RESULT_EVENTS : reviews
```

The diagram omits some foreign keys for readability. Cross-tenant integrity rules below apply to every tenant-owned relationship.

| Table | Essential fields and rules |
|---|---|
| `organizations` | `id`, `name`, `status`, timestamps; initial organization can be a single row |
| `app_users` | `id`, display label, active status, timestamps; staff identities only |
| `external_identities` | `user_id`, `provider`, `issuer/site_id`, `subject`; unique `(provider, issuer, subject)`; WordPress numeric IDs are only unique within a registered site |
| `memberships` | `organization_id`, `user_id`, `role`, active/revoked status; unique `(organization_id, user_id)` |
| `students` | `id`, `organization_id`, `student_code`, `display_name`, optional external roster ID, active/archived status, creator; unique `(organization_id, student_code)`; partial uniqueness on a non-null roster ID within its declared source |
| `rubric_versions` | `id`, `module_code`, `version`, `name`, immutable definition JSONB, definition hash, publication date; unique `(module_code, version)`; definition contains item keys, answer keys, FRQ criteria, maximum scores, scoring rules |
| `submissions` | `id`, `organization_id`, nullable `student_id` for unresolved legacy records, initial rubric version for new submissions, source kind, uploaded-by user, workflow status, `latest_result_id`, nullable `published_result_id`, creation date, original reported date, import linkage, client request ID |
| `files` | `id`, `organization_id`, submission/job/result/import linkage as appropriate, kind, private bucket, generated object path, byte size, verified MIME, SHA-256, processing status, retention deadline; unique object location; never a permanent public URL |
| `grading_jobs` | `id`, `organization_id`, `submission_id`, actual `rubric_version_id`, pipeline/prompt versions, status, stage, attempt count, next retry date, lease token, heartbeat/lease expiry, extraction checkpoint file, error code, start/finish dates |
| `results` | `id`, `organization_id`, `submission_id`, monotonic version, nullable producing job ID, source `ai/import/human_revision`, `detail_level`, previous result ID, actual rubric version or explicit legacy unknown, score components and maxima, feedback, model provenance, actor and creation date; immutable once committed |
| `question_results` | `organization_id`, `result_id`, rubric item key, item type, extracted marks JSONB, selected answer, extraction state, transcribed text, earned/max points, feedback; unique `(result_id, item_key)` |
| `result_events` | `organization_id`, `result_id`, action `reviewed/published/unpublished`, actor, reason, timestamp; append-only; corrections create a new `results` row rather than editing an old one |
| `import_batches` | `id`, `organization_id`, uploader, source type, upload file ID/hash, parser version, status, accepted/rejected/duplicate counts, timestamps |
| `import_rows` | `organization_id`, batch ID, row number, original payload JSONB, source record ID, mapping choices, validation errors, resolution state, created submission/result IDs; unique `(batch_id, row_number)` |
| `audit_events` | `organization_id`, actor/integration, action, entity type/ID, request ID, structured change metadata, timestamp; avoid full worksheet or answer content in audit payloads |
| `idempotency_requests` | `organization_id`, principal, operation, key, request digest, processing outcome/resource IDs, expiry; unique `(organization_id, principal, operation, key)` |

Operational tables also include registered WordPress installations/signing-key metadata, replay nonces, queue data, and integration credentials. Secrets belong in a secret store or encrypted configuration, not ordinary readable application rows. Class/cohort membership can be introduced when the client's roster model is clear; do not invent school/class hierarchy before discovery.

**Student IDs**

- Generate an internal UUID when a staff member creates a student.
- Show an organization-local code such as `DTS-004281` in roster pickers and exports.
- Keep names editable and non-unique. Names such as “Alex Smith” and the old default “Student” cannot establish identity.
- Let administrators bulk-create students from a roster and map an external roster identifier later.
- For a future student merge, retain a merge audit record and preserve submission history. Require a deliberate administrator action.
- A new submission normally requires selecting a student. Imported rows may remain unresolved and excluded from student-level reporting until reviewed.

**Result semantics**

A submission is an actual worksheet attempt. A result is one interpretation of that attempt. A new worksheet attempt creates a new submission. Regrading the same stored worksheet creates a new job and result version on the same submission. Human correction creates a new result version with `previous_result_id`, a reason, and reviewer identity.

`latest_result_id` identifies the newest committed interpretation; `published_result_id` identifies the version approved for official reporting. They can differ. Both must reference a result belonging to that same submission and organization. Publication is transactional and uses an expected current version to detect concurrent edits. A late worker must not overwrite a reviewer's newer correction or change publication automatically.

Completed result bodies are immutable during normal operation. Retention/deletion workflows may remove them under the client's approved data lifecycle policy; immutability is not a promise to retain personal information forever.

**Scores and integrity**

- Use numeric score columns with nonnegative checks and `earned <= maximum`; v1 rubrics require whole points.
- Enforce `total_score = mcq_score + frq_score` and `total_max = mcq_max + frq_max`, with positive total maximum.
- Compute percentage from totals; round only for presentation. Preserve historical reported percentage separately in import provenance.
- Validate question-level sums against aggregates inside the result-finalization transaction. A cross-row total cannot be protected by a simple column `CHECK` alone.
- Reject unknown item keys, duplicate answers, missing mandatory items, incorrect maxima, nonnumeric values, and invalid feedback shapes.
- New AI/human results must reference the rubric version actually applied. Unknown historical rubric versions stay unknown rather than being assigned today's definition.
- Add `UNIQUE(organization_id, id)` on tenant-owned parents and use composite foreign keys for children. For example, a submission's `(organization_id, student_id)` references the corresponding pair on `students`.
- Apply the same ownership checks to result pointers, file links, prior result references, and import links. Add composite keys including submission ID where needed to prevent linking a result to a different submission in the same organization.
- `UNIQUE(producing_job_id)` for non-null job IDs prevents one job from committing multiple machine results. Lock the submission when allocating its next result version.

**Initial indexes**

- `memberships(user_id, organization_id)` for active access checks.
- `students(organization_id, student_code)` and an organization-scoped normalized name index for roster search.
- `submissions(organization_id, created_at DESC, id DESC)` for gradebook pagination.
- `submissions(organization_id, student_id, created_at DESC)` for student history.
- `results(organization_id, submission_id, version DESC)` and unique producing job ID.
- `grading_jobs(status, next_retry_at)` for pending/retry scheduling; indexes supporting lease expiry checks.
- `question_results(result_id, item_key)` and indexes on tenant foreign keys.
- `audit_events(organization_id, created_at DESC)`.

Add broader JSONB, text-search, or partitioning indexes only after measuring actual queries.

## 6. Authorization and database access

| Role | Organization results | Submit worksheets | Import/export | Correct/publish | Manage staff |
|---|---|---|---|---|---|
| Viewer | Read | No | No | No | No |
| Staff | Read | Yes | Export if granted | No | No |
| Reviewer | Read | Yes | Export if granted | Yes | No |
| Organization admin | Read | Yes | Yes | Yes | Yes, within own organization |
| Worker | Assigned job inputs only | No | No | Commit machine output only | No |

For a small client, staff and reviewer permissions can be assigned together. Keep capabilities explicit so they can be separated later. Platform support access should be exceptional, time-limited, and audited.

**API checks:** every read, list, aggregate, export, source download, mutation, and background action verifies ownership. A caller can request an organization but the API must validate active membership. A browser-supplied organization ID, student ID, or object path never grants access. Return a consistent inaccessible/not-found response for unauthorized object identifiers.

**Database enforcement:** place domain tables in a private application schema outside the exposed Data API schemas. Use a dedicated runtime Postgres role without `BYPASSRLS`, superuser privileges, or table ownership. Enable/force RLS for tenant tables, restrict grants, and keep schema migrations on a separate owner role. If exposed views are added later, configure their security behavior deliberately. [Supabase RLS guide](https://supabase.com/docs/guides/database/postgres/row-level-security).

For WordPress-backed requests, the API sets verified `app.user_id` and selected `app.organization_id` with transaction-local Postgres configuration inside a transaction. Policies check both organization ownership and active membership. Missing context denies access. Set context on every transaction and never leave it attached to a pooled connection. Because this is an application-controlled identity context, a compromised API/database runtime credential remains trusted infrastructure; RLS is defense in depth, not an identity verifier for arbitrary SQL clients.

Worker access should go through narrow claim/checkpoint/finalize operations bound to a live job lease. A worker does not need arbitrary access to staff or student lists. Privileged SQL functions require fixed `search_path`, fully qualified names, explicit authorization, and revoked default public execution privileges. [Database function security](https://supabase.com/docs/guides/database/functions).

The backend may need a privileged Supabase Storage credential to issue signed capabilities. Isolate that credential in its storage module, authorize access before issuing each capability, and keep it off WordPress and the browser. Supabase secret/service-role keys bypass RLS; merely enabling RLS does not constrain their access. [Supabase data security](https://supabase.com/docs/guides/database/secure-data).

## 7. New-submission workflow

1. **Reserve.** Staff select the student and rubric. `POST /v1/submissions` validates access and returns the submission ID plus a signed upload capability for an exact generated path. The row starts at `awaiting_upload`. Store an idempotency key and expected upload metadata.
2. **Upload.** The browser uploads file bytes directly to private Storage. This avoids routing large files through PHP. The capability must prohibit arbitrary paths and overwrites; use bucket-level limits plus server validation. Its lifetime must follow the actual signed-upload API contract.
3. **Finalize upload.** `POST /v1/submissions/{id}/submit` verifies the reserved object exists, belongs to the reservation, and has plausible metadata. In one Postgres transaction, mark the submission queued, insert the grading job, enqueue its job ID through `pgmq`, and append the audit event. Concurrent finalization requests return the same job.
4. **Validate source.** The worker claims a lease, downloads the reserved source through authorized access, computes SHA-256, verifies actual file type/size/page count, checks safe decoding, and runs the agreed malicious-file checks. Invalid files become rejected with a safe error. Prevent client overwrite/delete of finalized inputs.
5. **Extract.** Claude transcribes marks and written answers. Save the validated extraction checkpoint and exact source/processed-input hashes so a later FRQ retry can reuse it.
6. **Score.** Backend code scores MCQs against the pinned rubric version. Claude grades the FRQ using the pinned criteria and prompt. Validate its structure and score bounds.
7. **Commit.** In a short transaction, verify the current lease/fencing token, insert the immutable result and all question rows, verify totals, update `latest_result_id` if appropriate, finish the job, and acknowledge/archive the queue message. Do not hold a database transaction open during model calls.
8. **Review.** The UI receives the draft result through status polling. A reviewer checks the evidence, creates a correction version if needed, and publishes the chosen version.

```mermaid
sequenceDiagram
    participant U as Staff browser
    participant W as WordPress plugin
    participant A as Application API
    participant D as Postgres and queue
    participant S as Private storage
    participant J as Worker
    participant M as Claude
    U->>W: Create submission (session + nonce)
    W->>A: Signed verified staff request
    A->>D: Check membership and reserve upload
    A-->>U: Submission ID and upload capability (via WP)
    U->>S: Upload worksheet
    U->>W: Finalize upload
    W->>A: Signed submit request
    A->>D: Atomic job creation and enqueue
    A-->>U: 202 and status URL (via WP)
    J->>D: Claim job and lease
    J->>S: Fetch assigned source
    J->>M: Extract answers
    J->>D: Persist extraction checkpoint
    J->>M: Grade written response
    J->>D: Commit validated result and acknowledge job
    U->>W: Poll status
    W->>A: Read authorized result
    A-->>U: Draft result (via WP)
```

Suggested job states: `queued`, `validating`, `extracting`, `grading`, `retry_wait`, `succeeded`, `failed`, `rejected`, `cancelled`. Submission upload state and result publication are separate from job state; an old published result remains readable while a regrade runs.

Start polling every few seconds while the dashboard is visible, then back off. Stop on completion and hidden tabs. Realtime is optional later. At scale, measure PHP and API polling traffic as well as grading volume.

## 8. Grading correctness and provenance

Pin the rubric definition, extraction prompt, FRQ prompt, scoring code/pipeline version, requested model, and available returned model/version metadata for every job/result. Save provider request IDs, token usage, duration, and safe error categories for troubleshooting and cost analysis. A versioned source file or immutable definition can hold the exact prompts; a hash alone is insufficient if the source is later lost.

Retain raw provider responses and parsed extraction in restricted, retention-controlled artifacts; only send the dashboard the fields it needs. Record which original and processed bytes were sent to the model. If the original image is later recompressed differently, it must not silently replace the evidence for an older result.

The existing extraction prompt urges the model to find exactly one marked option. The new extraction contract should allow `single`, `blank`, `multiple`, and `unclear`, preserve per-option marks, and flag ambiguous cases for review. A genuinely blank or multiply marked answer can be scored according to rubric policy; an unreadable scan should not silently become a confident wrong answer. Keep model-reported confidence distinct from measured accuracy.

Treat worksheet text as untrusted student content. Separate instructions from that content, use structured output validation, do not allow model tools or arbitrary network access, and test student attempts to influence the grading instructions. The model cannot choose a student, organization, object location, or authoritative rubric. Do not send student names or roster IDs to the provider when they are unnecessary; note that scanned pages themselves may contain names.

Use a small client-approved set of anonymized, manually graded worksheets to evaluate extraction and grading before automatic publication. Track ambiguous-answer detection, MCQ transcription errors, FRQ disagreements, and reviewer correction rate. Re-evaluate when changing model, rubric, prompts, or preprocessing. A saved configuration improves traceability but does not guarantee identical future model output.

## 9. Historical imports and external ingestion

**First inventory the real sources.** Since there is no shared database, data may exist only in browser storage or prior CSV exports. Staff should export from each browser/profile/origin where the grader was used. Browser data that was already deleted cannot be recovered through the new database.

Prefer a controlled JSON export of `dts_grades` if a temporary export utility is added to the old app. The current CSV is usable for summary import but lacks the original `id` column and does not consistently escape student names; review suspicious rows instead of inventing repairs.

**Import workflow**

1. An organization admin uploads a JSON/CSV source. Save the original privately with a hash, uploader, parser version, and timestamp.
2. Parse into staging rows; do not immediately publish into the gradebook.
3. Show validation errors, unknown modules, invalid dates, score inconsistencies, duplicate candidates, and student mapping decisions in a dry-run preview.
4. Match known external roster IDs where available. Otherwise suggest name matches for human review. Do not auto-merge identical names or rows labelled “Student.”
5. On commit, create a historical submission and immutable imported result per accepted row. Set `source=import`, `detail_level=summary_only`, and leave unavailable question evidence absent.
6. Preserve the reported time and original payload. Use the server receipt/import time separately; the old browser clock is not trusted provenance.
7. Keep historical rubric version and model metadata unknown when absent. A module code does not prove which historic criteria were used.
8. Reconcile accepted, rejected, unresolved, duplicate, and skipped row counts. An admin explicitly chooses whether validated historical results should be published.

**Deduplication:** exact re-upload of the same source batch should be detected by organization, source identity, and source hash. A source system with stable record IDs uses unique `(organization_id, source_system, source_record_id)`. `Date.now()` from browser storage is not globally unique; scope it to a declared source export/browser provenance. CSV has no ID, so use batch hash plus row number for exact-batch repeat protection and surface cross-batch content matches as duplicate candidates. Identical marks and dates may represent legitimate separate submissions.

**Other systems posting results:** provide a server-to-server ingestion endpoint with revocable, organization-scoped credentials and a versioned result contract. These writes are labelled imported/unverified provenance and require the configured review policy. Do not give public browsers a way to post a trusted authoritative new AI grade. Inputs from future web forms go through submission/worker processing.

Large imports should run in the worker, with per-row status and resumable chunks. Never hold a PHP request open for the entire batch.

## 10. API contract

The following are backend API paths. WordPress exposes a constrained proxy under `/wp-json/dts/v1`; it does not forward arbitrary URLs or headers.

| Endpoint | Purpose | Permission |
|---|---|---|
| `GET /v1/me/organizations` | List current active memberships | Signed staff identity |
| `GET /v1/students` | Organization roster search with cursor pagination | Organization read |
| `POST /v1/students` | Create UUID/student code and editable name | Submit/manage roster |
| `GET /v1/rubrics` | Published rubric choices without private answer-key data | Organization access |
| `POST /v1/submissions` | Reserve new worksheet attempt and upload | Submit |
| `POST /v1/submissions/{id}/submit` | Finalize upload and enqueue once | Submit |
| `GET /v1/submissions/{id}` | Status and selected/latest/published result metadata | Organization read |
| `GET /v1/results` | Filtered gradebook; student/module/date/status and cursor | Organization read |
| `GET /v1/results/{id}` | Result details and authorized evidence metadata | Organization read |
| `POST /v1/submissions/{id}/regrades` | New job using an explicit rubric/pipeline version | Reviewer |
| `POST /v1/results/{id}/revisions` | New correction result; requires reason and expected version | Reviewer |
| `POST /v1/results/{id}/publish` | Set published pointer with concurrency check | Reviewer |
| `POST /v1/files/{id}/download` | Issue short-lived signed read URL after ownership check | Evidence read |
| `POST /v1/imports` | Reserve/import historical source | Organization admin |
| `GET /v1/imports/{id}` | Preview and row-level progress/errors | Organization admin |
| `POST /v1/imports/{id}/commit` | Commit reviewed mapping and accepted rows | Organization admin |
| `POST /v1/integrations/results` | Ingest completed external results with provenance | Scoped integration credential |
| `POST /v1/exports` | Create authorized export job | Export capability |

Example new-submission request, from the authenticated dashboard:

```json
{
  "organization_id": "organization-uuid",
  "student_id": "student-uuid",
  "rubric_version_id": "rubric-version-uuid",
  "file": {
    "name": "worksheet.pdf",
    "content_type": "application/pdf",
    "size_bytes": 182400
  }
}
```

The strings above are descriptive placeholders; the implementation validates real UUIDs. Organization membership and all referenced objects are checked server-side. Client file metadata is a claim until verified.

Example completed result projection:

```json
{
  "schema_version": 1,
  "submission_id": "submission-uuid",
  "result_id": "result-uuid",
  "version": 1,
  "source": "ai",
  "detail_level": "full",
  "review_status": "draft",
  "student": { "id": "student-uuid", "code": "DTS-004281" },
  "module_code": "G1",
  "rubric_version": 1,
  "scores": {
    "mcq": { "earned": 2, "maximum": 3 },
    "frq": { "earned": 2, "maximum": 3 },
    "total": { "earned": 4, "maximum": 6 },
    "percent": 66.67
  },
  "feedback": "Two criteria were met; a third specific saving goal was missing."
}
```

Use `201` for resource creation, `202` for accepted asynchronous processing, `401` for invalid authentication, `403` for denied operations, `404` consistently for inaccessible objects, `409` for conflicting idempotency payloads or stale versions, `413` for excessive upload size, `422` for invalid data, and `429` for quotas/rate limits. Return safe error codes plus request IDs; keep provider diagnostics private.

An `Idempotency-Key` on side-effecting operations is scoped to principal, organization, and operation and bound to a request digest. Same key plus same body returns the original outcome. Same key plus different body returns `409`. Preserve permanent source IDs and job uniqueness beyond the idempotency-cache retention window.

## 11. Reliability and failure recovery

Supabase Queues uses pgmq and visibility windows. Treat processing as **at least once end to end**: a worker can finish work and lose its connection before acknowledgment. Delivery claims within a visibility window do not make external model calls exactly once. [Queues](https://supabase.com/docs/guides/queues), [pgmq reference](https://supabase.com/docs/guides/queues/pgmq).

| Failure | Required behavior |
|---|---|
| Staff double-click submit | Idempotency key and one active initial job return the same resource |
| Upload succeeds but finalization never happens | Reservation remains pending; scheduled cleanup removes expired orphan objects after the allowed upload lifetime and grace period |
| Database commit fails | Submission queue transition and job enqueue roll back together |
| Worker crashes | Visibility expires, a new worker acquires a new lease token, and resumes from the latest valid checkpoint |
| Slow worker outlives lease | Heartbeat extends lease; expired worker cannot finalize because its fencing token is stale |
| Model rate limit/temporary outage | Respect retry guidance, use exponential backoff/jitter, cap attempts and organization concurrency |
| FRQ call fails after extraction | Reuse pinned, validated extraction checkpoint |
| Invalid model JSON or out-of-range score | Bounded repair/retry followed by review/failure; never silently coerce into a passing grade |
| Queue message delivered after success | Detect existing final result by job ID and acknowledge without grading again |
| Model accepted request but response was lost | Record uncertain attempt; retry may incur another charge and produce a different output |
| Reviewer edits while regrade completes | Expected-version check and publication rules preserve the reviewer's decision |
| WordPress unavailable | Already queued grading continues; users return to persisted status when WordPress recovers |
| Database/storage restore | Reconcile object manifest, results, jobs, and queue; suppress automatic regrading until completed jobs are identified |

Use bounded retries, a failed-job queue/state with a visible administrator retry action, per-organization concurrency quotas, and an operator-visible backlog. Start with a small global concurrency limit and adjust to measured provider capacity.

A periodic reconciliation task checks stale upload reservations, jobs with expired leases, pending jobs missing queue messages, orphaned temporary files, and failed export/import jobs. Maintenance uses a managed scheduler/worker service independent of WordPress visitor traffic.

## 12. Files, privacy, and lifecycle

Use private buckets with generated paths such as:

```text
worksheets/{organization_uuid}/{submission_uuid}/original/{file_uuid}.pdf
artifacts/{organization_uuid}/{job_uuid}/extraction.json
artifacts/{organization_uuid}/{job_uuid}/provider-response.json
exports/{organization_uuid}/{export_uuid}/gradebook.csv
```

These are illustrative bucket/path combinations; enforce ownership through the database and access broker rather than relying on path secrecy. Use immutable file UUIDs, prevent upsert/overwrite after finalization, and avoid names/emails in object paths.

Private Supabase buckets support access-controlled reads and signed download URLs; public buckets allow anyone holding a URL to retrieve files. Keep worksheets, model artifacts, and exports private. [Storage bucket access models](https://supabase.com/docs/guides/storage/buckets/fundamentals).

- Issue short-lived download capabilities after checking membership, for example a 60-second download link. Already issued links remain usable until expiry, so keep lifetimes brief.
- Restrict bucket MIME/size settings and verify actual bytes after upload. Defend against malicious PDFs, decompression bombs, and excessive page/image dimensions.
- Render names, transcriptions, and feedback as text, never interpolated HTML. The existing gradebook uses HTML string construction for some student data; replace that pattern during UI integration.
- Use a real CSV serializer and neutralize spreadsheet formula prefixes in text cells. Audit exports and expire their stored files.
- Set private/no-store responses and exclude dashboard/API routes from shared WordPress/CDN page caches. A cache entry must never reuse one organization's results for another user.
- Keep API keys, signed capabilities, raw worksheets, names, and transcriptions out of ordinary logs and analytics.
- Keep the Anthropic key server-side and configure model/token limits on the backend. Remove the shared production flow that asks users to save API keys in browser storage.
- Agree with the client which data may be sent to the AI provider, the processing region, retention, deletion process, and staff access policy before production.
- Implement lifecycle deletion as a tracked, retryable workflow: revoke access, remove queued work, delete object bytes through the Storage API, delete/anonymize database records as required, and retain only permitted audit metadata. A database row deletion alone does not remove object bytes. [Storage schema guidance](https://supabase.com/docs/guides/storage/schema/design).
- Define how deletion requests are reapplied after a backup restore and when expired backups age out. Avoid copying real student records into development.

## 13. Reporting rules

Define the gradebook's meaning before building analytics. Default official reports use each submission's `published_result_id`. Draft/unpublished results appear in a separate staff review filter. Count submissions and students separately, and show unresolved imports as their own category.

For repeat worksheet attempts, choose one explicit reporting policy: latest published attempt per student/module, first attempt, highest attempt, or all attempts. Recommend latest published attempt for a current gradebook and all attempts for history. If no explicit assignment date exists, define “latest” using an accepted attempt timestamp plus a stable tie-breaker; do not use regrade completion time to make an older attempt appear newer.

Distinguish mean percentage across attempts from points-weighted percentage. For example, `AVG(score/max)` and `SUM(score)/SUM(max)` can differ across modules with different maxima. Show which definition a dashboard uses. Historical and newly generated results should remain filterable by source and detail level.

Expose question-level analytics only when detailed evidence exists. Imported summary-only results must not contribute invented per-question answers. Organization filters apply to counts, charts, exports, and search suggestions as well as result detail pages.

## 14. Capacity, service targets, and costs

These are sizing examples, not measured traffic forecasts or service guarantees.

| Assumption | Arithmetic | Approximate consequence |
|---|---|---|
| 10,000 worksheets/month; 30 days | 333/day | Low average database write volume |
| 2 model calls per first-pass worksheet | 20,000 calls/month | Excludes retries and regrades |
| 2 MB average stored original | 10,000 × 2 MB | 20 GB of originals added/month |
| 12-month retention of those originals | 20 GB × 12 | 240 GB before derivatives/exports/backups |
| 10 KB structured records/result set | 10,000 × 10 KB | 100 MB/month before indexes, history, logs, queue retention |
| 1,000 worksheets arriving together; 30 seconds average processing; 5 concurrent slots | 1,000 × 30 / 5 | About 100 minutes to drain under ideal conditions |
| Target 1,000 worksheets/hour at the same duration | 1,000 × 30 / 3,600 | At least 9 concurrent slots at full utilization; provision headroom and check model rate limits |

Actual image/PDF input size, token use, model latency, and provider limits must be measured. Model API spend can dominate storage/database spend. The repository's current model string is an observed implementation detail, not a recommendation to use that model indefinitely.

**Cost model**

```text
monthly cost = database/project plan + extra compute/projects
             + worker/API hosting + file storage/egress
             + AI tokens and retries + monitoring/backups

AI cost = sum over extraction and grading calls
          ((input_tokens × input_rate + output_tokens × output_rate) / 1,000,000)
```

As checked October 19, 2026, Supabase Pro starts at $25/month; listed inclusions include 8 GB database disk per project, 100 GB file storage, and 250 GB egress. Additional compute/projects, overages, and backup features may increase the bill. This is only the database/storage platform baseline; API/worker hosting and AI usage are separate. Verify the live [Supabase pricing page](https://supabase.com/pricing) when quoting the client.

Use the pilot's token logs to estimate per-worksheet cost for the selected model. Set per-organization daily quotas, concurrency limits, maximum input pages, backend token ceilings, and spend alerts. Keep expensive model selection behind server configuration.

**Proposed initial service targets:** p95 gradebook API reads under one second at the agreed load; submission acceptance within two seconds after upload verification in ordinary conditions; no loss of a successfully committed job under process restart; grading completion target to be set from observed p95 provider latency and burst backlog. These are engineering targets pending a load test, not an uptime SLA.

Scale worker concurrency first when queues grow. Tune query plans and database compute when read/write latency justifies it. Add read replicas, caching, or a separate analytics system only for measured needs. A cache must include authorization scope and honor membership revocation; initial uncached private reads are simpler.

## 15. Operations, backups, and deployment

Use separate development/staging/production data and credentials. Prefer local development and synthetic/anonymized fixtures; use a separate staging project for integration tests. Put the Supabase project, application hosting, Anthropic billing, and WordPress plugin ownership under client-controlled accounts with documented administrator handoff.

Version migrations, rubric seeds, prompts, backend code, plugin releases, and API contracts in source control. Use additive database migrations before application changes that depend on them. Back up before destructive migrations. Rolling back application code should not require deleting newly stored results.

Health/observability should cover API latency/error rate, WordPress proxy failures, upload rejection rate, queue depth and oldest job age, stage durations, retries, model token spend, ambiguous extraction rate, reviewer correction rate, and orphan cleanup. Correlate request/job/submission IDs without logging student content. Alert on a growing queue, prolonged lease expiry, elevated failed grading, storage/database capacity, and spend thresholds.

Supabase database backups do **not** include the actual files stored through Storage. Maintain a separate object backup/replication process and a manifest linking file paths and checksums to database records. Test restoring database records and files together. [Database backup documentation](https://supabase.com/docs/guides/platform/backups).

Choose recovery objectives with the client. Daily backups imply potential loss since the last backup, which can approach a day. If the client needs a smaller recovery point objective, evaluate PITR and a matching object protection process. A provisional four-hour restore target requires a timed restore exercise; it is not guaranteed by selecting a plan. Restore to an isolated environment first, reconcile queue/job state to avoid duplicate billable grading, reset required custom-role credentials, then reopen writes.

Maintain a short operator runbook for failed imports, stuck jobs, signing-key rotation, revoked staff access, storage cleanup, model outages, quota changes, result correction, and restore. Assign a named owner for support and updates after handoff.

## 16. Delivery plan and acceptance criteria

Implement in vertical slices so the client can review real workflows early.

| Phase | Deliverable | Acceptance evidence |
|---|---|---|
| 0: Discovery | Confirm host/plugin support, org boundary, rubric ownership, data inventory, retention and workload | One representative worksheet and historical export mapped to the design; permissions agreed |
| 1: Shared read-only gradebook | Supabase schema, student UUIDs/codes, backend membership enforcement, WordPress plugin login bridge, historical import preview | Staff can view the same shared records across browsers; unresolved identities are visible; a second organization's records remain inaccessible |
| 2: New grading | Private upload, pinned rubrics, durable queue/worker, checkpoints, validated full results, status UI | Upload and grading survive browser closure and worker restart; scores and evidence are stored correctly |
| 3: Review and reporting | Versioned corrections/regrades, explicit publication, reporting policy, private exports, audit trail | Original result remains available; concurrent reviewer changes are detected; exports obey organization and publication rules |
| 4: Production handoff | Quotas, load evaluation, monitoring, backup/restore exercise, runbook, client account ownership | Client signs off on measured workflow/costs and can operate failures and restore records/files |

**Required verification before launch**

- Tenant isolation for detail reads, list filters, statistics, source downloads, exports, and guessed UUIDs.
- Disabled/revoked users, forged signed requests, replayed nonces, wrong registered site, and stale timestamps.
- RLS denial with missing transaction context and no context leakage between pooled requests.
- Repeated submit/commit calls, duplicate queue delivery, worker crash after provider call, and worker crash after result commit.
- Lost leases and stale workers cannot overwrite a current result.
- Import retries, exact-batch duplicates, duplicate names, unknown rubric versions, malformed CSV, inconsistent totals, and unresolved students.
- Genuine blank/multiple/unclear MCQ cases, malformed model JSON, instruction-like student answers, invalid FRQ scores, and provider errors.
- Correction/publication races, separate attempted/regraded histories, and report denominators.
- Signed upload path/overwrite restrictions, oversized and disguised files, shared-cache exclusion, HTML escaping, and CSV formula neutralization.
- Restore exercise that includes database, private object bytes, and prevention of duplicate grading after recovery.

**Decisions still needed from the client:** actual organization/class structure; who can review/export; whether draft AI results require review; expected workload and peak batches; WordPress host/plugin permissions; initial roster source; retention and recovery objectives; region/provider data-handling requirements; current-grade reporting rule. These refine this design without preventing a first shared gradebook and student identity implementation.

**Recommended first build milestone:** staff log into the existing WordPress site, import or create a small roster, review a historical import preview, and open an organization-scoped shared gradebook backed by Supabase. Then connect the durable grading pipeline using the same student, submission, and result model.
