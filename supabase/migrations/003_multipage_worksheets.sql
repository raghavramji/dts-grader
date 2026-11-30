-- A submission retains its first-page anchor; every included page now links to it.
alter table app.submissions add constraint scan_submission_ownership unique(organization_id,scan_batch_id,id);
alter table app.scan_pages add column submission_id uuid;
alter table app.scan_pages add constraint scan_page_submission foreign key(organization_id,batch_id,submission_id)
  references app.submissions(organization_id,scan_batch_id,id);
update app.scan_pages p set submission_id=s.id from app.submissions s
  where s.organization_id=p.organization_id and s.scan_batch_id=p.batch_id and s.scan_page_id=p.id;
alter table app.scan_pages add constraint scan_submitted_link check((status='submitted')=(submission_id is not null));
create index scan_page_submission_index on app.scan_pages(organization_id,submission_id,page_number);
create unique index scan_one_worksheet_per_student on app.submissions(organization_id,scan_batch_id,student_id) where scan_batch_id is not null;
do $$ begin
  if exists(select 1 from pg_roles where rolname='dts_api') then
    grant update(submission_id) on app.scan_pages to dts_api;
  end if;
end $$;
