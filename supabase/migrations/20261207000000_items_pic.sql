-- PIC (person in charge / penanggung jawab) tiap item sampel produk.
-- Diisi nama anggota tim (team_members.nama, atau email bila nama kosong).
-- Disimpan sebagai teks agar tetap terbaca walau anggota dihapus/diganti nama.
alter table public.items
  add column if not exists pic text;

comment on column public.items.pic is 'PIC (penanggung jawab) item: nama anggota tim';

create index if not exists items_pic_idx on public.items (lower(pic));
