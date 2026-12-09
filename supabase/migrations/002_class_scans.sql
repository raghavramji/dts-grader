create table app.scan_batches (
  id uuid primary key, organization_id uuid not null references app.organizations(id), created_by uuid not null references app.users(id),
  module_code text not null, original_name text not null, object_key text not null, sha256 text not null,
  page_count integer not null check(page_count between 1 and 100), simulated boolean not null,
  status text not null default 'queued' check(status in ('queued','analyzing','review','committed','failed')),
  attempts integer not null default 0, lease_token uuid, lease_until timestamptz, next_attempt_at timestamptz not null default now(),
  error_code text, revision integer not null default 0, request_key text not null, request_hash text not null,
  created_at timestamptz not null default now(), committed_at timestamptz,
  unique(organization_id,id), unique(organization_id,created_by,request_key)
);
create table app.scan_pages (
  id uuid primary key, organization_id uuid not null, batch_id uuid not null, page_number integer not null check(page_number>0),
  object_key text not null, sha256 text not null, extracted_name text, extracted_code text,
  legibility text not null default 'missing' check(legibility in ('clear','uncertain','missing')),
  match_kind text not null default 'unmatched' check(match_kind in ('code','exact','possible','ambiguous','unmatched','simulated')),
  suggested_student_id uuid, candidates jsonb not null default '[]', recognition jsonb,
  status text not null default 'pending' check(status in ('pending','ready','submitted','skipped')),
  skip_reason text, unique(organization_id,id), unique(batch_id,page_number), unique(organization_id,batch_id,id),
  foreign key(organization_id,batch_id) references app.scan_batches(organization_id,id),
  foreign key(organization_id,suggested_student_id) references app.students(organization_id,id)
);
alter table app.submissions add column scan_batch_id uuid;
alter table app.submissions add column scan_page_id uuid unique;
alter table app.submissions add constraint scan_page_ownership foreign key(organization_id,scan_batch_id,scan_page_id)
  references app.scan_pages(organization_id,batch_id,id);
alter table app.submissions add constraint scan_source_pair check((scan_batch_id is null)=(scan_page_id is null));
alter table app.jobs add column simulated boolean;
create index scan_batch_pending on app.scan_batches(status,next_attempt_at);
create index scan_batch_org on app.scan_batches(organization_id,created_at desc);
alter table app.scan_batches enable row level security;
alter table app.scan_pages enable row level security;
create policy tenant_access on app.scan_batches using(app.can_access(organization_id)) with check(app.can_access(organization_id));
create policy tenant_access on app.scan_pages using(app.can_access(organization_id)) with check(app.can_access(organization_id));
revoke all on app.scan_batches,app.scan_pages from public;

-- Existing installations already have runtime roles. Fresh installations get grants from runtime-roles.sql.
do $$ begin
  if exists(select 1 from pg_roles where rolname='dts_api') then
    grant select,insert on app.scan_batches,app.scan_pages to dts_api;
    grant update(status,revision,committed_at) on app.scan_batches to dts_api;
    grant update(status,skip_reason) on app.scan_pages to dts_api;
  end if;
  if exists(select 1 from pg_roles where rolname='dts_worker') then
    grant select on app.students to dts_worker;
    grant select,update on app.scan_batches to dts_worker;
    grant select,insert,update on app.scan_pages to dts_worker;
    create policy worker_roster_read on app.students for select to dts_worker using(true);
  end if;
end $$;
-- Policies are role-targeted where roles exist; fresh installs add them in runtime-roles.sql.
do $$ declare t text; begin
  if exists(select 1 from pg_roles where rolname='dts_worker') then
    foreach t in array array['scan_batches','scan_pages'] loop
      execute format('create policy worker_access on app.%I to dts_worker using(true) with check(true)',t);
    end loop;
  end if;
end $$;
