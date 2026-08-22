-- Server-controlled Stage 8 model/pricing metadata returned with account status.
-- Values can change without a VSIX release and contain no project data.

create table if not exists public.embedding_service_config (
  singleton boolean primary key default true check (singleton),
  model text not null,
  pricing_version text not null,
  input_microusd_per_million_tokens bigint check (input_microusd_per_million_tokens >= 0),
  updated_at timestamptz not null default now()
);

alter table public.embedding_service_config enable row level security;

insert into public.embedding_service_config
  (singleton, model, pricing_version, input_microusd_per_million_tokens)
values (true, 'text-embedding-3-large', 'openai-2026-08', 130000)
on conflict (singleton) do nothing;

drop function if exists public.get_current_editorlm_account();
create function public.get_current_editorlm_account()
returns table (
  status public.editorlm_account_status,
  allowance_tokens bigint,
  used_tokens bigint,
  reserved_tokens bigint,
  model text,
  pricing_version text,
  input_microusd_per_million_tokens bigint
)
language sql security definer set search_path = public stable as $$
  select a.status, e.allowance_tokens, e.used_tokens, e.reserved_tokens,
         c.model, c.pricing_version, c.input_microusd_per_million_tokens
  from public.editorlm_accounts a
  join public.embedding_entitlements e on e.account_id = a.id
  cross join public.embedding_service_config c
  where a.id = auth.uid() and c.singleton;
$$;
