# Classes and verified Supabase staging

## Class workflow

1. Create students in the organization roster.
2. Open Classes, create a named class and optional term, and save its enrollment.
3. Select that class when uploading a class scan or a single worksheet.
4. Confirm page identities. Only actively enrolled students can receive new
   submissions for that class. Each student gets one combined PDF per scan.
5. Open the class report. It includes enrolled students with no attempts and
   former students with historical attempts. Module filters and CSV summaries
   include drafts, published grades, processing, failures, and missing results.
6. View class worksheets to open individual result evidence and history.

Reports average percentages from published worksheet attempts. A newer draft
does not replace an older published grade. Regrades and corrections preserve
earlier results. Archived classes keep reports but reject new submissions and
enrollment changes. Restoring a class allows those operations again.

Existing submissions are kept with no class; enrollment does not retroactively
assign older results to a class. Students may belong to multiple classes. Class
names and terms are labels; stable IDs keep identical names separate.

## Live staging verified on 2026-11-20

- Organization: dts-grading-db; project: dts-grader-staging.
- Project reference: hjmizlqqsvikjobcxbon; region: us-east-1.
- Migrations 001 through 005 and versioned rubrics applied.
- Separate dts_api and dts_worker database roles tested over session pooler TLS.
- Supabase database CA downloaded from the dashboard's official certificate
  link; connections use sslmode=verify-full and sslrootcert. Certificate checks
  were not disabled.
- Seven synthetic scan pages produced four submissions, four draft results,
  and twelve private PDFs (original + seven pages + four combined worksheets).
- A second process reopened connections and retrieved the same results and
  checked the combined PDF hashes.
- Unscoped API-role result reads returned zero rows; wrong organization access
  was rejected; a public URL could not retrieve the private PDF.
- The synthetic organization's database rows and twelve PDFs were backed up
  separately and restored to an isolated local PostgreSQL database and files.
  Row counts, file hashes, and foreign-key checks passed.
- All 18 local automated tests, type checks, production build, dashboard syntax
  check, and WordPress plugin packaging passed. Browser verification covered
  class creation, four-student enrollment, seven-page upload, grouping, and the
  resulting four saved drafts in the class report.

All grades used for these infrastructure checks are explicitly synthetic. No
paid model calls were made. This verifies persistence and permissions, not
handwriting recognition accuracy or live WordPress/PHP execution.

## Repeat staging checks

The ignored .env.staging holds owner and restricted-role connections and the
server-only Storage key. The owner password must never be used in a runtime
API. The existing .env and local data were not changed.

```powershell
npm run staging:setup
npm run staging:smoke
npm run staging:verify
npm run staging:backup-check
```

Setup applies missing migrations and private bucket settings. On first setup,
it creates the runtime roles, generates passwords, and appends their connection
URLs to .env.staging. Existing role passwords are not rotated on repeat setup.
The smoke check creates a new isolated synthetic organization; it refuses to
start if the project already has pending grading or recognition work. Run it
only on an idle staging project without a concurrent worker. It leaves its
synthetic records intact for inspection. Verify reuses the latest run IDs in
.data/staging-smoke.json and makes no model calls.

Backup evidence lives in .data/staging-backups under a unique directory per
run. This is a scoped synthetic recovery exercise, not an automated full-project
backup service. Production still needs scheduled off-site database AND object
backups, retention, protected copies of runtime secrets, and a full production
restore exercise. The local backup also contains synthetic identity records;
keep .data ignored.

## Deployment boundary

The normal local application continues using its local database. Creating the
Supabase project does not redirect existing local uploads or copy local records.
The isolated browser verification runs at port 3101 with simulated AI and its
own .data/classes-preview directory. Restart the normal app with npm run dev
to load the new classes feature with the existing local AI settings.

For production, follow production-setup.md: deploy the API and separate worker
with their restricted database connections, install the rebuilt WordPress
plugin, provision actual staff memberships, and configure signed WordPress
requests. Use a portable certificate mount path in deployed connection URLs;
the staging URLs contain the local certificate path. Do not copy the migration
owner password or smoke-test identity into the production API.

Official references:
- https://supabase.com/docs/guides/database/connecting-to-postgres
- https://supabase.com/docs/guides/platform/ssl-enforcement
- https://supabase.com/docs/guides/platform/backups
