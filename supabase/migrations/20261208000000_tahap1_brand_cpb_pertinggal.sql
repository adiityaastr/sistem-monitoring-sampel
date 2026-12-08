-- =====================================================================
-- Tahap 1 rencana pengembangan (docs/rencana-pengembangan.md)
-- 1. Satu project = satu brand (projects.brand), nama unik per brand.
--    Brand item wajib sama dengan brand project (dijaga trigger), dan brand
--    project tidak bisa diganti setelah berisi item.
-- 2. Tanggal CPB sebagai kolom resmi (items.tanggal_cpb).
-- 3. Status sampel pertinggal (items.sampel_pertinggal), terpisah dari
--    status produksi sampel: BELUM DICEK / ADA / TIDAK ADA / TIDAK BERLAKU.
-- =====================================================================

-- ------------------------------------------------------------- brand project
alter table public.projects add column if not exists brand text;

-- Isi dari item yang ada. Project berisi dua brand harus dipisah dulu.
do $$
declare
  campuran text;
begin
  select string_agg(p.nama, ', ') into campuran
  from public.projects p
  where (select count(distinct i.brand) from public.items i where i.project_id = p.id) > 1;
  if campuran is not null then
    raise exception 'Project berisi dua brand, pisahkan dulu: %', campuran;
  end if;

  update public.projects p
     set brand = (select min(i.brand) from public.items i where i.project_id = p.id)
   where p.brand is null;

  -- project kosong tanpa item: bawaan EPI (bisa diganti selama masih kosong)
  update public.projects set brand = 'EPI' where brand is null;
end;
$$;

alter table public.projects alter column brand set not null;
alter table public.projects drop constraint if exists projects_brand_check;
alter table public.projects add constraint projects_brand_check check (brand in ('EPI', 'AZH'));

-- nama project unik per brand (AZH — SISIPAN 14 dan EPI — SISIPAN 14 boleh ada bersamaan)
alter table public.projects drop constraint if exists projects_nama_key;
create unique index if not exists projects_brand_nama_uniq on public.projects (brand, nama);

comment on column public.projects.brand is 'Brand project (EPI/AZH). Semua item di project ini wajib brand yang sama.';

-- Brand item: kosong = ikut brand project; berbeda = ditolak.
create or replace function public.enforce_item_brand()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  pbrand text;
begin
  select brand into pbrand from public.projects where id = new.project_id;
  if pbrand is null then
    return new; -- foreign key yang akan menolak project yang tidak ada
  end if;
  if new.brand is null then
    new.brand := pbrand;
  elsif new.brand <> pbrand then
    raise exception 'Brand item (%) berbeda dengan brand project (%). Satu project hanya untuk satu brand.', new.brand, pbrand
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_items_brand on public.items;
create trigger trg_items_brand before insert or update of brand, project_id on public.items
  for each row execute function public.enforce_item_brand();

-- Brand project terkunci setelah project berisi item.
create or replace function public.lock_project_brand()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.brand is distinct from old.brand and exists (select 1 from public.items where project_id = old.id) then
    raise exception 'Brand project tidak bisa diganti karena project sudah berisi item.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_projects_lock_brand on public.projects;
create trigger trg_projects_lock_brand before update of brand on public.projects
  for each row execute function public.lock_project_brand();

-- ------------------------------------------------------------- tanggal CPB
alter table public.items add column if not exists tanggal_cpb date;
comment on column public.items.tanggal_cpb is 'Tanggal CPB (catatan pengolahan batch)';

-- ------------------------------------------------------------- sampel pertinggal
alter table public.items add column if not exists sampel_pertinggal text not null default 'BELUM DICEK';
alter table public.items drop constraint if exists items_sampel_pertinggal_check;
alter table public.items add constraint items_sampel_pertinggal_check
  check (sampel_pertinggal in ('BELUM DICEK', 'ADA', 'TIDAK ADA', 'TIDAK BERLAKU'));
comment on column public.items.sampel_pertinggal is 'Status sampel pertinggal (terpisah dari status produksi sampel)';

-- pencarian duplikat lintas project: brand + no batch
create index if not exists items_brand_batch_idx on public.items (brand, upper(regexp_replace(btrim(no_batch), '\s+', ' ', 'g')));
