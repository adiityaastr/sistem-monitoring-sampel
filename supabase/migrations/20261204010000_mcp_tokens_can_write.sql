-- Izin tulis per API key. Bawaan false: kunci lama dan kunci baru tetap
-- baca-saja kecuali pemiliknya sengaja mencentang "Izinkan mengubah data".
-- Hanya server MCP yang memakai izin ini (REST API selalu baca-saja).
alter table public.mcp_tokens
  add column if not exists can_write boolean not null default false;

comment on column public.mcp_tokens.can_write is 'true = kunci boleh menambah/mengubah data lewat MCP (tanpa hapus)';
