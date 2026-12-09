# Backend completion and operations

Verified 2026-12-09. WordPress and public website deployment are excluded from
this work at the user's request.

## Completed and verified

- Supabase staging migrations 006 (digital forms) and 007 (shared request
  counters) applied. A read-only readiness check proved the database operational
  before migration was retried. The earlier retry was blocked by automatic
  approval review while the project was starting; the readiness condition was
  subsequently resolved without bypassing that review.
- Restricted API/worker roles created and retrieved a digital assignment and
  saved its grade into the same student/class database as the scanned sample.
  The checks covered private answer keys, invalid answers, repeated submission,
  immutable evidence, and retrieval through fresh connections.
- Five concurrent student receipt reads passed (slowest 745 ms in the recorded
  staging run). Local tests cover five simultaneous submissions and four worker
  polls producing a single attempt/result. These are concurrency smoke checks,
  not a production capacity certification.
- Live provider smoke checks passed on the bundled synthetic worksheet: visible
  student name, three MCQ marks, written response continued onto page two, and
  a typed response matching the expected three-point rubric. The initial live
  extraction returned invalid JSON; a rerun passed. Existing job retries handle
  transient invalid model output. No claim of reliable handwriting accuracy is
  made from this small sample, which uses handwriting-style fonts.
- Per-user and student-token limits now live in PostgreSQL and are shared
  between API instances. Student-IP checks add a higher-level limit; do not
  blindly trust client-supplied forwarding headers when deploying behind a proxy.
- Single-upload PDFs are parsed and constrained to 100 unencrypted pages.
  PNG/JPEG headers are dimension-checked to 25 megapixels / 12000 px per side.
  This is not antivirus scanning or a full image decoder audit.
- Signing-secret rotation supports a previous secret until an explicit expiry.
  Expired secrets and replayed signatures remain rejected. No live credentials
  were rotated as part of testing.
- Full application backup encrypts rows and private objects with AES-256-GCM,
  checks authentication before restoration, and restores into a fresh local
  database with foreign keys enabled. Wrong-key recovery is rejected.
- The encrypted staging archive restored two organizations, five submissions,
  five results, digital definitions/recipients and 12 files. Stored file hashes
  and database row counts matched. An independent storage audit found zero
  missing files, bad hashes or old unreferenced files. No student records/files
  were deleted.
- Backend health returned no failed jobs/scans, expired leases or overdue jobs,
  and detected a recent successful local backup. All 25 automated tests passed.

## Commands

```powershell
npm run staging:status
npm run staging:setup
npm run staging:digital
npm run staging:digital:verify
npm run evaluate:live
npm run ops:backup
npm run ops:restore-check -- .data/encrypted-backups/ARCHIVE.dtsbackup
npm run ops:health
npm run ops:audit-storage
npm run ops:cleanup
```

Live evaluation makes up to three billable provider calls per run using only
the bundled fictional worksheet. Other checks use simulated grades. Results
are not published and real student files are not used.

## Backups and key custody

`.env.operations` is Git-ignored and contains BACKUP_KEY (64 hex characters) and
BACKUP_DIRECTORY. Keep a protected recovery copy of that key in the client's
approved secret store, separate from archives. Losing it makes archives
unrecoverable. Keep old keys while retaining archives encrypted under them.
Do not paste keys or archives into chats, logs, Git or public artifact storage.

The commands currently load .env.staging and .env.operations. For production,
set OPERATIONS_DATABASE_URL to a dedicated privileged operations connection and
supply the corresponding Storage settings on a protected operations host. Do
not share the operations credential with the runtime API or worker. Remote
connections require certificate verification; the Docker image includes the
public Supabase CA, mount/use its appropriate path in hosted connection URLs.

Archive scope is the app schema and files in the configured DTS private bucket.
It intentionally excludes transient request nonces/rate counters and does not
back up unrelated Supabase Auth users, WordPress content, runtime passwords or
other buckets. Recreate runtime roles separately using the documented role
setup after a disaster. Use the matching application release when restoring.
The implementation fails above 100,000 rows per table or objects per bucket,
and above 20 MB per object; larger deployments need native export tooling.

Only fully completed archives receive a .dtsbackup suffix. Failed writes leave
.partial files for investigation; never treat those as recovery points.
Restoration cannot overwrite the live database: it always creates an isolated
local directory. Inspect recovered data before an operator performs a planned
production restore.

## Monitoring and cleanup

Health exits nonzero on failed jobs/scans, expired leases, grading queued over
15 minutes, or missing/stale local backup receipts (36 hours). It outputs counts
without student names or answers. A scheduler must alert on nonzero exit and
missing runs; the command alone cannot detect its own host being offline.

Storage audit verifies every referenced object's checksum and reports objects
unreferenced for more than 24 hours. Its report stays in ignored .data. It does
not delete candidates. Rate cleanup removes only counters older than a day.

For HMAC rotation set WORDPRESS_PREVIOUS_SECRET and its ISO timestamp
WORDPRESS_PREVIOUS_SECRET_EXPIRES_AT, deploy the new current secret, switch the
caller, then remove the expired previous secret. Do not leave indefinite overlap.

## Deliberately inactive / external dependencies

- Recurring backup scheduling and off-site replication: awaiting the client's
  approved durable destination and always-on scheduler. The crontab example is
  a template, not an active task. Local encrypted backups alone are not a
  production backup service.
- Alert notifications and provider-spend alerts: require the client's chosen
  notification channel/provider account settings. No messages were sent.
- Retention/deletion: awaiting an agreed retention period and deletion policy.
  Automatic student-data deletion remains off. No retention duration was guessed.
- Real handwriting acceptance: needs representative human-reviewed client
  worksheets. The synthetic smoke test is evidence of connectivity/function,
  not a measured accuracy benchmark.
- External malware scanning and recovery outside the app schema require the
  client's chosen services and operational policy.

These dependencies cannot be completed honestly by generating more local
configuration files. WordPress access and public deployment remain outside scope.
