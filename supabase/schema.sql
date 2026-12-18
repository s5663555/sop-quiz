-- 晨禎 SOP 線上測驗：資料表、判分與 RPC
-- 匿名使用者只能透過 SECURITY DEFINER 函式存取；資料表本身開 RLS 且不給匿名政策。

create extension if not exists fuzzystrmatch with schema extensions;

create table if not exists public.work_items (
  name        text primary key,
  sop_version text,
  sort        int not null default 0,
  enabled     boolean not null default true
);

create table if not exists public.questions (
  id          bigserial primary key,
  work_item   text not null references public.work_items(name) on update cascade,
  qno         int  not null,
  must        boolean not null default false,
  importance  text,
  qtype       text not null default '填充',
  stem        text not null,
  answer      text not null,
  options     jsonb not null default '[]'::jsonb,
  feedback    text,
  accepted    text,
  source_tc   text,
  sop_version text,
  sop_clause  text,
  active      boolean not null default true,
  updated_at  timestamptz not null default now(),
  unique (work_item, qno)
);

create table if not exists public.staff (
  id     bigserial primary key,
  name   text not null,
  dept   text not null,
  area   text,            -- 內業／外業
  title  text,
  unique (name, dept)
);

create table if not exists public.hr_events (
  id             bigserial primary key,
  notified_at    timestamptz,
  kind           text not null,   -- 離職通知／留停通知／留停轉離職通知
  effective_date date,
  end_date       date,
  dept           text,
  name           text not null,
  unique (kind, effective_date, name, dept)
);

create table if not exists public.managers (
  email text primary key
);

create table if not exists public.attempts (
  id           uuid primary key default gen_random_uuid(),
  staff_id     bigint references public.staff(id),
  staff_name   text not null,
  unit         text not null,
  work_item    text not null,
  submitted_at timestamptz not null default now(),
  total        int not null,
  correct      int not null,
  pending      int not null,
  score        numeric(5,1) not null
);

create table if not exists public.attempt_answers (
  id           bigserial primary key,
  attempt_id   uuid not null references public.attempts(id) on delete cascade,
  question_id  bigint references public.questions(id),
  qno          int,
  stem         text,
  answer       text,
  given        jsonb,
  result       text not null check (result in ('correct','wrong','pending')),
  auto_result  text not null,
  reviewed_by  text,
  reviewed_at  timestamptz
);
create index if not exists attempt_answers_attempt on public.attempt_answers(attempt_id);
create index if not exists attempt_answers_pending on public.attempt_answers(result) where result = 'pending';

alter table public.work_items      enable row level security;
alter table public.questions       enable row level security;
alter table public.staff           enable row level security;
alter table public.hr_events       enable row level security;
alter table public.managers        enable row level security;
alter table public.attempts        enable row level security;
alter table public.attempt_answers enable row level security;

-- ---------- 人員在職判斷 ----------
-- 部門比對：去掉「麗晨」「機電」與括號註記後，一方包含另一方即視為同一單位。
create or replace function public.dept_key(d text) returns text
language sql immutable as $$
  select regexp_replace(regexp_replace(coalesce(d,''), '[（(][^)）]*[)）]', '', 'g'), '麗晨|機電|\s', '', 'g')
$$;

create or replace function public.dept_match(a text, b text) returns boolean
language sql immutable as $$
  select length(public.dept_key(a)) > 0 and length(public.dept_key(b)) > 0
     and (strpos(public.dept_key(a), public.dept_key(b)) > 0 or strpos(public.dept_key(b), public.dept_key(a)) > 0
          or exists (select 1 from unnest(string_to_array(public.dept_key(a), '、')) x
                     where strpos(public.dept_key(b), x) > 0 or strpos(x, public.dept_key(b)) > 0))
$$;

-- 回傳某人今天是否停用（離職生效後；留停期間）
create or replace function public.staff_inactive(p_name text, p_dept text, p_day date default (now() at time zone 'Asia/Taipei')::date)
returns boolean language sql stable as $$
  select exists (
    select 1 from public.hr_events h
    where h.name = p_name and public.dept_match(h.dept, p_dept)
      and (
        (h.kind like '%離職%' and h.effective_date <= p_day)
        or (h.kind = '留停通知' and h.effective_date <= p_day and (h.end_date is null or p_day <= h.end_date))
      )
  )
$$;

create or replace view public.staff_units with (security_invoker = true) as
  select s.id, s.name, s.area, s.title, trim(u) as unit
  from public.staff s, unnest(string_to_array(s.dept, '、')) u
  where s.dept <> '' and not public.staff_inactive(s.name, s.dept);

-- ---------- 判分 ----------
create or replace function public.norm_ans(s text) returns text
language sql immutable as $$
  select regexp_replace(
           regexp_replace(lower(normalize(coalesce(s,''), NFKC)), '[\s　]', '', 'g'),
         '[～〜－—–]', '~', 'g')
$$;

-- 一格的判分：correct / pending / wrong
create or replace function public.grade_blank(p_given text, p_cands text[], p_after text)
returns text language plpgsql immutable as $$
declare
  g text := public.norm_ans(p_given);
  c text;
  a text := public.norm_ans(p_after);
  k int;
  near boolean := false;
begin
  g := regexp_replace(g, '[。．.，,、;；]+$', '');
  if g = '' then return 'wrong'; end if;
  -- 作答多寫了題目括號後的單位（如 10cm、7天）時去掉
  for k in reverse least(length(a), 6)..1 loop
    if length(g) > k and right(g, k) = left(a, k) then g := left(g, length(g) - k); exit; end if;
  end loop;
  foreach c in array p_cands loop
    c := public.norm_ans(c);
    continue when c = '';
    if g = c then return 'correct'; end if;
    -- 數字題不做模糊判斷
    if c ~ '^[0-9.~/%-]+$' then continue; end if;
    if (length(c) >= 2 and length(g) >= 2 and (strpos(g, c) > 0 or strpos(c, g) > 0))
       or extensions.levenshtein(g, c) <= greatest(1, length(c) / 3) then
      near := true;
    end if;
  end loop;
  return case when near then 'pending' else 'wrong' end;
end $$;

-- 取第 i 格的候選答案（正解＋可接受答案）
create or replace function public.blank_cands(p_answer text, p_accepted text, p_i int, p_n int)
returns text[] language sql immutable as $$
  with parts as (select string_to_array(p_answer, '｜') a, string_to_array(coalesce(p_accepted,''), '｜') acc)
  select array_remove(
           array[ (select a[p_i] from parts) ] ||
           case
             when p_accepted is null or p_accepted = '' then array[]::text[]
             when (select cardinality(acc) from parts) = p_n
               then regexp_split_to_array((select acc[p_i] from parts), '[；;]')
             when p_n = 1 then regexp_split_to_array(p_accepted, '[；;｜]')
             else array[]::text[]
           end, null)
$$;

create or replace function public.blank_count(p_stem text) returns int
language sql immutable as $$
  select count(*)::int from regexp_matches(p_stem, '[（(][\s　]*[)）]', 'g')
$$;

-- 每一格括號後面的文字（用來去掉作答多寫的單位）
create or replace function public.blank_after(p_stem text) returns text[]
language sql immutable as $$
  select coalesce(array_agg(left(p, 6) order by n), array[]::text[])
  from (select p, n from unnest((regexp_split_to_array(p_stem, '[（(][\s　]*[)）]'))[2:]) with ordinality t(p, n)) x
$$;

-- ---------- 同仁端 RPC（免登入） ----------
create or replace function public.quiz_units()
returns table(area text, unit text, people int)
language sql stable security definer set search_path = public as $$
  select coalesce(area,'') , unit, count(*)::int from public.staff_units
  group by 1, 2 order by 1 desc, 2
$$;

create or replace function public.quiz_people(p_unit text)
returns table(id bigint, name text)
language sql stable security definer set search_path = public as $$
  select id, name from public.staff_units where unit = p_unit order by name
$$;

create or replace function public.quiz_work_items()
returns table(name text, sop_version text, questions int)
language sql stable security definer set search_path = public as $$
  select w.name, w.sop_version, count(q.id)::int
  from public.work_items w join public.questions q on q.work_item = w.name and q.active
  where w.enabled group by w.name, w.sop_version, w.sort order by w.sort, w.name
$$;

create or replace function public.quiz_questions(p_work_item text)
returns table(id bigint, qno int, qtype text, stem text, options jsonb, blanks int)
language sql stable security definer set search_path = public as $$
  select q.id, q.qno, q.qtype, q.stem,
         case when q.qtype = '填充' then '[]'::jsonb else q.options end,
         case when q.qtype = '填充' then greatest(public.blank_count(q.stem), 1) else 1 end
  from public.questions q join public.work_items w on w.name = q.work_item and w.enabled
  where q.work_item = p_work_item and q.active order by q.qno
$$;

-- p_answers: {"<question id>": ["第1格", "第2格"]}
create or replace function public.quiz_submit(p_staff_id bigint, p_unit text, p_work_item text, p_answers jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_name text; v_attempt uuid; q record; n int; i int; res text; br text;
  given jsonb; afters text[]; v_total int := 0; v_ok int := 0; v_pend int := 0; out jsonb := '[]'::jsonb;
begin
  select s.name into v_name from public.staff_units s where s.id = p_staff_id and s.unit = p_unit;
  if v_name is null then raise exception '找不到這位同仁，請重新選擇工地與姓名'; end if;
  if not exists (select 1 from public.work_items where name = p_work_item and enabled) then
    raise exception '找不到這個工項';
  end if;

  insert into public.attempts(staff_id, staff_name, unit, work_item, total, correct, pending, score)
  values (p_staff_id, v_name, p_unit, p_work_item, 0, 0, 0, 0) returning id into v_attempt;

  for q in select * from public.questions where work_item = p_work_item and active order by qno loop
    given := coalesce(p_answers -> q.id::text, '[]'::jsonb);
    if jsonb_typeof(given) <> 'array' then given := jsonb_build_array(given); end if;
    if q.qtype = '填充' then
      n := greatest(public.blank_count(q.stem), 1);
      afters := public.blank_after(q.stem);
      res := 'correct';
      for i in 1..n loop
        br := public.grade_blank(given ->> (i-1), public.blank_cands(q.answer, q.accepted, i, n), coalesce(afters[i], ''));
        if br = 'wrong' then res := 'wrong';
        elsif br = 'pending' and res = 'correct' then res := 'pending'; end if;
      end loop;
    else
      res := case when trim(coalesce(given ->> 0, '')) = trim(q.answer) then 'correct' else 'wrong' end;
    end if;

    v_total := v_total + 1;
    if res = 'correct' then v_ok := v_ok + 1; elsif res = 'pending' then v_pend := v_pend + 1; end if;

    insert into public.attempt_answers(attempt_id, question_id, qno, stem, answer, given, result, auto_result)
    values (v_attempt, q.id, q.qno, q.stem, q.answer, given, res, res);

    out := out || jsonb_build_object('id', q.id, 'qno', q.qno, 'result', res, 'answer', q.answer,
                                     'accepted', q.accepted, 'feedback', q.feedback, 'options', q.options, 'qtype', q.qtype);
  end loop;

  if v_total = 0 then raise exception '這個工項目前沒有題目'; end if;
  update public.attempts set total = v_total, correct = v_ok, pending = v_pend,
         score = round(v_ok * 100.0 / v_total, 1) where id = v_attempt;

  return jsonb_build_object('attempt_id', v_attempt, 'name', v_name, 'total', v_total, 'correct', v_ok,
                            'pending', v_pend, 'score', round(v_ok * 100.0 / v_total, 1), 'items', out);
end $$;

-- ---------- 主管端 RPC（需登入且 email 在 managers） ----------
create or replace function public.is_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.managers m where lower(m.email) = lower(auth.jwt() ->> 'email'))
$$;

create or replace function public.require_manager() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_manager() then raise exception '沒有主管權限'; end if;
end $$;

create or replace function public.admin_attempts(p_from date default null, p_to date default null)
returns table(id uuid, submitted_at timestamptz, staff_name text, unit text, work_item text,
              total int, correct int, pending int, score numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_manager();
  return query select a.id, a.submitted_at, a.staff_name, a.unit, a.work_item, a.total, a.correct, a.pending, a.score
  from public.attempts a
  where (p_from is null or (a.submitted_at at time zone 'Asia/Taipei')::date >= p_from)
    and (p_to   is null or (a.submitted_at at time zone 'Asia/Taipei')::date <= p_to)
  order by a.submitted_at desc;
end $$;

create or replace function public.admin_attempt_detail(p_attempt uuid)
returns table(answer_id bigint, qno int, stem text, answer text, given jsonb, result text, auto_result text, reviewed_by text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_manager();
  return query select x.id, x.qno, x.stem, x.answer, x.given, x.result, x.auto_result, x.reviewed_by
  from public.attempt_answers x where x.attempt_id = p_attempt order by x.qno;
end $$;

create or replace function public.admin_question_stats(p_work_item text)
returns table(qno int, stem text, answer text, attempts int, correct int, wrong int, pending int, rate numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_manager();
  return query select x.qno, max(x.stem), max(x.answer), count(*)::int,
    count(*) filter (where x.result = 'correct')::int,
    count(*) filter (where x.result = 'wrong')::int,
    count(*) filter (where x.result = 'pending')::int,
    round(count(*) filter (where x.result = 'correct') * 100.0 / count(*), 1)
  from public.attempt_answers x join public.attempts a on a.id = x.attempt_id
  where a.work_item = p_work_item group by x.qno order by 8 asc, 1;
end $$;

create or replace function public.admin_pending()
returns table(answer_id bigint, submitted_at timestamptz, staff_name text, unit text, work_item text,
              qno int, stem text, answer text, given jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_manager();
  return query select x.id, a.submitted_at, a.staff_name, a.unit, a.work_item, x.qno, x.stem, x.answer, x.given
  from public.attempt_answers x join public.attempts a on a.id = x.attempt_id
  where x.result = 'pending' order by a.submitted_at;
end $$;

create or replace function public.admin_review(p_answer_id bigint, p_correct boolean)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_attempt uuid;
begin
  perform public.require_manager();
  update public.attempt_answers
     set result = case when p_correct then 'correct' else 'wrong' end,
         reviewed_by = auth.jwt() ->> 'email', reviewed_at = now()
   where id = p_answer_id returning attempt_id into v_attempt;
  update public.attempts a set
    correct = s.ok, pending = s.pend, score = round(s.ok * 100.0 / a.total, 1)
  from (select count(*) filter (where result = 'correct')::int ok,
               count(*) filter (where result = 'pending')::int pend
        from public.attempt_answers where attempt_id = v_attempt) s
  where a.id = v_attempt;
end $$;

-- 同名但部門對不上的異動，交主管確認
create or replace function public.admin_hr_unmatched()
returns table(kind text, effective_date date, end_date date, hr_dept text, name text, roster_dept text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_manager();
  return query select h.kind, h.effective_date, h.end_date, h.dept, h.name, s.dept
  from public.hr_events h join public.staff s on s.name = h.name
  where not public.dept_match(h.dept, s.dept)
    and not exists (select 1 from public.staff s2 where s2.name = h.name and public.dept_match(h.dept, s2.dept))
  order by h.effective_date desc;
end $$;

-- 主管帳號：註冊時若 email 在 managers 名單內，直接視為已驗證
create or replace function public.auto_confirm_manager() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.managers m where lower(m.email) = lower(new.email)) then
    new.email_confirmed_at := coalesce(new.email_confirmed_at, now());
  end if;
  return new;
end $$;
drop trigger if exists auto_confirm_manager on auth.users;
create trigger auto_confirm_manager before insert on auth.users
  for each row execute function public.auto_confirm_manager();

-- 權限：匿名只能呼叫 quiz_*；登入者可呼叫 admin_*（函式內再檢查 managers）
revoke all on all functions in schema public from public, anon, authenticated;
grant execute on function public.quiz_units(), public.quiz_people(text), public.quiz_work_items(),
  public.quiz_questions(text), public.quiz_submit(bigint, text, text, jsonb) to anon, authenticated;
grant execute on function public.is_manager(), public.admin_attempts(date, date), public.admin_attempt_detail(uuid),
  public.admin_question_stats(text), public.admin_pending(), public.admin_review(bigint, boolean),
  public.admin_hr_unmatched() to authenticated;

-- ---------- 主管端匯入（由管理頁上傳試算表 xlsx，瀏覽器解析後呼叫） ----------
-- p_sheets: [{"name":"金屬門工程","rows":[[編號,必考,重要度,題型,選項打亂,題目,答案,選項1..5,答錯意見回饋,可接受答案,來源TC編號,SOP版號,SOP項次,原題編號], ...]}, ...]
create or replace function public.admin_import_questions(p_sheets jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  sh jsonb; r jsonb; v_name text; v_sort int := 0; v_qnos int[]; v_n int; v_total int := 0; v_items int := 0;
  v_opts jsonb; k int; v_vers text;
begin
  perform public.require_manager();
  for sh in select * from jsonb_array_elements(p_sheets) loop
    v_name := trim(sh ->> 'name');
    v_sort := v_sort + 1;
    v_qnos := array[]::int[]; v_n := 0;
    select string_agg(distinct nullif(trim(x ->> 15), ''), '、') into v_vers
      from jsonb_array_elements(sh -> 'rows') x
     where nullif(trim(x ->> 0), '') is not null and nullif(trim(x ->> 5), '') is not null;
    if v_vers is null and not exists (select 1 from jsonb_array_elements(sh -> 'rows') x
                                      where nullif(trim(x ->> 5), '') is not null) then
      update public.work_items set enabled = false where name = v_name;
      continue;
    end if;
    insert into public.work_items(name, sop_version, sort, enabled) values (v_name, v_vers, v_sort, true)
      on conflict (name) do update set sop_version = excluded.sop_version, sort = excluded.sort, enabled = true;
    for r in select * from jsonb_array_elements(sh -> 'rows') loop
      continue when nullif(trim(r ->> 0), '') is null or nullif(trim(r ->> 5), '') is null;
      v_opts := '[]'::jsonb;
      for k in 7..11 loop
        if nullif(trim(r ->> k), '') is not null then v_opts := v_opts || to_jsonb(trim(r ->> k)); end if;
      end loop;
      insert into public.questions(work_item, qno, must, importance, qtype, stem, answer, options, feedback, accepted,
                                   source_tc, sop_version, sop_clause, active, updated_at)
      values (v_name, (trim(r ->> 0))::numeric::int, upper(trim(coalesce(r ->> 1, ''))) = 'TRUE',
              nullif(trim(r ->> 2), ''), coalesce(nullif(trim(r ->> 3), ''), '填充'), trim(r ->> 5),
              regexp_replace(trim(coalesce(r ->> 6, '')), '\.0$', ''), v_opts,
              nullif(trim(r ->> 12), ''), nullif(trim(r ->> 13), ''), nullif(trim(r ->> 14), ''),
              nullif(trim(r ->> 15), ''), nullif(trim(r ->> 16), ''), true, now())
      on conflict (work_item, qno) do update set must = excluded.must, importance = excluded.importance,
        qtype = excluded.qtype, stem = excluded.stem, answer = excluded.answer, options = excluded.options,
        feedback = excluded.feedback, accepted = excluded.accepted, source_tc = excluded.source_tc,
        sop_version = excluded.sop_version, sop_clause = excluded.sop_clause, active = true, updated_at = now();
      v_qnos := v_qnos || (trim(r ->> 0))::numeric::int;
      v_n := v_n + 1;
    end loop;
    update public.questions set active = false where work_item = v_name and not (qno = any(v_qnos));
    v_total := v_total + v_n; v_items := v_items + 1;
  end loop;
  return jsonb_build_object('work_items', v_items, 'questions', v_total);
end $$;

-- 日期字串（2026/1/29、2026-01-29、2026/01/16 9:42:00）轉 date
create or replace function public.parse_tw_date(s text) returns date
language sql immutable as $$
  select case when s ~ '^\s*\d{4}[/-]\d{1,2}[/-]\d{1,2}'
    then to_date(substring(s from '\d{4}[/-]\d{1,2}[/-]\d{1,2}'), case when s like '%/%' then 'YYYY/MM/DD' else 'YYYY-MM-DD' end)
  end
$$;

-- p_staff: [[姓名, 部門, 區別, 來源檔案, 職稱], ...]（通訊錄快取）
-- p_hr:    [[通知接收時間, 通知類別, 子類型, 生效日期, 結束日期, 部門, 姓名, ...], ...]（HR異動記錄）
create or replace function public.admin_import_roster(p_staff jsonb, p_hr jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_staff int; v_hr int;
begin
  perform public.require_manager();
  create temp table _s on commit drop as
    select distinct on (trim(x ->> 0), trim(x ->> 1)) trim(x ->> 0) as name, trim(x ->> 1) as dept,
           nullif(trim(x ->> 2), '') as area, nullif(trim(x ->> 4), '') as title
    from jsonb_array_elements(p_staff) x
    where nullif(trim(x ->> 0), '') is not null and nullif(trim(x ->> 1), '') is not null;
  insert into public.staff(name, dept, area, title) select name, dept, area, title from _s
    on conflict (name, dept) do update set area = excluded.area, title = excluded.title;
  delete from public.staff s where not exists (select 1 from _s where _s.name = s.name and _s.dept = s.dept)
    and not exists (select 1 from public.attempts a where a.staff_id = s.id);
  select count(*) into v_staff from _s;

  delete from public.hr_events where true;  -- Supabase API 角色不允許無 WHERE 的 DELETE
  insert into public.hr_events(notified_at, kind, effective_date, end_date, dept, name)
    select (public.parse_tw_date(x ->> 0))::timestamptz, trim(x ->> 1), public.parse_tw_date(x ->> 3),
           public.parse_tw_date(x ->> 4), nullif(trim(x ->> 5), ''), trim(x ->> 6)
    from jsonb_array_elements(p_hr) x
    where nullif(trim(x ->> 1), '') is not null and nullif(trim(x ->> 6), '') is not null
    on conflict do nothing;
  select count(*) into v_hr from public.hr_events;
  return jsonb_build_object('staff', v_staff, 'hr_events', v_hr,
    'active_people', (select count(distinct id) from public.staff_units));
end $$;

grant execute on function public.admin_import_questions(jsonb), public.admin_import_roster(jsonb, jsonb) to authenticated;

-- ---------- 試算表自動同步（Apps Script 呼叫，以同步金鑰驗證） ----------
-- 金鑰的 SHA-256 存在 sync_config（不放 repo）：insert into sync_config values (1, '<sha256 hex>');
create extension if not exists pgcrypto with schema extensions;
create table if not exists public.sync_config (id int primary key default 1 check (id = 1), secret_sha256 text not null);
create table if not exists public.sync_log (id bigserial primary key, at timestamptz not null default now(), kind text not null, result jsonb, error text);
alter table public.sync_config enable row level security;
alter table public.sync_log enable row level security;

create or replace function public.require_manager() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if current_setting('app.sync_ok', true) = '1' then return; end if;
  if not public.is_manager() then raise exception '沒有主管權限'; end if;
end $$;

create or replace function public.sync_check(p_secret text) returns void
language plpgsql volatile security definer set search_path = public, extensions as $$
begin
  if p_secret is null or encode(extensions.digest(p_secret, 'sha256'), 'hex')
     is distinct from (select secret_sha256 from public.sync_config where id = 1) then
    raise exception '同步金鑰錯誤';
  end if;
  perform set_config('app.sync_ok', '1', true);
end $$;

create or replace function public.sync_questions(p_secret text, p_sheets jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare r jsonb;
begin
  perform public.sync_check(p_secret);
  r := public.admin_import_questions(p_sheets);
  insert into public.sync_log(kind, result) values ('題庫', r);
  delete from public.sync_log where at < now() - interval '60 days';
  return r;
end $$;

create or replace function public.sync_roster(p_secret text, p_staff jsonb, p_hr jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare r jsonb;
begin
  perform public.sync_check(p_secret);
  r := public.admin_import_roster(p_staff, p_hr);
  insert into public.sync_log(kind, result) values ('名單', r);
  return r;
end $$;

create or replace function public.admin_sync_status()
returns table(kind text, at timestamptz, result jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_manager();
  return query select distinct on (l.kind) l.kind, l.at, l.result from public.sync_log l order by l.kind, l.at desc;
end $$;

revoke all on function public.sync_check(text), public.sync_questions(text, jsonb), public.sync_roster(text, jsonb, jsonb),
  public.admin_sync_status() from public, anon, authenticated;
grant execute on function public.sync_questions(text, jsonb), public.sync_roster(text, jsonb, jsonb) to anon, authenticated;
grant execute on function public.admin_sync_status() to authenticated;

-- ---------- 名單人工確認（HR 部門與通訊錄不同但為同一人） ----------
-- 見 migration hr_overrides：hr_overrides 表、staff_inactive 與 admin_hr_unmatched 納入確認、admin_hr_confirm RPC。

-- ---------- 主管帳號限制與題庫檢視（migration lock_signup_and_question_view） ----------
-- 移除 auto_confirm_manager；新增 only_manager_signup 觸發器：auth.users 新增時 Email 不在 managers 即拒絕。
-- admin_questions(p_work_item)：主管檢視該工項全部題目、答案、可接受答案、回饋（含停用題）。

-- ---------- 主管邀請（migration manager_invites） ----------
-- managers 加 invite_until／added_by／added_at；only_manager_signup 只允許邀請期限內的 Email 註冊，註冊後關閉邀請。
-- admin_managers()、admin_manager_invite(email)（3 天期限）、admin_manager_remove(email)（不能移除自己）。

-- ---------- 權限分級（migrations manager_roles、admin_upload_wrappers） ----------
-- managers.role：admin（管理員）／manager（主管）。require_admin()、is_admin()、my_role()。
-- 限管理員：admin_managers、admin_manager_invite、admin_manager_remove（不能移除管理員）、admin_hr_confirm、
--           admin_upload_questions／admin_upload_roster（手動匯入；admin_import_* 不再直接開放給登入者）。
-- admin_hr_unmatched 排除已結束的留停（migration hr_unmatched_only_relevant）。
-- quiz_search_people(p_q)：依姓名關鍵字搜尋（含所屬工地，最多 20 筆），匿名可用（migration quiz_search_people）。
-- admin_manager_reset(email)：管理員重設一般主管（刪除 auth 帳號、重開 3 天邀請）（migration manager_reset）。

-- ---------- 防止重複交卷、工項別名（migration submit_once_and_item_aliases） ----------
-- attempts.submit_id uuid（唯一）：網頁為每份卷產生一組編號。quiz_submit 多一個選填參數 p_submit_id，
--   同一編號再次送出時回傳第一次的結果（repeat = true，items 附 given），不新增紀錄。編號與同仁或工項不符則拒絕。
-- work_items.aliases text[]：quiz_work_items() 一併回傳，供作答頁搜尋。
-- sync_aliases(p_secret, p_rows)：以同步金鑰驗證，p_rows = [[工項, 別名（頓號分隔）], ...]；
--   整批取代別名，找不到的工項名稱記在 sync_log（kind「工項別名」）的 unknown，後台「資料同步」會顯示。
