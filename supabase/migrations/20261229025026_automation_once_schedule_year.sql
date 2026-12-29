-- Only per-run explicit calendar year is new. Existing tasks without onceYear
-- keep their armed-year interpretation. CREATE OR REPLACE preserves existing
-- function owners/grants and does not activate scheduling or rewrite records.

create or replace function bluecloud_scheduler.slot(p jsonb, armed timestamptz, slot_at timestamptz)
returns text language plpgsql stable security invoker set search_path='' as $$
declare
 s jsonb:=p->'schedule'; e jsonb:=p->'endConfig'; z text:=bluecloud_scheduler.zone(p);
 t timestamp; a timestamp; c text:=s->>'cycle'; u text:=s->>'customUnit'; n integer;
 weekday text; dayname text; gap integer; months integer; weeks integer;
 local_end timestamp; executed integer;
begin
 if armed is null or z is null or p->>'status'<>'已启用' or slot_at<=armed then return null; end if;
 t:=slot_at at time zone z; a:=armed at time zone z;
 if e->>'mode'='指定时间' then
   local_end:=make_date((e#>>'{date,year}')::integer,(e#>>'{date,month}')::integer,(e#>>'{date,day}')::integer)+(e->>'time')::time;
   if t>=local_end then return null; end if;
 elsif e->>'mode'='重复' then
   select count(*) into executed from jsonb_array_elements(coalesce(p->'records','[]'::jsonb)) x where x->>'status' in ('成功','失败');
   if greatest(0,executed-coalesce((p->>'repeatRunBase')::integer,0))>= (e->>'repeatTimes')::integer then return null; end if;
 end if;
 if c='自定义' then
   n:=(s->>'customInterval')::integer;
   if n<1 or n>10000 then return null; end if;
   if u in ('分','小时') then
     gap:=floor(extract(epoch from slot_at-date_trunc('minute',armed))/60)::integer;
     if gap >= n*(case when u='小时' then 60 else 1 end) and gap % (n*(case when u='小时' then 60 else 1 end))=0
       then return 'elapsed:'||extract(epoch from slot_at)::bigint::text; end if;
     return null;
   end if;
 end if;
 if (s->>'time') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or to_char(t,'HH24:MI')<>s->>'time' then return null; end if;
 weekday:=(array['周一','周二','周三','周四','周五','周六','周日'])[extract(isodow from t)::integer];
 dayname:=extract(day from t)::integer::text||'号';
 case c
 when '每天' then null;
 when '每周' then if not coalesce((s->'weekdays') ? weekday,false) then return null; end if;
 when '每月' then if not coalesce((s->'monthDays') ? dayname,false) then return null; end if;
 when '每年' then if extract(month from t)::integer<>(s->>'yearMonth')::integer or dayname<>s->>'yearDay' then return null; end if;
 when '仅一次' then
   if extract(year from t)::integer<>coalesce((s->>'onceYear')::integer,extract(year from a)::integer) or extract(month from t)::integer<>(s->>'yearMonth')::integer or dayname<>s->>'yearDay' then return null; end if;
 when '自定义' then
   if u='天' then gap:=t::date-a::date;
   elsif u='周' then gap:=(date_trunc('week',t)::date-date_trunc('week',a)::date)/7; if not coalesce((s->'weekdays') ? weekday,false) then return null; end if;
   elsif u='月' then gap:=(extract(year from t)-extract(year from a))*12+extract(month from t)-extract(month from a); if not coalesce((s->'customMonthDays') ? dayname,false) then return null; end if;
   else return null; end if;
   if gap<0 or gap % n<>0 then return null; end if;
 else return null;
 end case;
 return 'wall:'||to_char(t,'YYYY-MM-DD"T"HH24:MI');
exception when data_exception then return null;
end;
$$;

create or replace function bluecloud_scheduler.once_slot(p jsonb,armed timestamptz)
returns timestamptz language plpgsql stable security invoker set search_path='' as $$
declare s jsonb:=p->'schedule'; z text:=bluecloud_scheduler.zone(p);
begin
 if armed is null or z is null or s->>'cycle'<>'仅一次' then return null; end if;
 return (make_date(coalesce((s->>'onceYear')::integer,extract(year from armed at time zone z)::integer),(s->>'yearMonth')::integer,regexp_replace(s->>'yearDay','号$','')::integer)+(s->>'time')::time) at time zone z;
exception when data_exception then return null;
end;
$$;

create or replace function bluecloud_scheduler.expired(p jsonb,armed timestamptz,p_now timestamptz)
returns boolean language plpgsql stable security invoker set search_path='' as $$
declare e jsonb:=p->'endConfig'; s jsonb:=p->'schedule'; z text:=bluecloud_scheduler.zone(p); t timestamp; n integer;
begin
 if z is null or armed is null then return false; end if;
 t:=p_now at time zone z;
 if e->>'mode'='指定时间' and t>=make_date((e#>>'{date,year}')::integer,(e#>>'{date,month}')::integer,(e#>>'{date,day}')::integer)+(e->>'time')::time then return true; end if;
 if e->>'mode'='重复' then
   select count(*) into n from jsonb_array_elements(coalesce(p->'records','[]'::jsonb)) x where x->>'status' in ('成功','失败');
   if greatest(0,n-coalesce((p->>'repeatRunBase')::integer,0))>=(e->>'repeatTimes')::integer then return true; end if;
 end if;
 -- One-time tasks with a missed window cannot run indefinitely as an enabled task.
 if s->>'cycle'='仅一次' then
   if t>=make_date(coalesce((s->>'onceYear')::integer,extract(year from armed at time zone z)::integer),(s->>'yearMonth')::integer,regexp_replace(s->>'yearDay','号$','')::integer)+(s->>'time')::time+interval '5 minutes' then return true; end if;
 end if;
 return false;
exception when data_exception then return false;
end;
$$;
