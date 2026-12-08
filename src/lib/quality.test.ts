import { describe, expect, it } from 'vitest';
import { brandSummary, computeQuality, daysUntil, picWorkload, progressOf, sortIndicators, statusConflicts, TANPA_PIC, type Indicator, type QualityInput } from './quality';
import type { DeletedRecord } from './globalSearch';
import type { Item, Product, Project, Transaction } from './types';

const NOW = new Date(2026, 11, 8, 10, 0, 0); // 8 Des 2026 10:00 lokal
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

function project(p: Partial<Project> & Pick<Project, 'id' | 'brand' | 'nama'>): Project {
  return { link_folder_desain: null, full_cetak: '', project_selesai: 'BELUM', tenggat: null, ...p };
}

/** Item "bersih": lengkap dan tanpa masalah apa pun. */
function item(p: Partial<Item> & Pick<Item, 'id'>): Item {
  return {
    project_id: 'p14',
    brand: 'AZH',
    nama_produk: 'GIFIX',
    gramasi: '180 g',
    no_batch: `B ${p.id}`,
    sediaan: null,
    kebutuhan: 'TIDAK PERLU',
    cek_kemasan: null,
    status_desain_manual: null,
    file_kemasan: null,
    kemasan: null,
    kelompok_koding: null,
    diserahkan_ke_koding: null,
    koding_kemasan: null,
    diserahkan_ke_produksi: null,
    tanggal_diserahkan: null,
    tanggal_diserahkan_koding: null,
    tanggal_terima_koding: null,
    tanggal_terima_produksi: null,
    status_sampel: null,
    tanggal_cpb: '2026-11-01',
    sampel_pertinggal: 'TIDAK BERLAKU',
    selesai: null,
    catatan: null,
    catatan_sampel: null,
    pic: 'Dian',
    updated_at: daysAgo(1),
    ...p,
  } as Item;
}

const product = (p: Partial<Product> & Pick<Product, 'id' | 'brand' | 'nama'>): Product => ({
  kode: null,
  sediaan: null,
  gramasi: null,
  kemasan: null,
  alias: [],
  catatan: null,
  aktif: true,
  ...p,
});

const projects = [project({ id: 'p14', brand: 'AZH', nama: 'SISIPAN 14' }), project({ id: 'p13', brand: 'EPI', nama: 'SISIPAN 13' })];
const products = [product({ id: 'g', brand: 'AZH', nama: 'GIFIX', gramasi: '180G' }), product({ id: 'm', brand: 'EPI', nama: 'MADU', gramasi: '250 ml', alias: ['MADU HUTAN'] })];

function run(items: Item[], extra: Partial<QualityInput> = {}): Record<string, Indicator> {
  const list = computeQuality({ projects, items, products, deleted: [], transactions: [], now: NOW, ...extra });
  return Object.fromEntries(list.map((i) => [i.key, i]));
}

describe('computeQuality', () => {
  it('data bersih: semua indikator 0', () => {
    const r = run([item({ id: '1' }), item({ id: '2', project_id: 'p13', brand: 'EPI', nama_produk: 'madu hutan', gramasi: '250ML' })]);
    for (const ind of Object.values(r)) expect(ind.count, ind.key).toBe(0);
  });

  it('batch duplikat: brand + batch sama lintas project, dikelompokkan dengan lokasinya', () => {
    const r = run([
      item({ id: '1', no_batch: 'GFX 281026' }),
      item({ id: '2', no_batch: 'gfx  281026', project_id: 'p15' }),
      item({ id: '3', no_batch: 'GFX 281026', brand: 'EPI', project_id: 'p13', nama_produk: 'MADU', gramasi: '250 ml' }),
    ]);
    const d = r.batch_duplikat;
    expect(d.count).toBe(1);
    expect(d.severity).toBe('merah');
    expect(d.groups![0].label).toBe('AZH · GFX 281026 (2 item)');
    expect(d.groups![0].rows.map((x) => x.lokasi)).toEqual(['AZH — SISIPAN 14', 'Project tidak ditemukan']);
    expect(d.groups![0].rows[0].href).toBe('/project/p14?cari=GFX%20281026');
  });

  it('batch duplikat dengan filter project: tampil bila salah satu item ada di project itu', () => {
    const items = [item({ id: '1', no_batch: 'X 010126' }), item({ id: '2', no_batch: 'X 010126', project_id: 'p15' })];
    expect(run(items, { projectId: 'p14' }).batch_duplikat.count).toBe(1);
    expect(run(items, { projectId: 'p13' }).batch_duplikat.count).toBe(0);
  });

  it('data tidak lengkap: batch, gramasi, CPB, PIC', () => {
    const r = run([item({ id: '1', no_batch: null }), item({ id: '2', gramasi: ' ' }), item({ id: '3', tanggal_cpb: null }), item({ id: '4', pic: null })]);
    expect(r.tanpa_batch.rows.map((x) => x.id)).toEqual(['1']);
    expect(r.tanpa_gramasi.rows.map((x) => x.id)).toEqual(['2']);
    expect(r.tanpa_cpb.rows.map((x) => x.id)).toEqual(['3']);
    expect(r.tanpa_pic.rows.map((x) => x.id)).toEqual(['4']);
    expect(r.tanpa_batch.rows[0].href).toBe('/project/p14?cari=GIFIX');
  });

  it('tanpa link file kemasan hanya bila kebutuhan bukan TIDAK PERLU', () => {
    const r = run([item({ id: '1', kebutuhan: 'BUAT BARU' }), item({ id: '2', kebutuhan: 'BUAT BARU', file_kemasan: 'https://x' }), item({ id: '3', kebutuhan: null })]);
    expect(r.tanpa_file_kemasan.rows.map((x) => x.id)).toEqual(['1', '3']);
    expect(r.tanpa_file_kemasan.rows[1].detail).toBe('Kebutuhan: belum ditentukan');
  });

  it('gramasi berbeda dari master & produk belum ada di master', () => {
    const r = run([item({ id: '1', gramasi: '200 g' }), item({ id: '2', nama_produk: 'PRODUK BARU' }), item({ id: '3', nama_produk: 'MADU' })]);
    expect(r.gramasi_beda_master.rows.map((x) => x.id)).toEqual(['1']);
    expect(r.gramasi_beda_master.rows[0].detail).toContain('180G');
    // MADU ada di master EPI, bukan AZH
    expect(r.produk_tanpa_master.rows.map((x) => x.id)).toEqual(['2', '3']);
  });

  it('item tanpa project & brand berbeda dari project', () => {
    const r = run([item({ id: '1', project_id: 'hilang' }), item({ id: '2', brand: 'EPI' })]);
    expect(r.tanpa_project.rows.map((x) => x.id)).toEqual(['1']);
    expect(r.tanpa_project.rows[0].href).toBeNull();
    expect(r.brand_beda.rows.map((x) => x.id)).toEqual(['2']);
    expect(r.brand_beda.rows[0].detail).toBe('Brand item EPI, project AZH');
  });

  it('status saling bertentangan', () => {
    const r = run([
      item({ id: '1', selesai: 'SUDAH', status_sampel: 'PROSES PRODUKSI' }),
      item({ id: '2', sampel_pertinggal: 'ADA', status_sampel: 'BELUM DIBUAT' }),
      item({ id: '3', diserahkan_ke_produksi: 'SUDAH', koding_kemasan: 'BELUM', status_sampel: 'PROSES PRODUKSI', tanggal_diserahkan: '2026-12-01' }),
      item({ id: '4', diserahkan_ke_koding: 'BELUM', tanggal_diserahkan_koding: '2026-12-01', status_sampel: 'PROSES PRODUKSI' }),
      item({ id: '5', diserahkan_ke_produksi: 'BELUM', tanggal_diserahkan: '2026-12-02', status_sampel: 'PROSES PRODUKSI' }),
      item({ id: '6', status_sampel: 'SAMPEL JADI', selesai: 'SUDAH', diserahkan_ke_produksi: 'SUDAH', koding_kemasan: 'SUDAH', diserahkan_ke_koding: 'SUDAH', tanggal_diserahkan: '2026-12-01' }),
    ]);
    expect(r.status_bertentangan.rows.map((x) => x.id)).toEqual(['1', '2', '3', '4', '5']);
    expect(r.status_bertentangan.rows[3].detail).toBe('Belum diserahkan ke koding tapi tanggal serah koding terisi (01/12/2026)');
  });

  it('statusConflicts: tanggal terima tanpa status yang sesuai', () => {
    const c = statusConflicts(item({ id: 'x', tanggal_terima_koding: '2026-12-01', tanggal_terima_produksi: '2026-12-03', status_sampel: 'PROSES PRODUKSI' }));
    expect(c).toEqual([
      'Belum diserahkan ke koding tapi tanggal terima koding terisi (01/12/2026)',
      'Tanggal terima sampel terisi (03/12/2026) tapi status sampel PROSES PRODUKSI',
    ]);
  });

  it('sampel pertinggal BELUM DICEK > 30 hari memakai created_at', () => {
    const r = run([
      item({ id: '1', sampel_pertinggal: 'BELUM DICEK', created_at: daysAgo(31) } as Partial<Item> & { id: string }),
      item({ id: '2', sampel_pertinggal: 'BELUM DICEK', created_at: daysAgo(10) } as Partial<Item> & { id: string }),
      item({ id: '3', sampel_pertinggal: 'BELUM DICEK' }),
      item({ id: '4', sampel_pertinggal: 'ADA', created_at: daysAgo(90) } as Partial<Item> & { id: string }),
    ]);
    expect(r.pertinggal_lama.rows.map((x) => x.id)).toEqual(['1']);
    expect(r.pertinggal_lama.rows[0].detail).toBe('Dibuat 31 hari lalu');
  });

  it('data terhapus 30 hari terakhir (belum dipulihkan, sesuai filter)', () => {
    const del = (id: string, at: string, extra: Partial<DeletedRecord> = {}): DeletedRecord => ({
      id,
      table_name: 'items',
      record_id: `r${id}`,
      project_id: 'p14',
      project_nama: 'AZH — SISIPAN 14',
      data: { brand: 'AZH', nama_produk: 'GIFIX', no_batch: 'G 1' },
      deleted_by: 'dian@x.com',
      deleted_via: 'WEB',
      deleted_at: at,
      alasan: 'dobel',
      ...extra,
    });
    const deleted = [del('a', daysAgo(2)), del('b', daysAgo(40)), del('c', daysAgo(1), { restored_at: daysAgo(0) }), del('d', daysAgo(3), { project_id: 'p13', data: { brand: 'EPI', nama_produk: 'MADU' } })];
    const r = run([], { deleted });
    expect(r.terhapus_30.rows.map((x) => x.id)).toEqual(['a', 'd']);
    expect(r.terhapus_30.rows[0].detail).toContain('oleh dian@x.com — dobel');
    expect(r.terhapus_30.rows[0].href).toBe('/arsip');
    expect(run([], { deleted, brand: 'EPI' }).terhapus_30.rows.map((x) => x.id)).toEqual(['d']);
  });

  it('transaksi di-rollback 30 hari terakhir', () => {
    const tx = (id: string, status: Transaction['status'], at: string): Transaction => ({
      id,
      jenis: 'IMPOR',
      label: `Impor ${id}`,
      brand: 'AZH',
      project_id: 'p14',
      source: 'WEB',
      created_by: 'a@x.com',
      created_at: daysAgo(60),
      jumlah: 5,
      status,
      rollback_of: null,
      rolled_back_at: status === 'DIBATALKAN' ? at : null,
      rolled_back_by: status === 'DIBATALKAN' ? 'b@x.com' : null,
      rolled_back_tx: null,
    });
    const r = run([], { transactions: [tx('1', 'DIBATALKAN', daysAgo(5)), tx('2', 'DIBATALKAN', daysAgo(45)), tx('3', 'BERHASIL', daysAgo(1))] });
    expect(r.rollback_30.rows.map((x) => x.id)).toEqual(['1']);
    expect(r.rollback_30.rows[0].lokasi).toBe('AZH — SISIPAN 14');
    expect(r.rollback_30.rows[0].href).toBe('/transaksi');
  });

  it('project lewat / mendekati tenggat beserta progres', () => {
    const ps = [
      project({ id: 'p14', brand: 'AZH', nama: 'SISIPAN 14', tenggat: '2026-12-05' }),
      project({ id: 'p13', brand: 'EPI', nama: 'SISIPAN 13', tenggat: '2026-12-12' }),
      project({ id: 'p12', brand: 'EPI', nama: 'SISIPAN 12', tenggat: '2026-12-30' }),
      project({ id: 'p11', brand: 'EPI', nama: 'SISIPAN 11', tenggat: '2026-12-01', project_selesai: 'SUDAH' }),
    ];
    const items = [item({ id: '1', selesai: 'SUDAH', status_sampel: 'SAMPEL JADI' }), item({ id: '2' })];
    const r = run(items, { projects: ps });
    expect(r.tenggat.rows.map((x) => x.id)).toEqual(['p14', 'p13']);
    expect(r.tenggat.severity).toBe('merah');
    expect(r.tenggat.rows[0].detail).toBe('Lewat 3 hari (05/12/2026) · progres 50% (1/2)');
    expect(r.tenggat.rows[1].detail).toBe('4 hari lagi (12/12/2026) · progres 0% (0/0)');
    expect(run(items, { projects: ps.slice(1) }).tenggat.severity).toBe('kuning');
  });

  it('filter brand membatasi item', () => {
    const items = [item({ id: '1', pic: null }), item({ id: '2', pic: null, brand: 'EPI', project_id: 'p13', nama_produk: 'MADU', gramasi: '250 ml' })];
    expect(run(items, { brand: 'EPI' }).tanpa_pic.rows.map((x) => x.id)).toEqual(['2']);
    expect(run(items, { projectId: 'p14' }).tanpa_pic.rows.map((x) => x.id)).toEqual(['1']);
  });
});

describe('pendukung dashboard', () => {
  it('daysUntil memakai hari kalender', () => {
    expect(daysUntil('2026-12-08', NOW)).toBe(0);
    expect(daysUntil('2026-12-15', NOW)).toBe(7);
    expect(daysUntil('2026-12-01', NOW)).toBe(-7);
    expect(daysUntil(null, NOW)).toBeNull();
  });

  it('sortIndicators: yang bermasalah dulu, merah sebelum kuning', () => {
    const mk = (key: string, severity: Indicator['severity'], count: number): Indicator => ({ key, label: key, keterangan: '', severity, count, rows: [] });
    expect(sortIndicators([mk('a', 'abu', 1), mk('b', 'merah', 0), mk('c', 'kuning', 2), mk('d', 'merah', 1)]).map((i) => i.key)).toEqual(['d', 'c', 'a', 'b']);
  });

  it('progressOf menghitung selesai (kolom Selesai atau sampel jadi)', () => {
    expect(progressOf([item({ id: '1', selesai: 'SUDAH' }), item({ id: '2', status_sampel: 'SAMPEL JADI' }), item({ id: '3' }), item({ id: '4' })])).toEqual({ selesai: 2, total: 4, persen: 50 });
    expect(progressOf([]).persen).toBe(0);
  });

  it('brandSummary per brand dari project aktif', () => {
    const ps = [...projects, project({ id: 'p10', brand: 'AZH', nama: 'SISIPAN 10', project_selesai: 'SUDAH' })];
    const items = [
      item({ id: '1', sampel_pertinggal: 'BELUM DICEK' }),
      item({ id: '2', sampel_pertinggal: 'TIDAK ADA', pic: null }),
      item({ id: '3', status_sampel: 'SAMPEL JADI' }),
      item({ id: '4', project_id: 'p10', sampel_pertinggal: 'TIDAK ADA' }),
      item({ id: '5', project_id: 'p13', brand: 'EPI' }),
    ];
    const s = brandSummary(ps, items, 'AZH');
    expect(s.projectAktif).toBe(1);
    expect(s.totalItem).toBe(3);
    expect(s.belumDicek).toBe(1);
    expect(s.sampelTidakAda).toBe(1);
    expect(s.tidakLengkap).toBe(1);
    expect(s.perLangkah['SERAHKAN KE KODING']).toBe(2);
    expect(s.perLangkah.SELESAI).toBe(1);
    expect(s.progres.persen).toBe(33);
    // project tertentu (meski sudah selesai)
    expect(brandSummary(ps, items, 'AZH', 'p10').totalItem).toBe(1);
    expect(brandSummary(ps, items, 'EPI').totalItem).toBe(1);
  });

  it('picWorkload: item belum selesai per PIC, tanpa PIC di akhir', () => {
    const w = picWorkload([
      item({ id: '1', pic: 'Dian' }),
      item({ id: '2', pic: 'dian ' }),
      item({ id: '3', pic: 'Rina', brand: 'EPI' }),
      item({ id: '4', pic: null }),
      item({ id: '5', pic: 'Rina', selesai: 'SUDAH' }),
    ]);
    expect(w.map((x) => [x.pic, x.total])).toEqual([
      ['Dian', 2],
      ['Rina', 1],
      [TANPA_PIC, 1],
    ]);
    expect(w[1].perBrand).toEqual({ AZH: 0, EPI: 1 });
  });
});
