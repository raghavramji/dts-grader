# DTS Grader

A shared staff gradebook with stable student IDs, private worksheet uploads, background grading, historical imports, review, and versioned corrections. Integrates with the existing WordPress staff login.

**Class scans:** upload one combined PDF with a student name on every page, including multi-page worksheets. The app splits the PDF, reads written names in live AI mode, suggests roster matches, and combines each student’s pages in scan order and creates one grading job per student after teacher confirmation. See [class scan setup and limits](docs/class-scans.md).

## Run the local product

Requires Node.js 22+ (Node 24 recommended). In this repository:

```powershell
npm ci
npm run dev
```

Open **http://127.0.0.1:3100**. The first run creates a local embedded Postgres database and synthetic students/results. Subsequent runs retain your local work in `.data/`. No cloud accounts or API keys are required for this preview.

**Local demo grading is simulated.** It returns sample answers and scores to exercise upload/review/publishing; it does not assess the uploaded worksheet. The dashboard labels this mode. Demo mode refuses external bind addresses, a production environment, and a configured remote database. Do not enter real student information into the demo.

The original single-file grader remains in `index.html` and `api/claude.js`. The new product runs through the Node API and `apps/dashboard`; the original Vercel configuration does not deploy the new backend.

## Included workflows

- Organization-scoped staff access and shared gradebook, with search, module/status filters, and pagination.
- Named classes and terms, enrollment, class-scoped uploads and gradebook filters, class reports, and CSV summaries. See [classes and staging verification](docs/classes-and-staging.md).
- Class PDF splitting, handwritten-name recognition adapter, roster suggestions, per-page review, and atomic batch submission (100 pages / 20 MB).
- Student UUIDs and readable unique codes; duplicate names remain separate students.
- Private PDF/JPEG/PNG upload, file-signature checks, 5 MB maximum, SHA-256 evidence verification.
- Transactional job creation, leases, heartbeats, retry limits, and extraction checkpoints.
- Deterministic server-side MCQ scoring and a server-side Anthropic written-response integration.
- Draft result review, full question evidence, summary score corrections with reasons, immutable earlier versions, explicit publication.
- JSON/CSV historical import preview, per-row validation, explicit roster matching, unresolved identities, repeat-batch protection.
- CSV export of published results only, with spreadsheet formula neutralization.
- WordPress plugin sharing the same dashboard assets and using signed staff requests.

## Repository layout

```text
apps/api/src/              TypeScript API and grading worker
apps/dashboard/            Shared browser dashboard (plain JS/CSS)
packages/grading/          Original rubrics and versioned grading pipeline
supabase/migrations/      Database migrations
supabase/runtime-roles.sql Restricted API/worker roles and grants
supabase/storage.sql       Private Supabase bucket setup
integrations/wordpress/    WordPress plugin source
scripts/                  Migrations, demo seed, provisioning, packaging
tests/                    Endpoint, security, job, import, and persistence tests
docs/                     Setup and implementation boundaries
```

## Verification

```powershell
npm run check
npm test
npm run build
npm run plugin:build
```

Tests use synthetic data and real embedded PostgreSQL, including RLS role checks. HTTP middleware is exercised with in-process Node request/response streams, so no loopback port is required by the tests. They make no billable provider calls.

## Connect Supabase and WordPress

Follow [production setup](docs/production-setup.md). Use separate owner, API, and worker credentials. Never put database passwords, the WordPress signing secret, Supabase privileged keys, or the Anthropic key in browser code or Git.

The API, worker, WordPress plugin, and schema live in this repo but have separate deployment/configuration boundaries. The hosted worker can use the same Docker image with command `node build/apps/api/src/worker-entry.js`.

To test real handwritten names without Supabase, opt into `LOCAL_AI_MODE=live` with a server-side provider key and model. This sends worksheet pages to the provider and may incur charges; the default local mode remains simulated.

See [implementation status](docs/implementation-status.md) for remaining production verification and deliberately deferred features.
- Digital form builder: configurable multiple-choice/written questions, immutable published copies, private class assignment links, and shared student result history. See [digital forms](docs/digital-forms.md).
