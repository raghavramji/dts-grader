-- Run once using the migration owner AFTER migrations. Assign strong passwords outside Git.
-- API and worker use separate connections, neither uses postgres/service-role database access.
create role dts_api login nosuperuser nobypassrls;
create role dts_worker login nosuperuser nobypassrls;
grant usage on schema app to dts_api,dts_worker;
grant execute on function app.can_access(uuid) to dts_api,dts_worker;
grant execute on function app.consume_request(text,integer) to dts_api;
grant execute on function app.form_link(text) to dts_api;
grant select,insert on app.form_versions,app.form_recipients to dts_api;
grant update(token_hash,expires_at,revoked,submission_id) on app.form_recipients to dts_api;
grant insert on app.rubrics to dts_api;
grant select on app.organizations,app.users,app.memberships,app.rubrics to dts_api;
grant select,insert on app.students,app.submissions,app.jobs,app.results,app.import_batches,app.audit_events,app.scan_batches,app.scan_pages to dts_api;
grant update(status,revision,committed_at) on app.scan_batches to dts_api;
grant update(status,skip_reason,submission_id) on app.scan_pages to dts_api;
grant update(name) on app.students to dts_api;
grant select,insert on app.classes,app.class_enrollments to dts_api;
grant update(name,term,archived,revision) on app.classes to dts_api;
grant update(active) on app.class_enrollments to dts_api;
grant select on app.class_enrollments to dts_worker;
create policy worker_roster_read on app.class_enrollments for select to dts_worker using(true);
grant update(published_result_id,student_id) on app.submissions to dts_api;
grant update(status,committed_count) on app.import_batches to dts_api;
grant select,insert,delete on app.request_nonces to dts_api;
grant select on app.rubrics,app.submissions,app.results,app.students to dts_worker;
-- SELECT FOR UPDATE needs UPDATE on at least one column, even without a write.
-- The worker locks submissions to serialize result version allocation.
grant update(id) on app.submissions to dts_worker;
grant select,update on app.scan_batches to dts_worker;
grant select,insert,update on app.scan_pages to dts_worker;
create policy worker_roster_read on app.students for select to dts_worker using(true);
grant select,update on app.jobs to dts_worker;
grant insert on app.results,app.audit_events to dts_worker;
do $$ declare t text; begin
  foreach t in array array['submissions','jobs','results','audit_events','scan_batches','scan_pages'] loop
    execute format('create policy worker_access on app.%I to dts_worker using(true) with check(true)',t);
  end loop;
end $$;
-- Use your database administration interface to set passwords for each role.
-- Do not grant dts_api membership in dts_worker. Keep app outside exposed Data API schemas.
