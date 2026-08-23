-- Give every beta invitation a one-million-token default allowance and align
-- all existing invitations and active account entitlements with that policy.

alter table public.editorlm_invites
  alter column allowance_tokens set default 1000000;

update public.editorlm_invites
set allowance_tokens = 1000000;

update public.embedding_entitlements
set allowance_tokens = 1000000;
