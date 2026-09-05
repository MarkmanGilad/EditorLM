-- READ ONLY. Run only after accounts-reset-state-check.sql confirms both receipts.
-- Verifies the exact owner-approved 2026-09-05 handoff; never retries a reset.
with expected_releases(capability_id, envelope_hash) as (values
  ('editorlm.core', '605309885eedc64bab99c0890048d28f1322dd9dfe330a4f70c29a318889f0d2'),
  ('medical.il-disability', '17f8eaf17fdf3693df3d0af05b0a87e62abb3c143aef72f719307a6822c71f91'),
  ('ocr.fra', 'eb301ab6d49507036839d04be4a0422a8ef790589a36c8cc13e5cb4b2bcf4c18'),
  ('provider.claude-code', 'e9fba99c07b2f0d6d1e4fe2604b74482cc4fda0793fceb99391c0d13f4e5c22b'),
  ('provider.codex', 'bb9d05c4f1da01ce095a48561f21a418be4457fa7c189c489685431cc59ced21')
), checks as (select
  (select source_sha256 from editorlm_private.beta_reset_installation where singleton)
    = '5b06e2583efde789112e4d3c083d066969aad9be6cea6a5ee7e0bcd048cd4612' as replacement_receipt_matches,
  (select source_sha256 from editorlm_private.baseline_installation where singleton)
    = 'c9cc3290a82636ba2d5d518616ac3a89b9f86156add2c64aa820027088ea617a' as baseline_receipt_matches,
  not exists(select 1 from auth.users) and not exists(select 1 from public.editorlm_accounts)
    and not exists(select 1 from public.embedding_entitlements)
    and not exists(select 1 from public.embedding_requests)
    and not exists(select 1 from public.credit_ledger)
    and not exists(select 1 from public.editorlm_admins) as accounts_empty,
  not exists(select 1 from public.editorlm_invites)
    and (select discarded_invitation_count from editorlm_private.beta_reset_installation where singleton)=3 as old_invitations_removed,
  (select count(*) from public.capability_releases)=5 and not exists(
    select 1 from expected_releases e left join public.capability_releases r
      on r.capability_id=e.capability_id and r.version='1.4.0'
    where r.capability_id is null or r.status <> 'published' or r.revoked_at is not null
      or r.published_at <> '2026-09-04T14:47:37.910502+00:00'::timestamptz
      or encode(sha256(convert_to(r.signed_envelope::text, 'UTF8')), 'hex') <> e.envelope_hash
  ) as signed_packages_preserved,
  (select count(*) from public.embedding_service_config)=1 and exists(
    select 1 from public.embedding_service_config where singleton
      and not signup_enabled and not grants_enabled and not checkout_enabled and not provider_paused
      and signup_grant_tokens=2000000 and absorbed_weekly_limit_microusd is null
      and provider_daily_limit_microusd is null and model='text-embedding-3-large'
      and input_microusd_per_million_tokens=130000
  ) as beta_settings_correct,
  not exists(select 1 from (values ('anon'),('authenticated'),('service_role'),('editorlm_account_web')) roles(name)
    where has_table_privilege(roles.name, 'editorlm_private.beta_reset_installation', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_table_privilege(roles.name, 'editorlm_private.baseline_installation', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
  ) as receipts_private
)
select case when replacement_receipt_matches and baseline_receipt_matches and accounts_empty
    and old_invitations_removed and signed_packages_preserved and beta_settings_correct and receipts_private
  then 'verified' else 'review_required' end as status, checks.*
from checks;
