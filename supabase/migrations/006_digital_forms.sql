create table app.form_versions (
 id uuid primary key, organization_id uuid not null references app.organizations(id),
 title text not null, questions jsonb not null, created_by uuid not null references app.users(id),
 rubric_id text not null references app.rubrics(id), created_at timestamptz not null default now(), unique(organization_id,id)
);
create table app.form_recipients (
 id uuid primary key,organization_id uuid not null,form_id uuid not null,class_id uuid not null,student_id uuid not null,
 created_by uuid not null references app.users(id), token_hash text not null unique,
 expires_at timestamptz not null,revoked boolean not null default false,submission_id uuid,
 unique(organization_id,id),unique(organization_id,form_id,class_id,student_id),
 foreign key(organization_id,form_id) references app.form_versions(organization_id,id),
 foreign key(organization_id,class_id,student_id) references app.class_enrollments(organization_id,class_id,student_id),
 foreign key(organization_id,submission_id) references app.submissions(organization_id,id)
);
alter table app.submissions drop constraint submissions_source_check;
alter table app.submissions add constraint submissions_source_check check(source in ('upload','import','demo','digital'));
alter table app.submissions add column digital_response jsonb;
create trigger form_versions_immutable before update or delete on app.form_versions for each row execute function app.keep_result_immutable();
alter table app.form_versions enable row level security;
alter table app.form_recipients enable row level security;
create policy tenant_access on app.form_versions using(app.can_access(organization_id)) with check(app.can_access(organization_id));
create policy tenant_access on app.form_recipients using(app.can_access(organization_id)) with check(app.can_access(organization_id));
create function app.form_link(token text) returns setof app.form_recipients language sql stable security definer set search_path='' as $$
 select * from app.form_recipients where token_hash=token and not revoked and expires_at>now()
$$;
revoke all on function app.form_link(text) from public;
revoke all on app.form_versions,app.form_recipients from public;
do $$ begin
 if exists(select 1 from pg_roles where rolname='dts_api') then
 grant select,insert on app.form_versions,app.form_recipients to dts_api;
 grant update(token_hash,expires_at,revoked,submission_id) on app.form_recipients to dts_api;
 grant insert on app.rubrics to dts_api;
 grant execute on function app.form_link(text) to dts_api;
 end if;
end $$;
