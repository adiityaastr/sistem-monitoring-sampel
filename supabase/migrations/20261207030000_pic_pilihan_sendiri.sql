-- PIC dikelola sendiri sebagai pilihan dropdown (master_options kategori 'pic'),
-- tidak lagi diambil dari daftar anggota tim.
alter table public.master_options
  drop constraint master_options_kategori_check,
  add constraint master_options_kategori_check
    check (kategori in ('status', 'sediaan', 'kebutuhan', 'kemasan', 'status_sampel', 'pic'));
