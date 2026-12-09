# Digital form builder

Implemented locally: configurable multiple-choice and written-response questions,
private answer keys/criteria, 1-10 points per question, up to 30 questions and 100
total points. Publishing creates an immutable copy. Open a published copy to
edit and publish a new copy; existing assignments retain their original content.

## Try it

1. Restart `npm run dev` so migration 006 is applied to the local database.
2. Open Digital forms. Enter a title, add questions, answer choices and keys or
   written-response criteria, then Publish new copy.
3. Assign that published copy to a class with enrolled students. Copy the
   recipient-specific links immediately and share each one privately.
4. Open a student link, answer the worksheet and submit. A second submission
   cannot overwrite the first. Unanswered questions are allowed and score zero
   for MCQs. Links expire in 14 days and staff can revoke or reissue them.
5. Open the assignment's result or the shared class report/gradebook. Digital
   submissions retain their exact questions and answers. Regrade, correct and
   publish using the existing result history workflow.

MCQs are scored deterministically even in simulated mode. Written responses
are simulated by default or sent to the configured provider in live mode.
Digital input bypasses OCR. Grades are saved as drafts; student pages only
confirm submission and do not expose scores, criteria, keys or class rosters.

## Access and deployment

The initial student access model is recipient-specific bearer links, without
student accounts. Possessing a link does not prove who the student is. Tokens
are stored as hashes, included in URL fragments instead of query logs, and
sent in a request header. Revoking the staff member's organization membership
also prevents the student endpoint from accessing assignments they created.
Students must remain enrolled and the class active at submission time.

For hosted WordPress, set `PUBLIC_WORKSHEET_ORIGIN` on the backend to its public
HTTPS origin. The `/worksheet` student page and `/student-api/worksheet` route
are served by the backend, not the staff-only WordPress proxy. Serve these
paths without shared caching or request-header/body logging. The Docker image
includes student assets. Never put service keys into student pages.

Migration 006 is applied and the digital workflow is verified on Supabase staging.
Apply migrations through 007 before deploying this version. Migration 006 adds form
and recipient tables, digital evidence on submissions, tenant policies, and a
restricted token-lookup function callable only by the backend role. Existing
scanned submissions are unchanged. See backend-operations.md for verification.

## Boundaries

This first version supports multiple-choice and written response, and one
submission per assignment. It does not yet include student accounts, autosave,
branching logic, file-upload questions, electronic signatures, timed tests, or
automatic link delivery. Publishing edited content creates a separate copy;
there is no grouped version-history UI yet. Assignments snapshot enrolled
recipients. Newly enrolled students can receive links by assigning again.

The recipient endpoint now uses a shared PostgreSQL limiter. Live grading quality and the deployed student
page/WordPress flow still require staging validation. No deployment or paid
provider calls are performed by the automated tests.
