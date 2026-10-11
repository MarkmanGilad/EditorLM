-- Fresh-install provider configuration is distinct from paid access. A verified
-- add-on payment records the complete provider item set even if its entitlement
-- is held for account review, expires, or loses access later.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regclass('editorlm_private.subscription_addon_settlements') is null
    then raise exception 'addon_contracts_require_fresh_installation'; end if;
end $$;

create index addon_sends_intent_order on editorlm_private.subscription_addon_sends
  ((context#>>'{intent,id}'),authorized_at desc,preparation_id desc);

alter function editorlm_private.provider_subscription_terms(uuid) rename to base_provider_subscription_terms;
create function editorlm_private.provider_subscription_terms(p_intent uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare base jsonb; addition record; base_sent timestamptz; custom_ jsonb;
begin
  base:=editorlm_private.base_provider_subscription_terms(p_intent);
  if base is null then return null; end if;
  select a.id,a.offer,s.context,s.request,s.authorized_at into addition
    from editorlm_private.subscription_addon_payments p
    join editorlm_private.subscription_addon_preparations a on a.id=p.preparation_id
    join editorlm_private.subscription_addon_sends s on s.preparation_id=a.id
    where s.context#>>'{intent,id}'=p_intent::text
    order by s.authorized_at desc,a.id desc limit 1;
  if not found then return base; end if;
  -- The latest complete add-on request contains every previously owned item.
  -- Do not infer deletion from access expiry or a temporarily suspended owner.
  custom_:=base->'provider_custom_data';
  if custom_ ? 'editorlm_renewal_change_id' then
    select authorized_at into base_sent from editorlm_private.renewal_change_sends
      where preparation_id=(custom_->>'editorlm_renewal_change_id')::uuid;
  elsif custom_ ? 'editorlm_upgrade_id' then
    select authorized_at into base_sent from editorlm_private.subscription_upgrade_sends
      where preparation_id=(custom_->>'editorlm_upgrade_id')::uuid;
  end if;
  if base_sent is null or addition.authorized_at>base_sent then
    custom_:=addition.request->'custom_data';
  end if;
  return base||jsonb_build_object('addon_offers',
    coalesce(addition.context#>'{intent,addon_offers}','[]'::jsonb)||jsonb_build_array(addition.offer),
    'provider_custom_data',custom_,'addon_change_id',addition.id);
end $$;
revoke all on function editorlm_private.provider_subscription_terms(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
