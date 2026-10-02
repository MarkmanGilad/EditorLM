-- Local restore-rehearsal comparison. Only a transaction-local table is written.
-- Results contain deterministic hashes/metadata, never account rows or secrets.
begin;
create temporary table editorlm_restore_audit(kind text, item text, value jsonb) on commit drop;
-- Restore may run on another OS/time zone and compact previously dropped columns.
set local timezone='UTC';
do $$ declare r record; v jsonb; begin
  for r in select n.nspname, c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('auth','public','editorlm_private','editorlm_web') and c.relkind='r'
    order by n.nspname,c.relname loop
    execute format('select jsonb_build_object(''rows'', count(*), ''sha256'',
      encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text, E''\n'' order by to_jsonb(t)::text collate "C"), ''''), ''UTF8'')), ''hex''))
      from %I.%I t', r.nspname, r.relname) into v;
    insert into editorlm_restore_audit values ('table', r.nspname||'.'||r.relname, v);
  end loop;
  for r in select n.nspname, c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('auth','public','editorlm_private','editorlm_web') and c.relkind='S' loop
    execute format('select jsonb_build_object(''last_value'',last_value,''is_called'',is_called) from %I.%I', r.nspname,r.relname) into v;
    insert into editorlm_restore_audit values ('sequence',r.nspname||'.'||r.relname,v);
  end loop;
end $$;
insert into editorlm_restore_audit
select 'relation', n.nspname||'.'||c.relname, jsonb_build_object(
  'kind',c.relkind::text,'owner',pg_get_userbyid(c.relowner),'rls',c.relrowsecurity,'forced_rls',c.relforcerowsecurity,
  'acl',(select jsonb_agg(jsonb_build_array(pg_get_userbyid(a.grantor),case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
    a.privilege_type,a.is_grantable) order by pg_get_userbyid(a.grantor)::text collate "C", (case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee)::text end) collate "C", a.privilege_type,a.is_grantable)
    from aclexplode(coalesce(c.relacl,acldefault(case when c.relkind='S' then 's'::"char" else 'r'::"char" end,c.relowner))) a))
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('auth','public','editorlm_private','editorlm_web') and c.relkind in ('r','S','v');
insert into editorlm_restore_audit
select 'function', n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')', jsonb_build_object(
  'definition',pg_get_functiondef(p.oid),'owner',pg_get_userbyid(p.proowner),
  'acl',(select jsonb_agg(jsonb_build_array(pg_get_userbyid(a.grantor),case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
    a.privilege_type,a.is_grantable) order by pg_get_userbyid(a.grantor)::text collate "C", (case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee)::text end) collate "C", a.privilege_type,a.is_grantable)
    from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a))
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname in ('auth','public','editorlm_private','editorlm_web') and p.prokind in ('f','p');
insert into editorlm_restore_audit
select 'column', n.nspname||'.'||c.relname||'.'||a.attname, jsonb_build_object(
  'position',row_number() over (partition by c.oid order by a.attnum),'type',format_type(a.atttypid,a.atttypmod),'not_null',a.attnotnull,
  'identity',a.attidentity::text,'generated',a.attgenerated::text,'default',pg_get_expr(d.adbin,d.adrelid))
from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace
left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
where n.nspname in ('auth','public','editorlm_private','editorlm_web') and c.relkind='r' and a.attnum>0 and not a.attisdropped;
insert into editorlm_restore_audit
select 'constraint',n.nspname||'.'||c.relname||'.'||k.conname,to_jsonb(pg_get_constraintdef(k.oid))
from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('auth','public','editorlm_private','editorlm_web');
insert into editorlm_restore_audit
select 'index',n.nspname||'.'||c.relname,to_jsonb(pg_get_indexdef(c.oid))
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('auth','public','editorlm_private','editorlm_web') and c.relkind='i';
insert into editorlm_restore_audit
select 'enum',n.nspname||'.'||t.typname,jsonb_agg(e.enumlabel order by e.enumsortorder)
from pg_type t join pg_namespace n on n.oid=t.typnamespace join pg_enum e on e.enumtypid=t.oid
where n.nspname in ('auth','public','editorlm_private','editorlm_web') group by n.nspname,t.typname;
insert into editorlm_restore_audit
select 'trigger',n.nspname||'.'||c.relname||'.'||t.tgname,jsonb_build_object('enabled',t.tgenabled::text,'definition',pg_get_triggerdef(t.oid))
from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('auth','public','editorlm_private','editorlm_web') and not t.tgisinternal;
insert into editorlm_restore_audit
select 'schema',n.nspname,jsonb_build_object('owner',pg_get_userbyid(n.nspowner),
  'acl',(select jsonb_agg(jsonb_build_array(pg_get_userbyid(a.grantor),case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
    a.privilege_type,a.is_grantable) order by pg_get_userbyid(a.grantor)::text collate "C", (case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee)::text end) collate "C", a.privilege_type,a.is_grantable)
    from aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a))
from pg_namespace n where n.nspname in ('auth','public','editorlm_private','editorlm_web');
select jsonb_agg(jsonb_build_object('kind',kind,'item',item,'value',value) order by kind,item) from editorlm_restore_audit;
commit;
