import { describe, expect, it } from 'vitest';
import { globalSearch, matchFields, tokenize, type DeletedRecord } from './globalSearch';
import type { Item, Project } from './types';

const projects: Project[] = [
  { id: 'p13', brand: 'EPI', nama: 'SISIPAN 13', link_folder_desain: null, full_cetak: 'BELUM', project_selesai: 'BELUM' },
  { id: 'p14', brand: 'AZH', nama: 'SISIPAN 14', link_folder_desain: null, full_cetak: 'BELUM', project_selesai: 'SUDAH' },
];
const item = (p: Partial<Item>): Item =>
  ({ id: 'x', project_id: 'p14', brand: 'AZH', nama_produk: 'PRODUK', no_batch: null, selesai: 'BELUM', sampel_pertinggal: 'BELUM DICEK', ...p }) as Item;
const items: Item[] = [
  item({ id: 'gifix', nama_produk: 'GIFIX', no_batch: 'GFX 281026', gramasi: '180 g', pic: 'DIAN', tanggal_cpb: '2026-10-28', catatan: 'Ukurannya beda' }),
  item({ id: 'duma', nama_produk: 'DUMA', no_batch: 'DMA 290926', sampel_pertinggal: 'TIDAK ADA', kelompok_koding: 'KODING 2' }),
  item({ id: 'madu', project_id: 'p13', brand: 'EPI', nama_produk: 'MADU ANAK', no_batch: 'MHA 130426', selesai: 'SUDAH' }),
];
const deleted: DeletedRecord[] = [
  {
    id: 'd1', table_name: 'sample_missing', record_id: 's1', project_nama: null,
    data: { brand: 'AZH', nama_produk: 'GENSEHAT', no_batch: 'GNS 281026', selesai: 'BELUM' },
    deleted_by: 'admin@contoh.com', deleted_via: 'MCP', deleted_at: '2026-12-08T01:00:00Z',
  },
];
const data = { projects, items, samples: [], deleted };
const ids = (q: string, f = {}) => globalSearch(q, data, f).map((r) => `${r.kind}:${r.id}`);

describe('pencarian global', () => {
  it('tanggal DD/MM/YYYY juga dicari sebagai YYYY-MM-DD', () => {
    expect(tokenize('28/10/2026')).toEqual([['28/10/2026', '2026-10-28']]);
  });

  it('semua kata harus cocok, boleh di kolom berbeda', () => {
    expect(matchFields(tokenize('azh gifix'), [['Nama produk', 'GIFIX'], ['Project', 'AZH — SISIPAN 14']])).toEqual(['Project', 'Nama produk']);
    expect(matchFields(tokenize('epi gifix'), [['Nama produk', 'GIFIX'], ['Project', 'AZH — SISIPAN 14']])).toBeNull();
    expect(ids('azh gifix')).toEqual(['item:gifix']);
  });

  it('frasa cocok di mana saja; beberapa kata hanya di awal kata', () => {
    expect(ids('fix')).toEqual(['item:gifix']);
    // "12" bukan awal kata di batch mana pun, jadi "sisipan 12" tidak menemukan apa-apa
    expect(ids('sisipan 12')).toEqual([]);
  });

  it('mencari no batch, PIC, tanggal CPB, catatan, dan kelompok koding', () => {
    expect(ids('gfx 281026')).toEqual(['item:gifix']);
    expect(ids('dian')).toEqual(['item:gifix']);
    expect(ids('28/10/2026')).toEqual(['item:gifix']);
    expect(ids('ukuran')).toEqual(['item:gifix']);
    expect(ids('koding 2')).toEqual(['item:duma']);
  });

  it('menunjukkan lokasi data dan mencakup project yang sudah selesai', () => {
    const [r] = globalSearch('gifix', data);
    expect(r.lokasi).toBe('AZH — SISIPAN 14');
    expect(r.cocokDi).toContain('Nama produk');
    expect(ids('sisipan 14')).toEqual(['project:p14', 'item:duma', 'item:gifix']);
  });

  it('menemukan data terhapus, dan bisa dikecualikan', () => {
    expect(ids('281026')).toEqual(['item:gifix', 'terhapus:d1']);
    expect(ids('281026', { sertakanTerhapus: false })).toEqual(['item:gifix']);
  });

  it('filter brand, sampel pertinggal, dan selesai', () => {
    expect(ids('a', { brand: 'EPI' })).toEqual(['project:p13', 'item:madu']);
    expect(ids('a', { sampelPertinggal: 'TIDAK ADA' })).toEqual(['item:duma']);
    expect(ids('madu', { selesai: 'belum' })).toEqual([]);
  });
});
