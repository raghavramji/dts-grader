create table app.request_limits (
 rate_key text not null, window_start timestamptz not null, requests integer not null,
 primary key(rate_key,window_start)
);
revoke all on app.request_limits from public;
create function app.consume_request(p_rate_key text, p_maximum integer) returns boolean
language plpgsql security definer set search_path='' as $$
declare n integer;
begin
 if length(p_rate_key)<>64 or p_maximum<1 or p_maximum>10000 then return false; end if;
 insert into app.request_limits values(p_rate_key,date_trunc('minute',now()),1)
 on conflict(rate_key,window_start) do update set requests=least(app.request_limits.requests+1,10001)
 returning requests into n;
 return n<=p_maximum;
end $$;
revoke all on function app.consume_request(text,integer) from public;
do $$ begin
 if exists(select 1 from pg_roles where rolname='dts_api') then
 grant execute on function app.consume_request(text,integer) to dts_api;
 end if;
end $$;
