create table app.classes (
  id uuid primary key, organization_id uuid not null references app.organizations(id),
  name text not null check(length(name) between 1 and 120), term text not null default '',
  archived boolean not null default false, revision integer not null default 0,
  created_by uuid not null references app.users(id), created_at timestamptz not null default now(),
  unique(organization_id,id)
);
create table app.class_enrollments (
  organization_id uuid not null, class_id uuid not null, student_id uuid not null,
  active boolean not null default true, enrolled_at timestamptz not null default now(),
  primary key(organization_id,class_id,student_id),
  foreign key(organization_id,class_id) references app.classes(organization_id,id),
  foreign key(organization_id,student_id) references app.students(organization_id,id)
);
alter table app.scan_batches add column class_id uuid;
alter table app.scan_batches add foreign key(organization_id,class_id) references app.classes(organization_id,id);
alter table app.submissions add column class_id uuid;
alter table app.submissions add foreign key(organization_id,class_id,student_id) references app.class_enrollments(organization_id,class_id,student_id);
create index class_submissions on app.submissions(organization_id,class_id,attempt_at desc);
create index class_enrolled_students on app.class_enrollments(organization_id,class_id,active);
alter table app.classes enable row level security;
alter table app.class_enrollments enable row level security;
create policy tenant_access on app.classes using(app.can_access(organization_id)) with check(app.can_access(organization_id));
create policy tenant_access on app.class_enrollments using(app.can_access(organization_id)) with check(app.can_access(organization_id));
revoke all on app.classes,app.class_enrollments from public;
do $$ begin
  if exists(select 1 from pg_roles where rolname='dts_api') then
    grant select,insert on app.classes,app.class_enrollments to dts_api;
    grant update(name,term,archived,revision) on app.classes to dts_api;
    grant update(active) on app.class_enrollments to dts_api;
  end if;
  if exists(select 1 from pg_roles where rolname='dts_worker') then
    grant select on app.class_enrollments to dts_worker;
    create policy worker_roster_read on app.class_enrollments for select to dts_worker using(true);
  end if;
end $$;
