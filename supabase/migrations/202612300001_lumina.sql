-- Lumina documents retain the existing collection paths and IDs.
create table if not exists public.lumina_documents (
  collection_path text not null,
  document_id text not null,
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (collection_path, document_id)
);
create index if not exists lumina_documents_data_idx on public.lumina_documents using gin (data);
alter table public.lumina_documents enable row level security;
revoke all on public.lumina_documents from anon;
grant select, insert, update, delete on public.lumina_documents to authenticated, service_role;

create or replace function public.lumina_actor() returns jsonb
language sql stable security definer set search_path = pg_catalog, public, auth as $$
  select data from public.lumina_documents
  where document_id = auth.uid()::text
    and collection_path in ('faculty', 'students')
    and data->>'status' = 'approved' and data->>'isApproved' = 'true'
  order by case when collection_path = 'students' then 1 else 0 end limit 1
$$;
create or replace function public.lumina_student(id text) returns jsonb
language sql stable security definer set search_path = pg_catalog, public as $$
  select data from public.lumina_documents
  where collection_path = 'students' and document_id = id
$$;
revoke all on function public.lumina_student(text) from public, anon, authenticated;
create or replace function public.lumina_assigned(id text) returns boolean
language sql stable security definer set search_path = pg_catalog, public, auth as $$
  select coalesce(
    public.lumina_student(id)->>'mentorId' = auth.uid()::text
    or public.lumina_student(id)->>'secondaryMentorId' = auth.uid()::text
    or (public.lumina_student(id)->'mentorIds') ? auth.uid()::text, false)
$$;
create or replace function public.lumina_same_department(d jsonb) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce(case when d->>'departmentId' is not null
    then d->>'departmentId' = public.lumina_actor()->>'departmentId'
    else d->>'department' = public.lumina_actor()->>'department'
      and (d->>'schoolId') is not distinct from (public.lumina_actor()->>'schoolId')
    end, false)
$$;
create or replace function public.lumina_participant(d jsonb) returns boolean
language sql stable security definer set search_path = pg_catalog, public, auth as $$
  select public.lumina_actor() is not null and coalesce(
    d->>'studentId' = auth.uid()::text or d->>'mentorId' = auth.uid()::text
    or (d->'studentIds') ? auth.uid()::text or (d->'participantIds') ? auth.uid()::text
    or (d->>'studentId' = 'ALL' and public.lumina_assigned(auth.uid()::text)), false)
$$;
create or replace function public.lumina_can_read(p text, id text, d jsonb) returns boolean
language plpgsql stable security definer set search_path = pg_catalog, public, auth as $$
declare a jsonb := public.lumina_actor(); r text := a->>'role'; me text := auth.uid()::text;
begin
  if a is null then return false; end if;
  if p = 'students' then
    return r in ('ADMIN','DEAN')
      or (r = 'SECTION_HEAD' and (a->>'department' ilike '%exam%' or a->>'department' = 'Admission Cell'))
      or (r = 'STUDENT' and id = me)
      or (r in ('HOD','DEPARTMENT_COORDINATOR','SUB_ADMIN') and public.lumina_same_department(d))
      or (r in ('FACULTY','MENTOR','HOD') and (public.lumina_assigned(id)
        or (d->>'mentorId' is null and d->>'secondaryMentorId' is null and public.lumina_same_department(d))));
  elsif p = 'faculty' then
    return r in ('ADMIN','DEAN','SUB_ADMIN') or id = me
      or (r in ('HOD','DEPARTMENT_COORDINATOR') and public.lumina_same_department(d))
      or (r = 'STUDENT' and (a->>'mentorId' = id or a->>'secondaryMentorId' = id or (a->'mentorIds') ? id))
      or (d->>'role' = 'DEAN' and d->>'status' = 'approved' and d->>'isApproved' = 'true');
  elsif p in ('departments','settings','mentor_availability') then return true;
  elsif p = 'classes' then
    return r in ('ADMIN','DEAN') or (r = 'SECTION_HEAD' and a->>'department' = 'Admission Cell')
      or (r in ('HOD','DEPARTMENT_COORDINATOR') and public.lumina_same_department(d))
      or (r = 'STUDENT' and a->>'classId' = id);
  elsif p = 'meetings' then
    return r in ('ADMIN','DEAN') or (r = 'HOD' and public.lumina_same_department(d))
      or (r in ('FACULTY','MENTOR','HOD') and d->>'mentorId' = me)
      or public.lumina_participant(d);
  elsif p in ('booklets','academic_results','attendance_records','action_items') then
    return r in ('ADMIN','DEAN') or (p = 'booklets' and r = 'STUDENT' and id = me)
      or (d->>'studentId' = me and p <> 'booklets')
      or (r in ('FACULTY','MENTOR','HOD') and public.lumina_assigned(
        case when p = 'booklets' then id else d->>'studentId' end))
      or (p = 'academic_results' and r = 'SECTION_HEAD' and a->>'department' ilike '%exam%')
      or (p <> 'booklets' and r = 'HOD' and public.lumina_same_department(d));
  elsif p = 'attendance_sessions' then
    return r in ('ADMIN','DEAN') or (r = 'HOD' and public.lumina_same_department(d));
  elsif p = 'notifications' then return d->>'userId' = me;
  elsif p = 'web_issues' then return r in ('ADMIN','SUB_ADMIN');
  elsif p = 'issues' then
    return r in ('ADMIN','DEAN') or (r in ('FACULTY','MENTOR','HOD') and d->>'mentorId' = me)
      or (r = 'HOD' and public.lumina_same_department(d))
      or (r = 'SECTION_HEAD' and d->>'escalationLevel' = a->>'department');
  elsif p = 'chats' then return public.lumina_participant(d);
  elsif p ~ '^chats/[^/]+/messages$' then
    return public.lumina_participant((select data from public.lumina_documents
      where collection_path = 'chats' and document_id = split_part(p,'/',2)));
  elsif p ~ '^meetings/[^/]+/(signaling|controls)$' then
    return public.lumina_participant((select data from public.lumina_documents
      where collection_path = 'meetings' and document_id = split_part(p,'/',2)));
  end if;
  return false;
end $$;

create or replace function public.lumina_check_write() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, auth as $$
declare a jsonb; r text; me text; p text; id text; oldd jsonb; newd jsonb; allowed boolean := false;
begin
  -- Direct database connections and service-role calls are trusted backend operations.
  if auth.role() is null or auth.role() = 'service_role' then
    if TG_OP = 'DELETE' then return old; else new.updated_at := now(); return new; end if;
  end if;
  a := public.lumina_actor(); r := a->>'role'; me := auth.uid()::text;
  if a is null then raise exception 'Approved account required' using errcode = '42501'; end if;
  p := coalesce(new.collection_path, old.collection_path);
  id := coalesce(new.document_id, old.document_id);
  oldd := coalesce(old.data, '{}'::jsonb); newd := coalesce(new.data, '{}'::jsonb);
  if TG_OP = 'UPDATE' and (new.collection_path <> old.collection_path or new.document_id <> old.document_id) then
    raise exception 'Document identity cannot change' using errcode = '42501';
  end if;
  if p in ('students','faculty','departments','classes','settings','booklets','academic_results',
           'attendance_records','attendance_sessions','issues','action_items','meetings','mentor_availability')
     and r = 'ADMIN' then allowed := true;
  elsif p = 'students' and TG_OP = 'UPDATE' then
    allowed := (r = 'STUDENT' and id = me and
      (newd - array['name','interests','skills','careerGoal','updatedAt']) =
      (oldd - array['name','interests','skills','careerGoal','updatedAt']) and length(newd->>'name') > 0)
      or (r in ('HOD','DEPARTMENT_COORDINATOR') and public.lumina_same_department(oldd)
        and public.lumina_same_department(newd)
        and (newd - array['class','classId','department','departmentId','schoolId','schoolName',
          'course','year','yearLabel','durationYears','mentorId','secondaryMentorId','mentorIds',
          'allocatedBy','allocatedAt','allocationType','reassignmentHistory','updatedAt']) =
        (oldd - array['class','classId','department','departmentId','schoolId','schoolName',
          'course','year','yearLabel','durationYears','mentorId','secondaryMentorId','mentorIds',
          'allocatedBy','allocatedAt','allocationType','reassignmentHistory','updatedAt']));
  elsif p = 'faculty' and TG_OP = 'UPDATE' and r in ('HOD','FACULTY','MENTOR') then
    allowed := (id = me or (r = 'HOD' and public.lumina_same_department(oldd)))
      and (newd - array['assignedStudentCount','updatedAt']) = (oldd - array['assignedStudentCount','updatedAt'])
      and abs((newd->>'assignedStudentCount')::numeric - (oldd->>'assignedStudentCount')::numeric) = 1
      and (newd->>'assignedStudentCount')::numeric >= 0;
  elsif p = 'notifications' then
    allowed := TG_OP = 'UPDATE' and oldd->>'userId' = me
      and (newd - 'isRead') = (oldd - 'isRead') and jsonb_typeof(newd->'isRead') = 'boolean';
    if TG_OP = 'DELETE' then allowed := oldd->>'userId' = me or r = 'ADMIN'; end if;
  elsif p = 'web_issues' then
    allowed := (TG_OP = 'INSERT' and newd->>'reporterId' = me)
      or (TG_OP = 'UPDATE' and r in ('ADMIN','SUB_ADMIN') and
      (newd - array['status','updatedAt','resolvedAt','updatedBy']) =
      (oldd - array['status','updatedAt','resolvedAt','updatedBy']))
      or (TG_OP = 'DELETE' and r = 'ADMIN');
  elsif p = 'booklets' and TG_OP in ('INSERT','UPDATE') then
    allowed := ((r = 'STUDENT' and id = me) or
      (r in ('FACULTY','MENTOR','HOD') and public.lumina_assigned(id)))
      and coalesce(newd->'personal', '{}'::jsonb) @> '{}'::jsonb
      and not exists (
        select 1 from unnest(array['fatherPhoneO','fatherPhoneR','fatherPhoneM','motherPhoneO',
          'motherPhoneR','motherPhoneM','guardianPhone']) as f
        where coalesce(newd->'personal'->>f,'') <> coalesce(oldd->'personal'->>f,'')
          and coalesce(newd->'personal'->>f,'') <> ''
          and not exists (select 1 from public.lumina_documents v
            where v.collection_path = 'verified_phone_numbers' and v.document_id = me || '_booklet_' || f
              and v.data->>'userId' = me and v.data->>'phone' = newd->'personal'->>f));
  elsif p = 'mentor_availability' then
    allowed := r in ('FACULTY','MENTOR','HOD') and id = me
      and (TG_OP = 'DELETE' or newd->>'mentorId' = me);
  elsif p = 'action_items' then
    allowed := (TG_OP = 'INSERT' and r in ('FACULTY','MENTOR','HOD')
      and newd->>'mentorId' = me and public.lumina_assigned(newd->>'studentId'))
      or (TG_OP = 'UPDATE' and r = 'STUDENT' and oldd->>'studentId' = me
      and (newd - array['status','progress','updatedAt']) = (oldd - array['status','progress','updatedAt'])
      and (newd->>'progress')::numeric between 0 and 100);
  elsif p = 'meetings' then
    allowed := (r in ('FACULTY','MENTOR','HOD') and
      (case when TG_OP = 'INSERT' then newd else oldd end)->>'mentorId' = me)
      or (TG_OP = 'INSERT' and r = 'STUDENT' and newd->>'studentId' = me
        and (a->>'mentorId' = newd->>'mentorId' or a->>'secondaryMentorId' = newd->>'mentorId'))
      or (TG_OP = 'UPDATE' and r = 'STUDENT' and oldd->>'studentId' = me
        and (newd - array['status','studentAcknowledged','acknowledgedAt','acknowledgedByStudentId',
          'studentFeedback','studentRating','updatedAt']) =
          (oldd - array['status','studentAcknowledged','acknowledgedAt','acknowledgedByStudentId',
          'studentFeedback','studentRating','updatedAt'])
        and (newd->>'status' = oldd->>'status' or
          (newd->>'status' = 'CANCELLED' and oldd->>'status' in ('REQUESTED','APPROVED'))));
  elsif p = 'chats' then
    allowed := (TG_OP = 'INSERT' and public.lumina_participant(newd)
      and ((r = 'STUDENT' and newd->>'studentId' = me and
        (a->>'mentorId' = newd->>'mentorId' or a->>'secondaryMentorId' = newd->>'mentorId'))
        or (r in ('FACULTY','MENTOR','HOD') and newd->>'mentorId' = me
          and (newd->>'isGroup' = 'true' or public.lumina_assigned(newd->>'studentId')))))
      or (TG_OP = 'UPDATE' and public.lumina_participant(oldd)
        and (newd - array['lastMessage','lastSenderName','updatedAt']) =
          (oldd - array['lastMessage','lastSenderName','updatedAt']))
      or (TG_OP = 'DELETE' and (r = 'ADMIN' or (r in ('FACULTY','MENTOR','HOD') and oldd->>'mentorId' = me)));
  elsif p ~ '^chats/[^/]+/messages$' then
    allowed := (TG_OP = 'INSERT' and newd->>'senderId' = me
      and jsonb_typeof(newd->'text') = 'string' and length(newd->>'text') <= 5000
      and public.lumina_can_read(p,id,newd)
      and (newd->>'senderName' is null or newd->>'senderName' = a->>'name')
      and (newd->>'senderRole' is null or newd->>'senderRole' = r))
      or (r = 'ADMIN' and TG_OP in ('UPDATE','DELETE'));
  elsif p ~ '^meetings/[^/]+/(signaling|controls)$' then
    allowed := public.lumina_can_read(p,id,case when TG_OP = 'DELETE' then oldd else newd end);
  end if;
  if not coalesce(allowed,false) then raise exception 'Permission denied' using errcode = '42501'; end if;
  if TG_OP = 'DELETE' then return old; end if;
  new.updated_at := now(); return new;
end $$;
drop trigger if exists lumina_document_write on public.lumina_documents;
create trigger lumina_document_write before insert or update or delete on public.lumina_documents
for each row execute function public.lumina_check_write();
drop policy if exists lumina_read on public.lumina_documents;
create policy lumina_read on public.lumina_documents for select to authenticated
using (public.lumina_can_read(collection_path, document_id, data));
drop policy if exists lumina_insert on public.lumina_documents;
create policy lumina_insert on public.lumina_documents for insert to authenticated with check (true);
drop policy if exists lumina_update on public.lumina_documents;
create policy lumina_update on public.lumina_documents for update to authenticated using (true) with check (true);
drop policy if exists lumina_delete on public.lumina_documents;
create policy lumina_delete on public.lumina_documents for delete to authenticated using (true);
revoke all on function public.lumina_check_write() from public, anon, authenticated;
revoke all on function public.lumina_actor() from public, anon;
revoke all on function public.lumina_assigned(text) from public, anon;
revoke all on function public.lumina_same_department(jsonb) from public, anon;
revoke all on function public.lumina_participant(jsonb) from public, anon;
revoke all on function public.lumina_can_read(text,text,jsonb) from public, anon;
grant execute on function public.lumina_actor(), public.lumina_assigned(text),
  public.lumina_same_department(jsonb), public.lumina_participant(jsonb),
  public.lumina_can_read(text,text,jsonb) to authenticated, service_role;

create or replace function public.lumina_apply_patch(base jsonb, patch jsonb) returns jsonb
language plpgsql immutable set search_path = pg_catalog, public as $$
declare result jsonb := coalesce(base,'{}'::jsonb); k text; v jsonb; arr jsonb; item jsonb;
begin
  for k,v in select key,value from jsonb_each(patch) loop
    if jsonb_typeof(v) = 'object' and v ? '__lumina_op' then
      if v->>'__lumina_op' = 'increment' then
        result := jsonb_set(result,array[k],to_jsonb(coalesce((result->>k)::numeric,0) + (v->>'value')::numeric));
      elsif v->>'__lumina_op' = 'arrayUnion' then
        arr := case when jsonb_typeof(result->k) = 'array' then result->k else '[]'::jsonb end;
        for item in select value from jsonb_array_elements(v->'value') loop
          if not arr @> jsonb_build_array(item) then arr := arr || jsonb_build_array(item); end if;
        end loop;
        result := jsonb_set(result,array[k],arr);
      elsif v->>'__lumina_op' = 'timestamp' then
        result := jsonb_set(result,array[k],to_jsonb(to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
      else raise exception 'Unknown document operation'; end if;
    elsif jsonb_typeof(v) = 'object' then
      result := jsonb_set(result,array[k],public.lumina_apply_patch(
        case when jsonb_typeof(result->k) = 'object' then result->k else '{}'::jsonb end,v));
    else result := jsonb_set(result,array[k],v); end if;
  end loop;
  return result;
end $$;
-- The caller's RLS policies and the write trigger apply to every operation.
create or replace function public.lumina_write_batch(ops jsonb) returns void
language plpgsql security invoker set search_path = pg_catalog, public as $$
declare op jsonb; p text; id text; mode text; previous jsonb; next_data jsonb;
begin
  if jsonb_typeof(ops) <> 'array' or jsonb_array_length(ops) > 500 then
    raise exception 'Invalid batch';
  end if;
  for op in select value from jsonb_array_elements(ops) loop
    p := op->>'path'; id := op->>'id'; mode := op->>'mode';
    if p is null or id is null then raise exception 'Invalid document'; end if;
    select data into previous from public.lumina_documents
      where collection_path = p and document_id = id for update;
    if mode = 'delete' then
      delete from public.lumina_documents where collection_path = p and document_id = id;
    elsif mode = 'update' or (mode = 'merge' and previous is not null) then
      if previous is null then raise exception 'Document not found'; end if;
      next_data := public.lumina_apply_patch(previous,op->'data');
      update public.lumina_documents set data = next_data where collection_path = p and document_id = id;
    elsif mode in ('set','merge','create') then
      next_data := public.lumina_apply_patch('{}'::jsonb,op->'data');
      if previous is null then
        insert into public.lumina_documents(collection_path,document_id,data) values(p,id,next_data);
      elsif mode = 'create' then raise exception 'Document already exists';
      else update public.lumina_documents set data = next_data where collection_path = p and document_id = id;
      end if;
    else raise exception 'Invalid operation'; end if;
  end loop;
end $$;
revoke all on function public.lumina_apply_patch(jsonb,jsonb), public.lumina_write_batch(jsonb) from public, anon;
grant execute on function public.lumina_apply_patch(jsonb,jsonb), public.lumina_write_batch(jsonb) to authenticated, service_role;
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime'
                     and schemaname = 'public' and tablename = 'lumina_documents') then
    alter publication supabase_realtime add table public.lumina_documents;
  end if;
end $$;
