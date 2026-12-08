import { describe, expect, it } from 'vitest';
import { batchKey, describeMatch, findBatchMatches, projectLabel } from './project';

const projects = [
  { id: 'p13', brand: 'EPI' as const, nama: 'SISIPAN 13' },
  { id: 'p14', brand: 'AZH' as const, nama: 'SISIPAN 14' },
  { id: 'p15', brand: 'AZH' as const, nama: 'SISIPAN 15' },
];
const items = [
  { id: 'a', project_id: 'p14', brand: 'AZH' as const, nama_produk: 'GIFIX', no_batch: 'GFX 281026' },
  { id: 'b', project_id: 'p13', brand: 'EPI' as const, nama_produk: 'MADU', no_batch: 'GFX 281026' },
  { id: 'c', project_id: 'p15', brand: 'AZH' as const, nama_produk: 'DUMA', no_batch: null },
];

describe('project satu brand', () => {
  it('label project selalu menyebut brand', () => {
    expect(projectLabel({ brand: 'AZH', nama: 'SISIPAN 14' })).toBe('AZH — SISIPAN 14');
  });

  it('no batch dibakukan: huruf besar dan spasi rapat', () => {
    expect(batchKey('  gfx   281026 ')).toBe('GFX 281026');
    expect(batchKey(null)).toBe('');
  });
});

describe('cek duplikat lintas project (brand + no batch)', () => {
  it('menemukan batch yang sama di project lain dengan brand yang sama', () => {
    const m = findBatchMatches('AZH', 'gfx  281026', items, projects);
    expect(m.map((x) => x.item.id)).toEqual(['a']);
    expect(describeMatch(m[0])).toBe('GIFIX di AZH — SISIPAN 14');
  });

  it('brand lain dengan no batch sama bukan duplikat', () => {
    expect(findBatchMatches('EPI', 'GFX 281026', items, projects).map((x) => x.item.id)).toEqual(['b']);
  });

  it('batch kosong tidak pernah dianggap duplikat, dan item sendiri dikecualikan', () => {
    expect(findBatchMatches('AZH', null, items, projects)).toEqual([]);
    expect(findBatchMatches('AZH', 'GFX 281026', items, projects, 'a')).toEqual([]);
  });
});
