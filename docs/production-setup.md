# Production setup

Use a staging environment before installing on the live staff website. The application is built locally; a real Supabase connection, model call, and WordPress installation must be verified with client-owned accounts.

## 1. Prepare Supabase

1. Create a client-owned Supabase project in the agreed region.
2. Keep `app` out of the exposed Data API schemas.
3. Copy `.env.example` to an ignored `.env`. Use `APP_MODE=production`, `RUN_WORKER=false`.
4. Set `MIGRATION_DATABASE_URL` to a migration-owner Postgres connection with TLS. Never use this connection in the runtime API.
5. Run `npm run db:migrate` from a trusted development/release environment.
6. Execute `supabase/runtime-roles.sql` once as the owner. Assign independent strong passwords to `dts_api` and `dts_worker` through the database administration interface. Do not commit those passwords.
7. Set `DATABASE_URL` to a direct/session Postgres connection for `dts_api`; set `WORKER_DATABASE_URL` only on the worker to its `dts_worker` connection. Both runtime roles must remain non-owner and without BYPASSRLS/superuser access. Connection strings should enforce TLS.
8. Execute `supabase/storage.sql` to create the private `dts-private` bucket or update its size limit. Confirm its 20 MB size and MIME restrictions. The API still limits individual worksheet uploads to 5 MB; the larger bucket limit supports combined class PDFs.
9. Set `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and optional `SUPABASE_BUCKET` on API and worker. This credential is privileged; the server authorizes every file read/write. Do not create public browser policies for this transport.

The API uses scoped transactions with verified staff/organization context. Tests exercise RLS with the restricted role. Migrations and demo seeds are never automatically run by a production API startup.

## 2. Configure the API

Required runtime settings:

```text
APP_MODE=production
RUN_WORKER=false
HOST=0.0.0.0
PORT=3100
DATABASE_URL=<restricted dts_api connection>
SUPABASE_URL=<project URL>
SUPABASE_SECRET_KEY=<server-only key>
WORDPRESS_SITE_ID=<random installation UUID>
WORDPRESS_SECRET=<random secret of at least 32 characters>
ANTHROPIC_API_KEY=<server-only provider key>
ANTHROPIC_MODEL=<supported model selected for this account>
```

Use a managed secret store/environment configuration. The API checks the model configuration before accepting uploads; the worker makes the provider calls. The model is selected by the server, not by submitted browser content.

Build the Docker image from this repo and deploy it behind HTTPS with a single API instance initially. Forward only the necessary port. Allow 32 MB JSON requests for class scans (a 20 MB PDF grows when base64 encoded); other endpoints retain the 8 MB request bound. Do not disable certificate validation.

The fixed production API URL must be an HTTPS origin with no path prefix, e.g. `https://grading-api.example.com`. It is configured server-side in WordPress. The API does not expose the demo dashboard or anonymous staff access in production.

## 3. Provision the organization and staff

With the owner connection available only for this controlled CLI operation:

```powershell
npm run bootstrap -- --site INSTALLATION_UUID --subject 12 --name "Staff administrator" --organization "Dollars to Scholars"
```

`subject` is the existing WordPress user's numeric ID. The command prints the new organization UUID. To add staff to that same organization:

```powershell
npm run bootstrap -- --site INSTALLATION_UUID --subject 34 --name "Staff member" --organization-id ORGANIZATION_UUID --role staff
```

Supported domain roles: viewer, staff, reviewer, admin. Use `reviewer` when a user should correct/publish. An ordinary WordPress role alone does not create a backend membership. Revoking `app.memberships.active` removes backend access; removing the WordPress capability blocks the plugin.

## 4. Start the worker

Run a separate managed background process using the same image:

```text
node build/apps/api/src/worker-entry.js
```

Worker settings: `APP_MODE=production`, `WORKER_DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, and optional bucket. It does not need the WordPress signing secret or API database connection.

This implementation uses `app.jobs` for grading and `app.scan_batches` for class-scan recognition with `FOR UPDATE SKIP LOCKED`. It avoids a pgmq extension dependency so embedded Postgres and Supabase share the job logic. The worker runs one recognition loop and one grading loop. Both use leases, heartbeat renewal, fencing tokens, and a maximum of three attempts. End-to-end provider requests are not exactly once: an accepted call with a lost response may be charged again on retry.

## 5. Install the WordPress plugin

```powershell
npm run plugin:build
Compress-Archive -Path dist/dts-grader -DestinationPath dts-grader-wordpress.zip
```

Install/activate the zip through WordPress, or upload `dist/dts-grader` to the plugins directory. The server needs PHP 8+, custom plugin support, and outbound HTTPS.

In server-side `wp-config.php`, before the final WordPress bootstrap, define:

```php
define('DTS_API_URL', 'https://grading-api.example.com');
define('DTS_SITE_ID', 'INSTALLATION_UUID');
define('DTS_ORGANIZATION_ID', 'ORGANIZATION_UUID');
define('DTS_SHARED_SECRET', 'the same server-only secret used by the API');
```

Populate these using the site's secret-management process. Create a staff-only page containing `[dts_gradebook]`. Activation grants `dts_access_dashboard` to administrators and creates a `DTS Staff` role. For an existing staff role, grant that capability through the client's normal role management process (for example `wp cap add ROLE_NAME dts_access_dashboard`). Backend roles still govern operations.

Exclude the dashboard page and `/wp-json/dts/v1/` from shared page/CDN caches. Cookie authentication and the REST nonce are required. Keep server clocks synchronized; signed requests expire after 60 seconds and nonces cannot be replayed. The current plugin configuration connects one WordPress installation to one organization; staff with multiple organization memberships need a future organization selector.

## 6. Validate before launch

- Confirm a provisioned staff account can access only its organization's roster, results, originals, and exports.
- Upload a representative PDF and image; verify live extraction and written scoring against human-reviewed examples.
- Close the browser during grading and restart a worker; verify the result remains retrievable.
- Import a historical sample, explicitly match students, correct a score, publish it, and export the published result.
- Disable a staff membership and verify access is denied.
- Exercise WordPress/PHP upload limits, private cache exclusions, and a failed backend request.
- Set provider spend alerts, review access, retention, and deletion procedures.
- Back up private objects separately from database backups; perform a combined restore exercise.

There is no automatic deployment or production data migration in this repository's CI. The workflow runs type checks, tests, builds, and PHP lint only.
