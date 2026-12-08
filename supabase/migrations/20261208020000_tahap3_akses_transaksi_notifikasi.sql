-- =====================================================================
-- Tahap 3 rencana pengembangan (docs/rencana-pengembangan.md)
-- 1. Hak akses per anggota: brand yang boleh dikelola + izin impor, hapus,
--    pulihkan, rollback. Ditegakkan oleh RLS (admin selalu boleh semua).
--    Bawaan: kedua brand, semua izin kecuali rollback → tidak ada akses yang hilang.
-- 2. Transaksi: setiap operasi massal tercatat (public.transactions) dan setiap
--    perubahan di audit_log/deleted_records diberi transaction_id. Rollback lewat
--    rollback_transaction() dengan pratinjau & deteksi konflik.
-- 3. Notifikasi: member_prefs (kapan terakhir membaca notifikasi) + projects.tenggat.
-- Jalankan di SQL Editor (berisi DROP POLICY/FUNCTION untuk mengganti yang lama).
-- =====================================================================

-- ------------------------------------------------------------- 1. hak akses
alter table public.team_members
  add column if not exists brands text[] not null default array['EPI', 'AZH'],
  add column if not exists boleh_impor boolean not null default true,
  add column if not exists boleh_hapus boolean not null default true,
  add column if not exists boleh_pulihkan boolean not null default true,
  add column if not exists boleh_rollback boolean not null default false;

alter table public.team_members drop constraint if exists team_members_brands_check;
alter table public.team_members add constraint team_members_brands_check
  check (brands <@ array['EPI', 'AZH'] and cardinality(brands) >= 1);

comment on column public.team_members.brands is 'Brand yang boleh dilihat & dikelola anggota (admin selalu semua)';

-- Panggilan dari server (service role / SQL Editor) tidak dibatasi izin anggota.
create or replace function public.is_service()
returns boolean language sql stable security definer set search_path = public
as $$ select auth.jwt() is null or coalesce(auth.jwt() ->> 'role', '') = 'service_role' $$;

create or replace function public.current_member()
returns public.team_members language sql stable security definer set search_path = public
as $$
  select * from public.team_members
  where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and aktif
  limit 1
$$;

create or replace function public.member_brands()
returns text[] language sql stable security definer set search_path = public
as $$
  select case when m.role = 'admin' then array['EPI', 'AZH'] else m.brands end
  from public.current_member() m where m.id is not null
$$;

create or replace function public.can_brand(p_brand text)
returns boolean language sql stable security definer set search_path = public
as $$ select public.is_service() or coalesce(p_brand = any (public.member_brands()), false) $$;

create or replace function public.member_can(p_izin text)
returns boolean language sql stable security definer set search_path = public
as $$
  select public.is_service() or coalesce((
    select case
      when m.role = 'admin' then true
      when p_izin = 'impor' then m.boleh_impor
      when p_izin = 'hapus' then m.boleh_hapus
      when p_izin = 'pulihkan' then m.boleh_pulihkan
      when p_izin = 'rollback' then m.boleh_rollback
      else false end
    from public.current_member() m where m.id is not null), false)
$$;

revoke execute on function public.is_service(), public.current_member(), public.member_brands(), public.can_brand(text), public.member_can(text) from public, anon;
grant execute on function public.is_service(), public.current_member(), public.member_brands(), public.can_brand(text), public.member_can(text) to authenticated, service_role;

-- RLS per brand (menggantikan "semua anggota boleh semua")
drop policy if exists projects_member_all on public.projects;
drop policy if exists projects_brand_select on public.projects;
drop policy if exists projects_brand_insert on public.projects;
drop policy if exists projects_brand_update on public.projects;
drop policy if exists projects_brand_delete on public.projects;
create policy projects_brand_select on public.projects for select to authenticated using (public.is_member() and public.can_brand(brand));
create policy projects_brand_insert on public.projects for insert to authenticated with check (public.is_member() and public.can_brand(brand));
create policy projects_brand_update on public.projects for update to authenticated using (public.is_member() and public.can_brand(brand)) with check (public.is_member() and public.can_brand(brand));
create policy projects_brand_delete on public.projects for delete to authenticated using (public.is_member() and public.can_brand(brand) and public.member_can('hapus'));

drop policy if exists items_member_all on public.items;
drop policy if exists items_brand_select on public.items;
drop policy if exists items_brand_insert on public.items;
drop policy if exists items_brand_update on public.items;
drop policy if exists items_brand_delete on public.items;
create policy items_brand_select on public.items for select to authenticated using (public.is_member() and public.can_brand(brand));
create policy items_brand_insert on public.items for insert to authenticated with check (public.is_member() and public.can_brand(brand));
create policy items_brand_update on public.items for update to authenticated using (public.is_member() and public.can_brand(brand)) with check (public.is_member() and public.can_brand(brand));
create policy items_brand_delete on public.items for delete to authenticated using (public.is_member() and public.can_brand(brand) and public.member_can('hapus'));

drop policy if exists products_member_select on public.products;
drop policy if exists products_member_insert on public.products;
drop policy if exists products_member_update on public.products;
create policy products_member_select on public.products for select to authenticated using (public.is_member() and public.can_brand(brand));
create policy products_member_insert on public.products for insert to authenticated with check (public.is_member() and public.can_brand(brand));
create policy products_member_update on public.products for update to authenticated using (public.is_member() and public.can_brand(brand)) with check (public.is_member() and public.can_brand(brand));

-- ------------------------------------------------------------- 2. transaksi
create table if not exists public.transactions (
  id              uuid primary key default gen_random_uuid(),
  -- IMPOR, UBAH_MASSAL, HAPUS, PULIHKAN, KELOMPOK_KODING, ROLLBACK
  jenis           text not null,
  label           text not null,
  brand           text,
  project_id      uuid,
  source          text,
  created_by      text,
  created_at      timestamptz not null default now(),
  jumlah          integer not null default 0,
  status          text not null default 'BERHASIL' check (status in ('BERHASIL', 'DIBATALKAN')),
  rollback_of     uuid references public.transactions(id),
  rolled_back_at  timestamptz,
  rolled_back_by  text,
  rolled_back_tx  uuid
);
create index if not exists transactions_created_idx on public.transactions (created_at desc);
create index if not exists transactions_project_idx on public.transactions (project_id, created_at desc);

alter table public.transactions enable row level security;
drop policy if exists transactions_member_select on public.transactions;
create policy transactions_member_select on public.transactions for select to authenticated
  using (public.is_member() and (brand is null or public.can_brand(brand)));
revoke all on public.transactions from anon;

alter table public.audit_log
  add column if not exists transaction_id uuid,
  add column if not exists brand text;
create index if not exists audit_log_tx_idx on public.audit_log (transaction_id, id);

alter table public.deleted_records add column if not exists transaction_id uuid;
create index if not exists deleted_records_tx_idx on public.deleted_records (transaction_id);

drop policy if exists audit_log_member_select on public.audit_log;
create policy audit_log_member_select on public.audit_log for select to authenticated
  using (public.is_member() and (brand is null or public.can_brand(brand)));

drop policy if exists deleted_records_select on public.deleted_records;
create policy deleted_records_select on public.deleted_records for select to authenticated
  using (public.is_member() and (data ->> 'brand' is null or public.can_brand(data ->> 'brand')));

-- Mulai transaksi: catat, lalu tandai semua perubahan berikutnya (sampai akhir panggilan) dengan id-nya.
create or replace function public.begin_tx(p_jenis text, p_label text, p_brand text, p_project uuid, p_source text, p_by text)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v uuid;
  who text := coalesce(nullif(p_by, ''), auth.jwt() ->> 'email', 'sistem');
begin
  insert into public.transactions (jenis, label, brand, project_id, source, created_by)
  values (p_jenis, p_label, p_brand, p_project, coalesce(nullif(p_source, ''), 'WEB'), who)
  returning id into v;
  perform set_config('app.tx_id', v::text, true);
  perform set_config('app.source', coalesce(nullif(p_source, ''), 'WEB'), true);
  perform set_config('app.deleted_by', who, true);
  return v;
end;
$$;

create or replace function public.finish_tx(p_tx uuid)
returns integer language plpgsql security definer set search_path = public
as $$
declare n integer;
begin
  update public.transactions set jumlah = (select count(*) from public.audit_log where transaction_id = p_tx)
  where id = p_tx returning jumlah into n;
  perform set_config('app.tx_id', '', true);
  return coalesce(n, 0);
end;
$$;

revoke execute on function public.begin_tx(text, text, text, uuid, text, text), public.finish_tx(uuid) from public, anon;
grant execute on function public.begin_tx(text, text, text, uuid, text, text), public.finish_tx(uuid) to authenticated, service_role;

-- audit_row: + transaction_id + brand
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
      return null;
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

  insert into public.audit_log (table_name, record_id, project_id, action, changes, changed_by, source, transaction_id, brand)
  values (
    tg_table_name,
    (cur ->> 'id')::uuid,
    case when tg_table_name = 'projects' then (cur ->> 'id')::uuid else (cur ->> 'project_id')::uuid end,
    tg_op, diff, who, src,
    nullif(current_setting('app.tx_id', true), '')::uuid,
    cur ->> 'brand');
  return null;
end;
$$;

-- archive: + transaction_id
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
    perform set_config('app.deleting_project_label', plabel, true);
  elsif tg_table_name = 'items' then
    pid := old.project_id;
    select p.brand || ' — ' || p.nama into plabel from public.projects p where p.id = old.project_id;
    plabel := coalesce(plabel, nullif(current_setting('app.deleting_project_label', true), ''));
  end if;

  insert into public.deleted_records (table_name, record_id, project_id, project_nama, data, deleted_by, deleted_via, alasan, transaction_id)
  values (
    tg_table_name, old.id, pid, plabel, to_jsonb(old),
    coalesce(nullif(current_setting('app.deleted_by', true), ''), auth.jwt() ->> 'email', 'sistem'),
    coalesce(nullif(current_setting('app.deleted_via', true), ''), 'WEB'),
    nullif(current_setting('app.delete_reason', true), ''),
    nullif(current_setting('app.tx_id', true), '')::uuid);
  return old;
end;
$$;

-- Kolom item yang boleh diubah lewat fungsi massal
-- (dipakai apply_item_changes & import_items)

-- Ubah banyak item sekaligus dalam satu transaksi tercatat.
-- p_changes: [{"id": uuid, "changes": {kolom: nilai}}]. SECURITY INVOKER (RLS berlaku).
create or replace function public.apply_item_changes(p_changes jsonb, p_jenis text default 'UBAH_MASSAL', p_label text default null, p_via text default 'WEB', p_by text default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  tx uuid;
  n integer;
  total integer := jsonb_array_length(coalesce(p_changes, '[]'::jsonb));
  v_brand text;
  v_project uuid;
  v_nb integer;
  v_np integer;
begin
  if total = 0 then
    return jsonb_build_object('diubah', 0, 'transaction_id', null);
  end if;
  select min(i.brand), count(distinct i.brand), min(i.project_id::text)::uuid, count(distinct i.project_id)
    into v_brand, v_nb, v_project, v_np
  from public.items i where i.id in (select (e ->> 'id')::uuid from jsonb_array_elements(p_changes) e);

  tx := public.begin_tx(coalesce(nullif(p_jenis, ''), 'UBAH_MASSAL'),
    coalesce(nullif(p_label, ''), format('Ubah %s item', total)),
    case when v_nb = 1 then v_brand end, case when v_np = 1 then v_project end,
    coalesce(nullif(p_via, ''), 'WEB'), p_by);

  update public.items t set (
    nama_produk, gramasi, no_batch, sediaan, kebutuhan, cek_kemasan, status_desain_manual, file_kemasan, kemasan, kelompok_koding,
    diserahkan_ke_koding, tanggal_diserahkan_koding, koding_kemasan, tanggal_terima_koding, diserahkan_ke_produksi,
    tanggal_diserahkan, status_sampel, tanggal_terima_produksi, selesai, catatan, catatan_sampel, pic, tanggal_cpb, sampel_pertinggal, updated_by
  ) = (
    select r.nama_produk, r.gramasi, r.no_batch, r.sediaan, r.kebutuhan, r.cek_kemasan, r.status_desain_manual, r.file_kemasan, r.kemasan, r.kelompok_koding,
      r.diserahkan_ke_koding, r.tanggal_diserahkan_koding, r.koding_kemasan, r.tanggal_terima_koding, r.diserahkan_ke_produksi,
      r.tanggal_diserahkan, r.status_sampel, r.tanggal_terima_produksi, r.selesai, r.catatan, r.catatan_sampel, r.pic, r.tanggal_cpb, r.sampel_pertinggal,
      coalesce(nullif(p_by, ''), r.updated_by)
    from jsonb_populate_record(t, u.value -> 'changes') r
  )
  from jsonb_array_elements(p_changes) u
  where t.id = (u.value ->> 'id')::uuid;
  get diagnostics n = row_count;

  if n <> total then
    raise exception 'Sebagian item tidak ditemukan atau tidak boleh Anda ubah (% dari %). Tidak ada yang disimpan.', n, total;
  end if;
  return jsonb_build_object('diubah', n, 'perubahan', public.finish_tx(tx), 'transaction_id', tx);
end;
$$;

-- import_items: + transaksi, izin impor, dan pencatat (p_by) untuk MCP
drop function if exists public.import_items(uuid, jsonb, jsonb);
create or replace function public.import_items(p_project uuid, p_inserts jsonb default '[]', p_updates jsonb default '[]', p_label text default null, p_via text default 'WEB', p_by text default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  n_ins integer := 0;
  n_upd integer := 0;
  tx uuid;
  p public.projects;
  src text := case when coalesce(nullif(p_via, ''), 'WEB') = 'WEB' then 'IMPOR' else p_via end;
begin
  if not public.member_can('impor') then
    raise exception 'Anda tidak punya izin impor / tambah massal.' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.projects where id = p_project;
  if not found then
    raise exception 'Project tujuan tidak ditemukan atau tidak boleh Anda akses.';
  end if;
  tx := public.begin_tx('IMPOR',
    coalesce(nullif(p_label, ''), format('Impor ke %s — %s: %s baru, %s pembaruan', p.brand, p.nama,
      jsonb_array_length(coalesce(p_inserts, '[]'::jsonb)), jsonb_array_length(coalesce(p_updates, '[]'::jsonb)))),
    p.brand, p.id, src, p_by);

  insert into public.items (
    project_id, brand, nama_produk, gramasi, no_batch, sediaan, kebutuhan, cek_kemasan, status_desain_manual,
    file_kemasan, kemasan, kelompok_koding, diserahkan_ke_koding, tanggal_diserahkan_koding, koding_kemasan,
    tanggal_terima_koding, diserahkan_ke_produksi, tanggal_diserahkan, status_sampel, tanggal_terima_produksi,
    selesai, catatan, catatan_sampel, pic, tanggal_cpb, sampel_pertinggal, updated_by)
  select p_project, r.brand, r.nama_produk, r.gramasi, r.no_batch, r.sediaan, r.kebutuhan, coalesce(r.cek_kemasan, 'BELUM'), r.status_desain_manual,
    r.file_kemasan, r.kemasan, r.kelompok_koding, coalesce(r.diserahkan_ke_koding, 'BELUM'), r.tanggal_diserahkan_koding, coalesce(r.koding_kemasan, 'BELUM'),
    r.tanggal_terima_koding, coalesce(r.diserahkan_ke_produksi, 'BELUM'), r.tanggal_diserahkan, r.status_sampel, r.tanggal_terima_produksi,
    coalesce(r.selesai, 'BELUM'), r.catatan, r.catatan_sampel, r.pic, r.tanggal_cpb, coalesce(r.sampel_pertinggal, 'BELUM DICEK'),
    coalesce(nullif(p_by, ''), r.updated_by)
  from jsonb_populate_recordset(null::public.items, coalesce(p_inserts, '[]'::jsonb)) r;
  get diagnostics n_ins = row_count;

  update public.items t set (
    nama_produk, gramasi, no_batch, sediaan, kebutuhan, cek_kemasan, file_kemasan, kemasan, kelompok_koding,
    diserahkan_ke_koding, tanggal_diserahkan_koding, koding_kemasan, tanggal_terima_koding, diserahkan_ke_produksi,
    tanggal_diserahkan, status_sampel, tanggal_terima_produksi, selesai, catatan, catatan_sampel, pic, tanggal_cpb, sampel_pertinggal, updated_by
  ) = (
    select r.nama_produk, r.gramasi, r.no_batch, r.sediaan, r.kebutuhan, r.cek_kemasan, r.file_kemasan, r.kemasan, r.kelompok_koding,
      r.diserahkan_ke_koding, r.tanggal_diserahkan_koding, r.koding_kemasan, r.tanggal_terima_koding, r.diserahkan_ke_produksi,
      r.tanggal_diserahkan, r.status_sampel, r.tanggal_terima_produksi, r.selesai, r.catatan, r.catatan_sampel, r.pic, r.tanggal_cpb, r.sampel_pertinggal,
      coalesce(nullif(p_by, ''), r.updated_by)
    from jsonb_populate_record(t, u.value -> 'changes') r
  )
  from jsonb_array_elements(coalesce(p_updates, '[]'::jsonb)) u
  where t.id = (u.value ->> 'id')::uuid and t.project_id = p_project;
  get diagnostics n_upd = row_count;

  if n_upd <> jsonb_array_length(coalesce(p_updates, '[]'::jsonb)) then
    raise exception 'Sebagian item yang akan diperbarui tidak ditemukan di project ini; impor dibatalkan.';
  end if;

  return jsonb_build_object('ditambahkan', n_ins, 'diperbarui', n_upd, 'perubahan', public.finish_tx(tx), 'transaction_id', tx);
end;
$$;

-- delete_rows: + transaksi + izin hapus
create or replace function public.delete_rows(p_table text, p_ids uuid[], p_alasan text, p_via text default 'WEB', p_by text default null)
returns integer
language plpgsql
set search_path = public
as $$
declare
  n integer;
  tx uuid;
  v_brand text;
  v_nb integer;
  v_project uuid;
  tlabel text := case p_table when 'items' then 'item' when 'projects' then 'project' when 'products' then 'produk' else 'sampel' end;
begin
  if p_table not in ('items', 'projects', 'products', 'sample_missing') then
    raise exception 'Tabel % tidak bisa dihapus lewat fungsi ini.', p_table;
  end if;
  if coalesce(btrim(p_alasan), '') = '' then
    raise exception 'Alasan penghapusan wajib diisi.' using errcode = 'check_violation';
  end if;
  if not public.member_can('hapus') then
    raise exception 'Anda tidak punya izin menghapus data.' using errcode = 'insufficient_privilege';
  end if;
  execute format('select min(brand), count(distinct brand) from public.%I where id = any($1)', p_table) into v_brand, v_nb using p_ids;
  if p_table = 'projects' and coalesce(array_length(p_ids, 1), 0) = 1 then
    v_project := p_ids[1];
  elsif p_table = 'items' then
    select case when count(distinct project_id) = 1 then min(project_id::text)::uuid end into v_project from public.items where id = any(p_ids);
  end if;

  tx := public.begin_tx('HAPUS', format('Hapus %s %s: %s', coalesce(array_length(p_ids, 1), 0), tlabel, btrim(p_alasan)),
    case when v_nb = 1 then v_brand end, v_project, coalesce(nullif(p_via, ''), 'WEB'), p_by);
  perform set_config('app.delete_reason', btrim(p_alasan), true);
  perform set_config('app.deleted_via', coalesce(nullif(p_via, ''), 'WEB'), true);
  execute format('delete from public.%I where id = any($1)', p_table) using p_ids;
  get diagnostics n = row_count;
  perform public.finish_tx(tx);
  return n;
end;
$$;

-- Pulihkan satu baris arsip (dipakai restore_deleted & rollback). Tidak membuat transaksi sendiri.
create or replace function public.restore_archive_row(p_id uuid, p_with_items boolean)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.deleted_records;
  who text := coalesce(nullif(current_setting('app.deleted_by', true), ''), auth.jwt() ->> 'email', 'sistem');
  base jsonb := jsonb_build_object('created_at', now(), 'updated_at', now(), 'updated_by', who || ' (pulihkan)');
  child record;
  n_items integer := 0;
begin
  select * into rec from public.deleted_records where id = p_id for update;
  if not found then
    raise exception 'Arsip tidak ditemukan.';
  end if;
  if rec.restored_at is not null then
    raise exception 'Data ini sudah dipulihkan pada %.', to_char(rec.restored_at at time zone 'Asia/Jakarta', 'DD/MM/YYYY HH24:MI');
  end if;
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
          n_items := n_items + public.restore_archive_row(child.id, false) + 1;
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
  return n_items;
end;
$$;

-- restore_deleted: + transaksi + izin pulihkan & brand + pencatat (p_by) untuk MCP/API
drop function if exists public.restore_deleted(uuid, boolean);
create or replace function public.restore_deleted(p_id uuid, p_with_items boolean default true, p_by text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.deleted_records;
  tx uuid;
  n_items integer;
begin
  select * into rec from public.deleted_records where id = p_id;
  if not found then
    raise exception 'Arsip tidak ditemukan.';
  end if;
  if not public.is_service() and not (public.is_member() and public.member_can('pulihkan') and (rec.data ->> 'brand' is null or public.can_brand(rec.data ->> 'brand'))) then
    raise exception 'Anda tidak punya izin memulihkan data ini.' using errcode = 'insufficient_privilege';
  end if;
  tx := public.begin_tx('PULIHKAN',
    format('Pulihkan %s: %s', case rec.table_name when 'items' then 'item' when 'projects' then 'project' when 'products' then 'produk' else 'sampel' end,
      coalesce(rec.data ->> 'nama_produk', rec.data ->> 'nama', '?') || coalesce(' ' || (rec.data ->> 'no_batch'), '')),
    rec.data ->> 'brand', coalesce(rec.project_id, (rec.data ->> 'project_id')::uuid), 'PULIHKAN', p_by);
  n_items := public.restore_archive_row(p_id, p_with_items);
  perform public.finish_tx(tx);
  return jsonb_build_object('tabel', rec.table_name, 'record_id', rec.record_id, 'item_ikut_dipulihkan', n_items, 'transaction_id', tx);
end;
$$;

-- Rollback satu transaksi. p_simpan=false → hanya pratinjau.
-- Perubahan yang sudah diubah lagi setelahnya = konflik, dilewati (tidak ditimpa).
create or replace function public.rollback_transaction(p_tx uuid, p_simpan boolean default false, p_by text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.transactions;
  a record;
  arch public.deleted_records;
  cur jsonb;
  k text;
  patch jsonb;
  cols text;
  rcols text;
  rencana jsonb := '[]'::jsonb;
  konflik jsonb := '[]'::jsonb;
  newtx uuid;
  who text := coalesce(nullif(p_by, ''), auth.jwt() ->> 'email', 'sistem');
  nama text;
begin
  select * into t from public.transactions where id = p_tx for update;
  if not found then
    raise exception 'Transaksi tidak ditemukan.';
  end if;
  if not public.is_service() and not (public.is_member() and public.member_can('rollback') and (t.brand is null or public.can_brand(t.brand))) then
    raise exception 'Anda tidak punya izin rollback untuk transaksi ini.' using errcode = 'insufficient_privilege';
  end if;
  if t.status <> 'BERHASIL' then
    raise exception 'Transaksi ini sudah di-rollback.';
  end if;
  if t.jenis = 'ROLLBACK' then
    raise exception 'Transaksi rollback tidak bisa di-rollback lagi.';
  end if;

  if p_simpan then
    newtx := public.begin_tx('ROLLBACK', 'Rollback: ' || t.label, t.brand, t.project_id, 'ROLLBACK', who);
    update public.transactions set rollback_of = p_tx where id = newtx;
  end if;

  -- 1) data yang dihapus → dipulihkan (project dulu, lalu item)
  for a in select * from public.audit_log where transaction_id = p_tx and action = 'DELETE' order by (table_name <> 'projects'), id loop
    select * into arch from public.deleted_records
      where record_id = a.record_id and transaction_id = p_tx and restored_at is null order by deleted_at desc limit 1;
    if not found then
      continue; -- sudah dipulihkan (mis. bersama project-nya)
    end if;
    nama := coalesce(arch.data ->> 'nama_produk', arch.data ->> 'nama', '?') || coalesce(' ' || (arch.data ->> 'no_batch'), '');
    rencana := rencana || jsonb_build_object('aksi', 'PULIHKAN', 'tabel', a.table_name, 'record_id', a.record_id, 'nama', nama);
    if p_simpan then
      begin
        perform public.restore_archive_row(arch.id, false);
      exception when others then
        konflik := konflik || jsonb_build_object('tabel', a.table_name, 'record_id', a.record_id, 'nama', nama, 'alasan', sqlerrm);
      end;
    end if;
  end loop;

  -- 2) perubahan nilai → dikembalikan ke nilai lama (terbaru dulu)
  for a in select * from public.audit_log where transaction_id = p_tx and action = 'UPDATE' order by id desc loop
    execute format('select to_jsonb(x) from public.%I x where id = $1', a.table_name) into cur using a.record_id;
    if cur is null then
      konflik := konflik || jsonb_build_object('tabel', a.table_name, 'record_id', a.record_id, 'alasan', 'Data sudah tidak ada (dihapus setelah transaksi ini).');
      continue;
    end if;
    nama := coalesce(cur ->> 'nama_produk', cur ->> 'nama', '?') || coalesce(' ' || (cur ->> 'no_batch'), '');
    patch := '{}'::jsonb;
    for k in select jsonb_object_keys(a.changes) loop
      if (cur -> k) is not distinct from (a.changes -> k -> 1) then
        patch := patch || jsonb_build_object(k, a.changes -> k -> 0);
      else
        konflik := konflik || jsonb_build_object('tabel', a.table_name, 'record_id', a.record_id, 'nama', nama, 'kolom', k,
          'sekarang', cur -> k, 'nilai_transaksi', a.changes -> k -> 1, 'alasan', 'Sudah diubah lagi setelah transaksi ini; tidak ditimpa.');
      end if;
    end loop;
    if patch <> '{}'::jsonb then
      rencana := rencana || jsonb_build_object('aksi', 'KEMBALIKAN', 'tabel', a.table_name, 'record_id', a.record_id, 'nama', nama,
        'kolom', (select jsonb_object_agg(key, jsonb_build_object('sekarang', cur -> key, 'menjadi', value)) from jsonb_each(patch)));
      if p_simpan then
        select string_agg(quote_ident(key), ', '), string_agg('r.' || quote_ident(key), ', ') into cols, rcols from jsonb_object_keys(patch) key;
        execute format('update public.%I x set (%s, updated_by) = (select %s, $3 from jsonb_populate_record(x, $1) r) where x.id = $2', a.table_name, cols, rcols)
          using patch, a.record_id, who || ' (rollback)';
      end if;
    end if;
  end loop;

  -- 3) data yang ditambahkan → dihapus (diarsipkan), kecuali sudah diubah transaksi lain setelahnya
  for a in select * from public.audit_log where transaction_id = p_tx and action = 'INSERT' order by id desc loop
    execute format('select to_jsonb(x) from public.%I x where id = $1', a.table_name) into cur using a.record_id;
    if cur is null then
      continue;
    end if;
    nama := coalesce(cur ->> 'nama_produk', cur ->> 'nama', '?') || coalesce(' ' || (cur ->> 'no_batch'), '');
    if exists (select 1 from public.audit_log b where b.record_id = a.record_id and b.id > a.id and b.transaction_id is distinct from p_tx) then
      konflik := konflik || jsonb_build_object('tabel', a.table_name, 'record_id', a.record_id, 'nama', nama,
        'alasan', 'Sudah diubah setelah ditambahkan; tidak dihapus otomatis.');
      continue;
    end if;
    rencana := rencana || jsonb_build_object('aksi', 'HAPUS', 'tabel', a.table_name, 'record_id', a.record_id, 'nama', nama);
    if p_simpan then
      perform set_config('app.delete_reason', 'Rollback transaksi: ' || t.label, true);
      perform set_config('app.deleted_via', 'ROLLBACK', true);
      execute format('delete from public.%I where id = $1', a.table_name) using a.record_id;
    end if;
  end loop;

  if p_simpan then
    perform public.finish_tx(newtx);
    update public.transactions set status = 'DIBATALKAN', rolled_back_at = now(), rolled_back_by = who, rolled_back_tx = newtx where id = p_tx;
  end if;

  return jsonb_build_object('transaksi', t.label, 'disimpan', p_simpan, 'rencana', rencana, 'konflik', konflik, 'rollback_transaction_id', newtx);
end;
$$;

revoke execute on function public.apply_item_changes(jsonb, text, text, text, text) from public, anon;
revoke execute on function public.import_items(uuid, jsonb, jsonb, text, text, text) from public, anon;
revoke execute on function public.restore_archive_row(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.rollback_transaction(uuid, boolean, text) from public, anon;
revoke execute on function public.restore_deleted(uuid, boolean, text) from public, anon;
grant execute on function public.apply_item_changes(jsonb, text, text, text, text) to authenticated, service_role;
grant execute on function public.import_items(uuid, jsonb, jsonb, text, text, text) to authenticated, service_role;
grant execute on function public.restore_archive_row(uuid, boolean) to service_role;
grant execute on function public.rollback_transaction(uuid, boolean, text) to authenticated, service_role;
grant execute on function public.restore_deleted(uuid, boolean, text) to authenticated, service_role;

-- ------------------------------------------------------------- 3. notifikasi
alter table public.projects add column if not exists tenggat date;
comment on column public.projects.tenggat is 'Tenggat waktu project (untuk notifikasi mendekati tenggat)';

create table if not exists public.member_prefs (
  email          text primary key,
  notif_seen_at  timestamptz,
  notif_muted    text[] not null default '{}',
  updated_at     timestamptz not null default now()
);
alter table public.member_prefs enable row level security;
drop policy if exists member_prefs_own on public.member_prefs;
create policy member_prefs_own on public.member_prefs for all to authenticated
  using (public.is_member() and lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  with check (public.is_member() and lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));
revoke all on public.member_prefs from anon;
