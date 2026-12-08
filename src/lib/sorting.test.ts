import { describe, expect, it } from 'vitest';
import { derive } from './rules';
import { applySort, nextSort, sortRecords } from './sorting';
import type { Item } from './types';

let n = 0;
function item(p: Partial<Item>): Item {
  return {
    id: `i${++n}`,
    project_id: 'p',
    brand: 'EPI',
    nama_produk: 'PRODUK',
    gramasi: null,
    no_batch: null,
    sediaan: null,
    kebutuhan: 'BUAT BARU',
    cek_kemasan: 'SUDAH',
    status_desain_manual: null,
    file_kemasan: 'https://x',
    kemasan: null,
    kelompok_koding: null,
    diserahkan_ke_koding: 'BELUM',
    tanggal_diserahkan_koding: null,
    koding_kemasan: 'BELUM',
    tanggal_terima_koding: null,
    diserahkan_ke_produksi: 'BELUM',
    tanggal_diserahkan: null,
    status_sampel: null,
    tanggal_terima_produksi: null,
    selesai: 'BELUM',
    catatan: null,
    catatan_sampel: null,
    pic: null,
    tanggal_cpb: null,
    sampel_pertinggal: 'BELUM DICEK',
    created_at: '',
    ...p,
  } as Item;
}
const rows = (items: Item[]) => items.map((it) => ({ it, d: derive(it) }));
const names = (r: { it: Item }[]) => r.map((x) => x.it.nama_produk);

describe('applySort', () => {
  it('tanpa pengurutan, urutan tidak diubah', () => {
    const r = rows([item({ nama_produk: 'B' }), item({ nama_produk: 'A' })]);
    expect(applySort(r, null)).toBe(r);
  });

  it('nama produk A→Z dan Z→A', () => {
    const r = rows([item({ nama_produk: 'MADU' }), item({ nama_produk: 'BENODEM' }), item({ nama_produk: 'JATI CINA' })]);
    expect(names(applySort(r, { key: 'nama_produk', dir: 'asc' }))).toEqual(['BENODEM', 'JATI CINA', 'MADU']);
    expect(names(applySort(r, { key: 'nama_produk', dir: 'desc' }))).toEqual(['MADU', 'JATI CINA', 'BENODEM']);
  });

  it('tanggal batch diurutkan sebagai tanggal (DDMMYY), bukan teks', () => {
    const r = rows([
      item({ nama_produk: 'DES', no_batch: 'AAA 011225' }),
      item({ nama_produk: 'JAN', no_batch: 'AAA 150126' }),
      item({ nama_produk: 'MEI', no_batch: 'AAA 020526' }),
    ]);
    expect(names(applySort(r, { key: 'tanggal_batch', dir: 'asc' }))).toEqual(['DES', 'JAN', 'MEI']);
    expect(names(applySort(r, { key: 'tanggal_batch', dir: 'desc' }))).toEqual(['MEI', 'JAN', 'DES']);
  });

  it('kelompok koding urut angka (KODING 2 sebelum KODING 10); kosong selalu di bawah', () => {
    const r = rows([
      item({ nama_produk: 'K10', kelompok_koding: 'KODING 10' }),
      item({ nama_produk: 'KOSONG', kelompok_koding: null }),
      item({ nama_produk: 'K2', kelompok_koding: 'KODING 2' }),
    ]);
    expect(names(applySort(r, { key: 'kelompok_koding', dir: 'asc' }))).toEqual(['K2', 'K10', 'KOSONG']);
    expect(names(applySort(r, { key: 'kelompok_koding', dir: 'desc' }))).toEqual(['K10', 'K2', 'KOSONG']);
  });

  it('kolom tanggal ISO: terbaru dulu, kosong tetap di bawah', () => {
    const r = rows([
      item({ nama_produk: 'LAMA', tanggal_diserahkan_koding: '2026-01-05' }),
      item({ nama_produk: 'KOSONG' }),
      item({ nama_produk: 'BARU', tanggal_diserahkan_koding: '2026-11-30' }),
    ]);
    expect(names(applySort(r, { key: 'tanggal_diserahkan_koding', dir: 'desc' }))).toEqual(['BARU', 'LAMA', 'KOSONG']);
  });

  it('langkah berikutnya mengikuti urutan proses, bukan abjad', () => {
    const r = rows([
      item({ nama_produk: 'SELESAI', status_sampel: 'SAMPEL JADI' }),
      item({ nama_produk: 'SERAHKAN' }),
      item({ nama_produk: 'TUNGGU', diserahkan_ke_koding: 'SUDAH' }),
    ]);
    expect(names(applySort(r, { key: 'langkah', dir: 'asc' }))).toEqual(['SERAHKAN', 'TUNGGU', 'SELESAI']);
  });
});

describe('nextSort', () => {
  it('naik → turun → bawaan, dan kolom lain mulai dari naik', () => {
    const a = nextSort(null, 'gramasi');
    expect(a).toEqual({ key: 'gramasi', dir: 'asc' });
    const b = nextSort(a, 'gramasi');
    expect(b).toEqual({ key: 'gramasi', dir: 'desc' });
    expect(nextSort(b, 'gramasi')).toBeNull();
    expect(nextSort(b, 'no_batch')).toEqual({ key: 'no_batch', dir: 'asc' });
  });
});

describe('sortRecords', () => {
  const data = [
    { nama: 'B', batch: 'X 020526' },
    { nama: 'A', batch: null },
    { nama: 'C', batch: 'X 011225' },
  ];
  const valueOf = (r: (typeof data)[number], key: string) => (key === 'batch' ? r.batch : r.nama);
  const tiebreak = (a: (typeof data)[number], b: (typeof data)[number]) => a.nama.localeCompare(b.nama);

  it('tanpa pengurutan memakai urutan bawaan', () => {
    expect(sortRecords(data, null, valueOf, tiebreak).map((r) => r.nama)).toEqual(['A', 'B', 'C']);
  });

  it('turun, dengan nilai kosong tetap di bawah', () => {
    expect(sortRecords(data, { key: 'batch', dir: 'desc' }, valueOf, tiebreak).map((r) => r.nama)).toEqual(['B', 'C', 'A']);
    expect(sortRecords(data, { key: 'batch', dir: 'asc' }, valueOf, tiebreak).map((r) => r.nama)).toEqual(['C', 'B', 'A']);
  });
});
