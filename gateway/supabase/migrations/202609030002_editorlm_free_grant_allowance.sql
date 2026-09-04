-- Raise the free grant from one million to two million embedding tokens and
-- align existing invitations and account entitlements with that policy.
--
-- The updates only raise an allowance. A row already holding more than the new
-- grant keeps it, so a manual grant is never reduced by this migration.

alter table public.editorlm_invites
  alter column allowance_tokens set default 2000000;

update public.editorlm_invites
set allowance_tokens = 2000000
where allowance_tokens < 2000000;

update public.embedding_entitlements
set allowance_tokens = 2000000
where allowance_tokens < 2000000;
