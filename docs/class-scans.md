# Class PDF scans

This workflow supports the confirmed worksheet format: **one worksheet per student (one or more pages), the same module for the entire PDF, and a handwritten student name on every page**.

## Teacher workflow

1. Add the class roster under Students. Names may be duplicated; each student has a distinct code.
2. Open **Scan a class**, choose the worksheet module once, and upload a combined PDF (up to 100 pages / 20 MB).
3. The worker creates a separate, genuine one-page PDF for every original page. The original scan remains private and unchanged.
4. Name recognition transcribes the written student name and any student code from each page. It does not identify a person by their handwriting style.
5. Review the proposed roster assignments. Clear, unique exact matches can be preselected in live mode. Misspellings, unclear/missing names, and duplicate roster names require a choice. Repeated clear matches to the same roster student are expected for multi-page worksheets.
6. Confirm assignments and start grading. Every page must have a student or a deliberate skip reason. All pages assigned to the same stable student ID form one worksheet, including nonconsecutive pages. A live preview lists each student’s source pages before confirmation. Explicitly skip accidental duplicate scans rather than assigning them.
7. Each student’s pages are copied into one genuine PDF in ascending original scan-page order. That combined worksheet becomes an ordinary submission with one grading job, detailed result, corrections, and publication history. The grader reads all its pages together. Results remain drafts until published.

The review table offers a PDF download for each page. If a roster entry is missing, add it under Students and reopen the scan; no PDF preparation or reupload is needed.

For example, Alice on pages 1 and 3 and Ben on page 2 produces Alice’s two-page worksheet (1, 3) and Ben’s one-page worksheet (2). Grouping uses the confirmed roster ID, so two students who share a name remain separate.

## Local simulated mode

By default, actual PDF splitting works, but name recognition and grading are simulated. The UI explicitly labels this. Simulation suggestions illustrate the workflow using demo roster entries; they do not read handwriting and are never preselected in the confirmation form. Use synthetic documents while exploring this mode.

## Read real handwritten names with the database still local

Supabase is not required. In the ignored `.env` file, explicitly configure:

```text
APP_MODE=demo
LOCAL_AI_MODE=live
ANTHROPIC_API_KEY=<your server-side provider key>
ANTHROPIC_MODEL=<supported model chosen for your account>
```

Restart `npm run dev`. The dashboard will show **LOCAL · LIVE AI**. Name recognition and grading then send the selected worksheet pages to the configured model provider and can incur charges. Keep the API key out of chat, browser code, and Git. Confirm the client's authorization and provider data-handling terms before sending real student worksheets.

Recognition is a transcription-and-roster-matching step, not enrollment or handwriting fingerprinting. The model never chooses an internal student ID; the backend matches transcribed text to the organization's roster, and a teacher confirms the assignments. A model's legibility label is not a calibrated accuracy probability. Evaluate actual worksheets before relying on preselected matches.

Each new batch and grading job records whether AI was simulated. A simulated-only worker leaves queued live-AI work paused instead of silently sending pages to the provider. Restarting in live mode resumes eligible work.

## Reliability and data model

- `app.scan_batches` stores the original scan, chosen module, page count, recognition mode, status, lease, and revision.
- `app.scan_pages` stores original page numbers, extracted names, roster suggestions, review state, private split PDF paths, hashes, and recognition provenance.
- Confirmed submissions link to their source batch/page. Every included page links to its submission through a tenant-and-batch-scoped foreign key. The submission keeps its first-page anchor for compatibility. A unique batch/student constraint and locked batch revision prevent duplicate worksheets on repeated confirmation.
- Page analysis is checkpointed. Retried recognition skips completed pages. Lease fencing prevents an expired worker from updating the current review.
- PDF assembly and private storage writes happen before the short commit transaction. Failed or losing confirmations remove their prepared objects. Batch confirmation is atomic: assignments, skips, submissions, and grading jobs commit together. Every source page is accounted for.
- Page downloads, review, and confirmation enforce organization scope. The worker reads only the batch organization's roster.
- Limits: 20 class uploads per organization per day, 1,000 worksheet submissions per day, 100 pages / 20 MB per PDF. Batch confirmation checks the worksheet quota under an organization lock.

For an existing Supabase deployment, apply migrations `002_class_scans.sql` and `003_multipage_worksheets.sql` in order using the migration owner and reapply `supabase/storage.sql` to permit the new 20 MB private-bucket limit. The migration adds grants/policies when runtime roles already exist. Fresh installations receive them from `runtime-roles.sql` after migrations. Configure WordPress/backend hosting to accept the 32 MB JSON transport used for class scans; single worksheet uploads retain their 5 MB file / 8 MB request limit.

## Boundaries

- The batch contains one module and one attempt per student. Mixed modules or multiple separate attempts by the same student require separate batches. Handwritten page numbers are not used to reorder pages; scan the pages in the intended order.
- Name recognition requires a live model key for real handwriting. Tests use synthetic PDFs and injected model responses; no recognition accuracy claim is made from those tests.
- Missing or genuinely ambiguous names cannot be reliably assigned automatically. The teacher's roster decision is the authority.
- Automated retention, orphan-object cleanup, comprehensive file scanning, and key rotation remain part of the production hardening work described in the implementation status.

The PDF implementation uses the documented [pdf-lib page-copy API](https://pdf-lib.js.org/docs/api/classes/pdfdocument#copypages). The recognition adapter sends individual pages through the provider's documented [PDF input support](https://platform.claude.com/docs/en/build-with-claude/pdf-support).
