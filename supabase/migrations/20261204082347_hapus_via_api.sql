-- Izin hapus per API key + arsip data yang dihapus lewat MCP/REST API.
-- (Sudah dijalankan di database production; disalin ke repo dari supabase_migrations.)
alter table public.mcp_tokens
  add column if not exists can_delete boolean not null default false;

comment on column public.mcp_tokens.can_delete is 'true = kunci boleh menghapus item/sampel (dan project bila pemiliknya admin) lewat MCP/API';

create table if not exists public.deleted_records (
  id            uuid primary key default gen_random_uuid(),
  table_name    text not null,
  record_id     uuid,
  project_nama  text,
  data          jsonb not null,
  deleted_by    text not null,
  deleted_via   text not null,
  deleted_at    timestamptz not null default now()
);

create index if not exists deleted_records_deleted_at_idx on public.deleted_records (deleted_at desc);

alter table public.deleted_records enable row level security;

create policy deleted_records_select on public.deleted_records
  for select to authenticated using (public.is_member());
