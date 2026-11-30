create schema if not exists app;
create table if not exists app.schema_migrations (name text primary key, applied_at timestamptz not null default now());
create table app.organizations (id uuid primary key, name text not null);
create table app.users (id uuid primary key, name text not null, site_id text not null, subject text not null, unique(site_id,subject));
create table app.memberships (
  organization_id uuid not null references app.organizations(id), user_id uuid not null references app.users(id),
  role text not null check(role in ('viewer','staff','reviewer','admin')), active boolean not null default true,
  primary key(organization_id,user_id)
);
create table app.students (
  id uuid primary key, organization_id uuid not null references app.organizations(id), code text not null,
  name text not null check(length(name) between 1 and 120), created_at timestamptz not null default now(),
  unique(organization_id,id), unique(organization_id,code)
);
create table app.rubrics (
  id text primary key, code text not null, version integer not null, name text not null,
  definition jsonb not null, unique(code,version)
);
create table app.submissions (
  id uuid primary key, organization_id uuid not null references app.organizations(id), student_id uuid,
  module_code text not null, source text not null check(source in ('upload','import','demo')),
  original_name text, object_key text, content_type text, sha256 text,
  created_by uuid not null references app.users(id), created_at timestamptz not null default now(),
  attempt_at timestamptz not null default now(), published_result_id uuid,
  request_key text not null, request_hash text not null,
  unique(organization_id,id), unique(organization_id,created_by,request_key),
  foreign key(organization_id,student_id) references app.students(organization_id,id)
);
create table app.jobs (
  id uuid primary key, organization_id uuid not null, submission_id uuid not null, rubric_id text not null references app.rubrics(id),
  status text not null default 'queued' check(status in ('queued','running','retry_wait','succeeded','failed')),
  stage text not null default 'queued', attempts integer not null default 0, lease_token uuid, lease_until timestamptz,
  next_attempt_at timestamptz not null default now(), checkpoint jsonb, error_code text,
  pipeline_version text not null default 'dts-v1', created_at timestamptz not null default now(), finished_at timestamptz,
  unique(organization_id,id), unique(organization_id,submission_id,id),
  foreign key(organization_id,submission_id) references app.submissions(organization_id,id)
);
create unique index one_active_job on app.jobs(submission_id) where status in ('queued','running','retry_wait');
create table app.results (
  id uuid primary key, organization_id uuid not null, submission_id uuid not null, job_id uuid unique,
  version integer not null, source text not null check(source in ('ai','import','human_revision','demo')),
  detail_level text not null check(detail_level in ('full','summary_only')), rubric_id text references app.rubrics(id),
  previous_result_id uuid, mcq_score integer not null, mcq_max integer not null,
  frq_score integer not null, frq_max integer not null, feedback text not null default '',
  questions jsonb, provenance jsonb not null default '{}', created_by uuid references app.users(id),
  reason text, created_at timestamptz not null default now(),
  unique(organization_id,id), unique(organization_id,submission_id,id), unique(submission_id,version),
  foreign key(organization_id,submission_id) references app.submissions(organization_id,id),
  foreign key(organization_id,submission_id,job_id) references app.jobs(organization_id,submission_id,id),
  foreign key(organization_id,submission_id,previous_result_id) references app.results(organization_id,submission_id,id),
  check(mcq_score >= 0 and mcq_score <= mcq_max and frq_score >= 0 and frq_score <= frq_max),
  check(mcq_max >= 0 and frq_max >= 0 and mcq_max + frq_max > 0),
  check((source in ('ai','demo') and job_id is not null and rubric_id is not null and questions is not null)
     or (source='import' and job_id is null and detail_level='summary_only')
     or (source='human_revision' and job_id is null and previous_result_id is not null and length(reason)>0))
);
alter table app.submissions add constraint published_result_ownership foreign key(organization_id,id,published_result_id)
  references app.results(organization_id,submission_id,id);
create table app.import_batches (
  id uuid primary key, organization_id uuid not null references app.organizations(id), created_by uuid not null references app.users(id),
  source_hash text not null, rows jsonb not null, status text not null default 'preview' check(status in ('preview','committed')),
  committed_count integer, created_at timestamptz not null default now(), unique(organization_id,source_hash)
);
create table app.audit_events (
  id uuid primary key, organization_id uuid not null references app.organizations(id), actor_id uuid references app.users(id),
  action text not null, entity_id uuid, metadata jsonb not null default '{}', created_at timestamptz not null default now()
);
create table app.request_nonces (site_id text not null, nonce text not null, expires_at timestamptz not null, primary key(site_id,nonce));
create index students_roster on app.students(organization_id,name);
create index submissions_gradebook on app.submissions(organization_id,attempt_at desc,id desc);
create index submissions_student on app.submissions(organization_id,student_id,attempt_at desc);
create index pending_jobs on app.jobs(status,next_attempt_at);
create index audit_org on app.audit_events(organization_id,created_at desc);

-- API roles are created separately. No domain table is exposed through PostgREST.
-- The API role is not the table owner and must not have BYPASSRLS.
create function app.can_access(org uuid) returns boolean language sql stable security definer set search_path=''
as $$ select exists(select 1 from app.memberships m where m.organization_id=org and m.active
  and m.user_id=nullif(current_setting('app.user_id',true),'')::uuid
  and org=nullif(current_setting('app.organization_id',true),'')::uuid) $$;
revoke all on function app.can_access(uuid) from public;
do $$ declare t text; begin
  foreach t in array array['students','submissions','jobs','results','import_batches','audit_events'] loop
    execute format('alter table app.%I enable row level security',t);
    execute format('create policy tenant_access on app.%I using(app.can_access(organization_id)) with check(app.can_access(organization_id))',t);
  end loop;
end $$;
revoke all on schema app from public;
revoke all on all tables in schema app from public;

create function app.keep_result_immutable() returns trigger language plpgsql as $$
begin raise exception 'Completed results are immutable. Create a revision.'; end $$;
create trigger results_immutable before update on app.results for each row execute function app.keep_result_immutable();
