-- Existing installations need the same row-lock permission as fresh installs.
-- No grading code changes submission IDs; result creation locks the parent row.
do $$ begin
  if exists(select 1 from pg_roles where rolname='dts_worker') then
    grant update(id) on app.submissions to dts_worker;
  end if;
end $$;
