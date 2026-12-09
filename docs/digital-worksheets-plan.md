# Digital worksheets: scope proposal

Status: initial form builder implemented locally. See digital-forms.md for the
supported scope, individual-link access assumption, tests, and deployment steps.
The remainder of this document records the original broader proposal.

## Shared student record

Keep the existing organization, student UUID, class, submission, grading-job,
result-history, review, and publication model. Add digital worksheet inputs to
the same product and Supabase database. Do not create a separate student list
for online forms or match digital submissions by a typed name.

Both input paths converge on validated answers:

```mermaid
flowchart LR
  P[Scanned worksheet PDF] --> O[OCR / answer extraction]
  D[Digital worksheet form] --> V[Validate submitted answers]
  O --> A[Normalized answers]
  V --> A
  A --> G[Server MCQ scoring and written-response grading]
  G --> R[Saved draft result]
  R --> H[Existing review, publication and student history]
```

## Decisions awaiting product input

1. Student access: individual assignment links, student accounts, or staff entry.
2. Form scope: mirror existing module worksheets or provide arbitrary question
   types and question counts.

These decisions change authentication, UI, schema, and grading scope. A general
form builder needs a generalized grading model; the current extraction schema
and worker assume exactly three A-E MCQs and one written response.

## Proposed workflow

1. Staff create a digital worksheet template, enter its actual question text and
   answer choices, and select its grading rubric. Current rubric definitions
   contain answer keys and written-response criteria, not a complete digital
   question bank. Do not treat synthetic sample questions as approved curriculum.
2. Publishing creates an immutable template version with a pinned rubric version.
   Later edits create a new version and do not change existing assignments.
3. Staff assign a specific version to a class and its enrolled students. Snapshot
   the recipients so later enrollment changes preserve assignment history.
4. A student opens their assigned worksheet and completes its questions. The
   assignment determines student, organization, class, template and rubric on the
   server. Do not accept those identities as authority from browser fields.
5. Save draft answers if autosave is included, then finalize with a clear Submit
   action. Submission is atomic and idempotent, and retains the exact submitted
   answers and template version.
6. The server scores MCQs from the private versioned key and grades the written
   answers through the existing provider integration. Digital input skips OCR.
7. Results appear as drafts in the shared gradebook. Reviewers can correct and
   publish through the existing workflow. Label each attempt Digital or Scanned.

## Data additions

| Entity | Purpose |
| --- | --- |
| Worksheet template | Organization-owned definition and module association |
| Published template version | Immutable questions, choices and rubric reference |
| Assignment | Class, published version, dates and retry policy |
| Assignment recipient | Stable student ID, access state and submission status |
| Digital response | Draft or final structured answers tied to a recipient |
| Existing submission | Add digital source and response reference |
| Existing result | Reuse scores, feedback, provenance and immutable history |

Use tenant-scoped foreign keys and RLS for new tables. Separate student-visible
question content from staff-only keys and grading criteria. The student endpoint
must never return the entire roster, another student's work, or a correct-answer
key. Existing WordPress staff authentication does not automatically create
student access.

For assignment-link access, use unpredictable recipient-specific tokens, store
their hashes, support expiration/revocation, and avoid student names/IDs in URLs.
A link identifies the assigned recipient but does not prove who is holding it.
Do not log tokens or include third-party analytics on the student page. If
student accounts are chosen, map each authenticated account explicitly to a
student record and keep staff capabilities separate.

## Grading and report rules

- Validate allowed questions, options, types and response lengths on the server.
  Ignore client-provided scores and identities.
- Keep actual digital MCQ scoring deterministic, including in a demonstration;
  clearly label any simulated written-response assessment.
- Preserve submitted answers as evidence, even when no PDF exists. A PDF export
  can be added separately; storage and download views must handle both sources.
- Pin template and rubric versions on each attempt and regrade. Never apply a
  newly edited answer key silently to an earlier response.
- Keep multiple attempts distinct. A scanned and digital attempt by the same
  student for the same module should not overwrite or merge each other.
- Keep submission and grade publication separate. Decide explicitly whether a
  student sees feedback after submission or only after reviewer publication.

## Implementation and acceptance checks

Implement schema and access rules, template/assignment administration, the
student form, digital grading ingestion, then shared evidence/report views.
Extend WordPress routes and deployment configuration for the chosen student
entry point. Existing local and Supabase modes retain their current storage
boundaries.

Acceptance tests should cover a student with both scanned and digital attempts;
tenant and recipient isolation; hidden answer keys; invalid options; double
submit; expired/revoked access; pinned versions after template edits; enrollment
changes; grading retries; persistence after reconnect; and teacher publication.
Test autosave recovery and retakes if those enter the agreed first-release scope.

No migration, endpoint, form UI, or change to the existing draft PR is included
by this proposal alone.
