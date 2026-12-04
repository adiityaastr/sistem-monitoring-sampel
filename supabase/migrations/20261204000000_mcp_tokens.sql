-- =====================================================================
-- Token akses MCP (Model Context Protocol) untuk asisten AI.
-- Hanya hash SHA-256 token yang disimpan; token asli ditampilkan sekali
-- saat dibuat. Server MCP (Edge Function "mcp") memeriksa token ini dan
-- memastikan pemiliknya masih anggota tim yang aktif. Akses MCP baca-saja.
-- =====================================================================

create table if not exists public.mcp_tokens (
  id            uuid primary key default gen_random_uuid(),
  member_email  text not null,
  label         text,
  token_hash    text not null unique,
  token_prefix  text not null,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);

create index if not exists mcp_tokens_member_email_idx on public.mcp_tokens (lower(member_email));

alter table public.mcp_tokens enable row level security;

-- anggota melihat token miliknya; admin melihat semua
create policy mcp_tokens_select on public.mcp_tokens
  for select to authenticated
  using (public.is_member() and (lower(member_email) = lower(coalesce(auth.jwt() ->> 'email', '')) or public.is_admin()));

-- anggota hanya bisa membuat token atas namanya sendiri
create policy mcp_tokens_insert on public.mcp_tokens
  for insert to authenticated
  with check (public.is_member() and lower(member_email) = lower(coalesce(auth.jwt() ->> 'email', '')));

-- anggota mencabut tokennya sendiri; admin bisa mencabut token siapa pun
create policy mcp_tokens_delete on public.mcp_tokens
  for delete to authenticated
  using (public.is_member() and (lower(member_email) = lower(coalesce(auth.jwt() ->> 'email', '')) or public.is_admin()));

-- tidak ada policy update: last_used_at hanya diisi oleh server (service role).
-- tidak ada policy untuk anon: pengguna yang belum login tidak bisa mengakses tabel ini.
