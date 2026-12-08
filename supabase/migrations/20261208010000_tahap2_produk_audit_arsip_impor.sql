-- =====================================================================
-- Tahap 2 rencana pengembangan (docs/rencana-pengembangan.md)
-- 1. Master produk per brand (public.products) + alias nama.
-- 2. Riwayat perubahan otomatis (public.audit_log) untuk items, projects, products.
-- 3. Soft delete: setiap baris yang dihapus (web, MCP, API, cascade) diarsipkan
--    ke deleted_records lewat trigger, lengkap dengan alasan, dan bisa dipulihkan
--    lewat restore_deleted(). Hapus dengan alasan lewat delete_rows().
-- 4. Impor dalam satu transaksi: import_items().
-- "Sampel Belum Ada" kini tampilan dari items (sampel_pertinggal TIDAK ADA /
-- BELUM DICEK); tabel sample_missing tidak dipakai lagi oleh aplikasi.
-- Migrasi ini hanya MEMBUAT objek baru (tanpa DROP).
-- =====================================================================

-- ------------------------------------------------------------- master produk
create table if not exists public.products (
  id          uuid primary key default gen_random_uuid(),
  brand       text not null check (brand in ('EPI', 'AZH')),
  nama        text not null,
  kode        text,
  sediaan     text,
  gramasi     text,
  kemasan     text,
  alias       text[] not null default '{}',
  catatan     text,
  aktif       boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_by  text,
  updated_at  timestamptz not null default now()
);

create unique index if not exists products_brand_nama_uniq on public.products (brand, upper(nama));
comment on table public.products is 'Master produk per brand: nama resmi, sediaan/gramasi/kemasan standar, alias ejaan lain';

alter table public.products enable row level security;

create policy products_member_select on public.products for select to authenticated using (public.is_member());
create policy products_member_insert on public.products for insert to authenticated with check (public.is_member());
create policy products_member_update on public.products for update to authenticated using (public.is_member()) with check (public.is_member());
create policy products_admin_delete on public.products for delete to authenticated using (public.is_admin());
revoke all on public.products from anon;

create or replace trigger trg_products_audit before insert or update on public.products
  for each row execute function public.set_audit_fields();

-- isi awal dari item yang sudah ada: sediaan & gramasi yang paling sering dipakai
insert into public.products (brand, nama, sediaan, gramasi, updated_by)
select i.brand, i.nama_produk,
       mode() within group (order by i.sediaan),
       mode() within group (order by i.gramasi),
       'isi awal dari data item'
from public.items i
where not exists (select 1 from public.products p where p.brand = i.brand and upper(p.nama) = upper(i.nama_produk))
group by i.brand, i.nama_produk;

-- ------------------------------------------------------------- riwayat perubahan
create table if not exists public.audit_log (
  id          bigint generated always as identity primary key,
  table_name  text not null,
  record_id   uuid,
  project_id  uuid,
  action      text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  -- UPDATE: {"kolom": [lama, baru]}; INSERT: {"kolom": [null, baru]}; DELETE: {}
  changes     jsonb not null default '{}',
  changed_by  text,
  source      text,
  at          timestamptz not null default now()
);

create index if not exists audit_log_record_idx on public.audit_log (record_id, at desc);
create index if not exists audit_log_project_idx on public.audit_log (project_id, at desc);
create index if not exists audit_log_at_idx on public.audit_log (at desc);

alter table public.audit_log enable row level security;
create policy audit_log_member_select on public.audit_log for select to authenticated using (public.is_member());
revoke all on public.audit_log from anon;
-- tidak ada policy tulis: hanya trigger (security definer) yang menulis

create or replace function public.audit_row()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  o jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) else '{}'::jsonb end;
  n jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) else '{}'::jsonb end;
  cur jsonb := case when tg_op = 'DELETE' then o else n end;
  diff jsonb := '{}'::jsonb;
  k text;
  who text;
  src text;
begin
  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(n) loop
      if k not in ('updated_at', 'updated_by', 'created_at') and (o -> k) is distinct from (n -> k) then
        diff := diff || jsonb_build_object(k, jsonb_build_array(o -> k, n -> k));
      end if;
    end loop;
    if diff = '{}'::jsonb then
      return null; -- tidak ada perubahan isi
    end if;
  elsif tg_op = 'INSERT' then
    for k in select jsonb_object_keys(n) loop
      if k not in ('id', 'updated_at', 'updated_by', 'created_at') and jsonb_typeof(n -> k) <> 'null' then
        diff := diff || jsonb_build_object(k, jsonb_build_array(null, n -> k));
      end if;
    end loop;
  end if;

  who := coalesce(nullif(current_setting('app.deleted_by', true), ''), auth.jwt() ->> 'email', cur ->> 'updated_by', 'sistem');
  src := coalesce(
    nullif(current_setting('app.source', true), ''),
    case
      when coalesce(cur ->> 'updated_by', '') like '%(via AI)%' then 'AI'
      when auth.jwt() ->> 'email' is null then 'API'
      else 'WEB'
    end);

  insert into public.audit_log (table_name, record_id, project_id, action, changes, changed_by, source)
  values (
    tg_table_name,
    (cur ->> 'id')::uuid,
    case when tg_table_name = 'projects' then (cur ->> 'id')::uuid else (cur ->> 'project_id')::uuid end,
    tg_op, diff, who, src);
  return null;
end;
$$;

create or replace trigger trg_items_audit_log after insert or update or delete on public.items
  for each row execute function public.audit_row();
create or replace trigger trg_projects_audit_log after insert or update or delete on public.projects
  for each row execute function public.audit_row();
create or replace trigger trg_products_audit_log after insert or update or delete on public.products
  for each row execute function public.audit_row();

-- ------------------------------------------------------------- arsip & soft delete
alter table public.deleted_records
  add column if not exists alasan text,
  add column if not exists project_id uuid,
  add column if not exists restored_at timestamptz,
  add column if not exists restored_by text;

create index if not exists deleted_records_record_idx on public.deleted_records (record_id);

-- Arsipkan setiap baris yang dihapus. Siapa/lewat apa/alasan dibaca dari
-- pengaturan transaksi yang diisi delete_rows(); hapus langsung tetap terarsip.
create or replace function public.archive_deleted_row()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  pid uuid;
  plabel text;
begin
  if tg_table_name = 'projects' then
    pid := old.id;
    plabel := old.brand || ' — ' || old.nama;
    -- item yang ikut terhapus (cascade) memakai label ini karena project-nya sudah tidak terbaca
    perform set_config('app.deleting_project_label', plabel, true);
  elsif tg_table_name = 'items' then
    pid := old.project_id;
    select p.brand || ' — ' || p.nama into plabel from public.projects p where p.id = old.project_id;
    plabel := coalesce(plabel, nullif(current_setting('app.deleting_project_label', true), ''));
  end if;

  insert into public.deleted_records (table_name, record_id, project_id, project_nama, data, deleted_by, deleted_via, alasan)
  values (
    tg_table_name, old.id, pid, plabel, to_jsonb(old),
    coalesce(nullif(current_setting('app.deleted_by', true), ''), auth.jwt() ->> 'email', 'sistem'),
    coalesce(nullif(current_setting('app.deleted_via', true), ''), 'WEB'),
    nullif(current_setting('app.delete_reason', true), ''));
  return old;
end;
$$;

create or replace trigger trg_items_archive before delete on public.items
  for each row execute function public.archive_deleted_row();
create or replace trigger trg_projects_archive before delete on public.projects
  for each row execute function public.archive_deleted_row();
create or replace trigger trg_products_archive before delete on public.products
  for each row execute function public.archive_deleted_row();
create or replace trigger trg_sample_missing_archive before delete on public.sample_missing
  for each row execute function public.archive_deleted_row();

-- Hapus dengan alasan. SECURITY INVOKER: RLS tetap berlaku untuk pengguna web.
create or replace function public.delete_rows(p_table text, p_ids uuid[], p_alasan text, p_via text default 'WEB', p_by text default null)
returns integer
language plpgsql
set search_path = public
as $$
declare
  n integer;
begin
  if p_table not in ('items', 'projects', 'products', 'sample_missing') then
    raise exception 'Tabel % tidak bisa dihapus lewat fungsi ini.', p_table;
  end if;
  if coalesce(btrim(p_alasan), '') = '' then
    raise exception 'Alasan penghapusan wajib diisi.' using errcode = 'check_violation';
  end if;
  perform set_config('app.delete_reason', btrim(p_alasan), true);
  perform set_config('app.deleted_via', coalesce(nullif(p_via, ''), 'WEB'), true);
  perform set_config('app.deleted_by', coalesce(nullif(p_by, ''), auth.jwt() ->> 'email', 'sistem'), true);
  perform set_config('app.source', coalesce(nullif(p_via, ''), 'WEB'), true);
  execute format('delete from public.%I where id = any($1)', p_table) using p_ids;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Pulihkan dari arsip. Project bisa dipulihkan beserta item yang ikut terhapus.
create or replace function public.restore_deleted(p_id uuid, p_with_items boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.deleted_records;
  who text := coalesce(auth.jwt() ->> 'email', 'sistem');
  base jsonb;
  child record;
  n_items integer := 0;
begin
  if auth.jwt() is not null and not public.is_member() then
    raise exception 'Hanya anggota tim yang boleh memulihkan data.';
  end if;
  select * into rec from public.deleted_records where id = p_id for update;
  if not found then
    raise exception 'Arsip tidak ditemukan.';
  end if;
  if rec.restored_at is not null then
    raise exception 'Data ini sudah dipulihkan pada %.', to_char(rec.restored_at at time zone 'Asia/Jakarta', 'DD/MM/YYYY HH24:MI');
  end if;
  perform set_config('app.source', 'PULIHKAN', true);
  perform set_config('app.deleted_by', who, true);
  base := jsonb_build_object('created_at', now(), 'updated_at', now(), 'updated_by', who || ' (pulihkan)');

  begin
    if rec.table_name = 'items' then
      if not exists (select 1 from public.projects where id = (rec.data ->> 'project_id')::uuid) then
        raise exception 'Project item ini sudah tidak ada. Pulihkan project-nya dulu.';
      end if;
      insert into public.items
      select * from jsonb_populate_record(null::public.items,
        jsonb_build_object('sampel_pertinggal', 'BELUM DICEK') || jsonb_strip_nulls(rec.data) || base);
    elsif rec.table_name = 'projects' then
      if rec.data ->> 'brand' is null then
        raise exception 'Arsip project ini dibuat sebelum ada brand per project; buat ulang project-nya secara manual.';
      end if;
      insert into public.projects
      select * from jsonb_populate_record(null::public.projects,
        jsonb_build_object('full_cetak', 'BELUM', 'project_selesai', 'BELUM') || jsonb_strip_nulls(rec.data) || base);
      if p_with_items then
        for child in
          select id from public.deleted_records
          where table_name = 'items' and restored_at is null and (data ->> 'project_id')::uuid = rec.record_id
        loop
          insert into public.items
          select * from jsonb_populate_record(null::public.items,
            jsonb_build_object('sampel_pertinggal', 'BELUM DICEK') || jsonb_strip_nulls((select data from public.deleted_records where id = child.id)) || base);
          update public.deleted_records set restored_at = now(), restored_by = who where id = child.id;
          n_items := n_items + 1;
        end loop;
      end if;
    elsif rec.table_name = 'products' then
      insert into public.products
      select * from jsonb_populate_record(null::public.products, jsonb_build_object('alias', '{}'::text[], 'aktif', true) || jsonb_strip_nulls(rec.data) || base);
    elsif rec.table_name = 'sample_missing' then
      insert into public.sample_missing
      select * from jsonb_populate_record(null::public.sample_missing, jsonb_strip_nulls(rec.data) || base);
    else
      raise exception 'Tabel % tidak bisa dipulihkan.', rec.table_name;
    end if;
  exception
    when unique_violation then
      raise exception 'Tidak bisa dipulihkan: data yang sama (mis. no batch atau nama) sudah ada lagi.';
  end;

  update public.deleted_records set restored_at = now(), restored_by = who where id = p_id;
  return jsonb_build_object('tabel', rec.table_name, 'record_id', rec.record_id, 'item_ikut_dipulihkan', n_items);
end;
$$;

-- ------------------------------------------------------------- impor satu transaksi
-- p_inserts: [{kolom item…}], p_updates: [{"id": uuid, "changes": {kolom: nilai}}].
-- Semua berhasil atau semua dibatalkan. SECURITY INVOKER: RLS & trigger brand berlaku.
create or replace function public.import_items(p_project uuid, p_inserts jsonb default '[]', p_updates jsonb default '[]')
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  n_ins integer := 0;
  n_upd integer := 0;
begin
  perform set_config('app.source', 'IMPOR', true);

  insert into public.items (
    project_id, brand, nama_produk, gramasi, no_batch, sediaan, kebutuhan, cek_kemasan, status_desain_manual,
    file_kemasan, kemasan, kelompok_koding, diserahkan_ke_koding, tanggal_diserahkan_koding, koding_kemasan,
    tanggal_terima_koding, diserahkan_ke_produksi, tanggal_diserahkan, status_sampel, tanggal_terima_produksi,
    selesai, catatan, catatan_sampel, pic, tanggal_cpb, sampel_pertinggal)
  select p_project, r.brand, r.nama_produk, r.gramasi, r.no_batch, r.sediaan, r.kebutuhan, coalesce(r.cek_kemasan, 'BELUM'), r.status_desain_manual,
    r.file_kemasan, r.kemasan, r.kelompok_koding, coalesce(r.diserahkan_ke_koding, 'BELUM'), r.tanggal_diserahkan_koding, coalesce(r.koding_kemasan, 'BELUM'),
    r.tanggal_terima_koding, coalesce(r.diserahkan_ke_produksi, 'BELUM'), r.tanggal_diserahkan, r.status_sampel, r.tanggal_terima_produksi,
    coalesce(r.selesai, 'BELUM'), r.catatan, r.catatan_sampel, r.pic, r.tanggal_cpb, coalesce(r.sampel_pertinggal, 'BELUM DICEK')
  from jsonb_populate_recordset(null::public.items, coalesce(p_inserts, '[]'::jsonb)) r;
  get diagnostics n_ins = row_count;

  update public.items t set (
    nama_produk, gramasi, no_batch, sediaan, kebutuhan, cek_kemasan, file_kemasan, kemasan, kelompok_koding,
    diserahkan_ke_koding, tanggal_diserahkan_koding, koding_kemasan, tanggal_terima_koding, diserahkan_ke_produksi,
    tanggal_diserahkan, status_sampel, tanggal_terima_produksi, selesai, catatan, catatan_sampel, pic, tanggal_cpb, sampel_pertinggal
  ) = (
    select r.nama_produk, r.gramasi, r.no_batch, r.sediaan, r.kebutuhan, r.cek_kemasan, r.file_kemasan, r.kemasan, r.kelompok_koding,
      r.diserahkan_ke_koding, r.tanggal_diserahkan_koding, r.koding_kemasan, r.tanggal_terima_koding, r.diserahkan_ke_produksi,
      r.tanggal_diserahkan, r.status_sampel, r.tanggal_terima_produksi, r.selesai, r.catatan, r.catatan_sampel, r.pic, r.tanggal_cpb, r.sampel_pertinggal
    from jsonb_populate_record(t, u.value -> 'changes') r
  )
  from jsonb_array_elements(coalesce(p_updates, '[]'::jsonb)) u
  where t.id = (u.value ->> 'id')::uuid and t.project_id = p_project;
  get diagnostics n_upd = row_count;

  if n_upd <> jsonb_array_length(coalesce(p_updates, '[]'::jsonb)) then
    raise exception 'Sebagian item yang akan diperbarui tidak ditemukan di project ini; impor dibatalkan.';
  end if;

  return jsonb_build_object('ditambahkan', n_ins, 'diperbarui', n_upd);
end;
$$;

revoke execute on function public.delete_rows(text, uuid[], text, text, text) from public, anon;
revoke execute on function public.restore_deleted(uuid, boolean) from public, anon;
revoke execute on function public.import_items(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.delete_rows(text, uuid[], text, text, text) to authenticated, service_role;
grant execute on function public.restore_deleted(uuid, boolean) to authenticated, service_role;
grant execute on function public.import_items(uuid, jsonb, jsonb) to authenticated, service_role;

comment on table public.sample_missing is 'TIDAK DIPAKAI LAGI sejak Tahap 2: "Sampel Belum Ada" = items dengan sampel_pertinggal TIDAK ADA / BELUM DICEK.';
