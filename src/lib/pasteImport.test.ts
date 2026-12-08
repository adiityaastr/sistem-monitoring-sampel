import { describe, expect, it } from 'vitest';
import {
  autoMapColumns,
  buildImportPayload,
  buildReportCsv,
  classifyRows,
  cleanText,
  detectDelimiter,
  isJunkCell,
  mappingProblems,
  matchMissingSamples,
  sampleMarkPlan,
  matchChoice,
  normalizeCell,
  normalizeGramasi,
  normalizeRows,
  parseDateText,
  parseDelimited,
  parsePastedText,
  setColumnField,
  summarize,
  summaryText,
  type CheckedRow,
  type DbSnapshot,
  type NormalizeContext,
} from './pasteImport';
import type { Item, OptionKategori, Product } from './types';

const OPTIONS: Record<OptionKategori, string[]> = {
  status: ['SUDAH', 'BELUM', 'SISIPAN TAMBAHAN'],
  sediaan: ['COD', 'COL', 'KAPSUL', 'SERBUK', 'SEMI SOLID', 'TEH'],
  kebutuhan: ['BUAT BARU', 'GANTI CODING', 'GANTI KEMASAN', 'PERBAIKI DESAIN', 'TIDAK PERLU'],
  kemasan: ['PERLU CETAK', 'TIDAK PERLU', 'SUDAH DICETAK'],
  status_sampel: ['BELUM DIBUAT', 'PROSES PRODUKSI', 'SAMPEL JADI'],
  pic: [],
};

const product = (p: Partial<Product> & Pick<Product, 'brand' | 'nama'>): Product => ({
  id: `prod-${p.nama}`,
  kode: null,
  sediaan: null,
  gramasi: null,
  kemasan: null,
  alias: [],
  catatan: null,
  aktif: true,
  ...p,
});

const item = (p: Partial<Item> & Pick<Item, 'id' | 'project_id' | 'brand' | 'nama_produk'>): Item => ({
  gramasi: null,
  no_batch: null,
  sediaan: null,
  kebutuhan: null,
  cek_kemasan: 'BELUM',
  status_desain_manual: null,
  file_kemasan: null,
  kemasan: null,
  kelompok_koding: null,
  diserahkan_ke_koding: 'BELUM',
  koding_kemasan: 'BELUM',
  diserahkan_ke_produksi: 'BELUM',
  tanggal_diserahkan: null,
  tanggal_diserahkan_koding: null,
  tanggal_terima_koding: null,
  tanggal_terima_produksi: null,
  status_sampel: null,
  tanggal_cpb: null,
  sampel_pertinggal: 'BELUM DICEK',
  selesai: 'BELUM',
  catatan: null,
  catatan_sampel: null,
  pic: null,
  ...p,
});

const products = [
  product({ brand: 'AZH', nama: 'BIOSFERA KIDS PROMANDEL', alias: ['BIOSFERA PROMANDEL', 'BKP'], sediaan: 'COL', gramasi: '180 g' }),
  product({ brand: 'AZH', nama: 'GIFIX', sediaan: 'KAPSUL', gramasi: '60 caps' }),
  product({ brand: 'EPI', nama: 'MADU ANAK', alias: ['BIOSFERA PROMANDEL'] }),
];

const ctx: NormalizeContext = { brand: 'AZH', products, options: OPTIONS, picOptions: ['Rina', 'Budi'] };

const projects = [
  { id: 'p14', brand: 'AZH' as const, nama: 'SISIPAN 14' },
  { id: 'p15', brand: 'AZH' as const, nama: 'SISIPAN 15' },
  { id: 'e13', brand: 'EPI' as const, nama: 'SISIPAN 13' },
];

const items: Item[] = [
  item({ id: 'i1', project_id: 'p14', brand: 'AZH', nama_produk: 'GIFIX', no_batch: 'GFX 281026', gramasi: '60 KAPSUL', sediaan: 'KAPSUL', tanggal_cpb: '2026-10-28' }),
  item({ id: 'i2', project_id: 'p14', brand: 'AZH', nama_produk: 'BIOSFERA KIDS PROMANDEL', no_batch: 'BKL 021026', gramasi: '180 G', tanggal_cpb: '2026-07-08' }),
  item({ id: 'i3', project_id: 'p15', brand: 'AZH', nama_produk: 'DUMA', no_batch: 'DMA 010126' }),
  item({ id: 'i4', project_id: 'e13', brand: 'EPI', nama_produk: 'MADU ANAK', no_batch: 'NEW 111126' }),
  item({ id: 'i5', project_id: 'p14', brand: 'AZH', nama_produk: 'SALEP X', no_batch: null }),
];

const db: DbSnapshot = { project: projects[0], projects, items };

/** tempel → peta otomatis → normalkan → klasifikasi */
function check(text: string, snapshot: DbSnapshot = db, c: NormalizeContext = ctx): CheckedRow[] {
  const parsed = parsePastedText(text);
  return classifyRows(normalizeRows(parsed, autoMapColumns(parsed.headers), c), snapshot);
}

const tsv = (rows: string[][]) => rows.map((r) => r.join('\t')).join('\n');

// -------------------------------------------------------------------------

describe('membaca CSV / data tempel', () => {
  it('mendeteksi pemisah dari baris header', () => {
    expect(detectDelimiter('NAMA PRODUK\tNO BATCH\nA\tB')).toBe('\t');
    expect(detectDelimiter('NAMA PRODUK;NO BATCH;CATATAN\nA;B,C;D')).toBe(';');
    expect(detectDelimiter('NAMA PRODUK,NO BATCH\nA,B')).toBe(',');
    // koma di dalam tanda kutip tidak dihitung
    expect(detectDelimiter('"NAMA, PRODUK";"NO, BATCH";X\n')).toBe(';');
    expect(detectDelimiter('\n\nNAMA PRODUK\tNO BATCH')).toBe('\t');
  });

  it('CSV ber-tanda kutip: koma, baris baru, dan "" di dalam sel', () => {
    const text = 'NAMA PRODUK,NO BATCH,CATATAN\r\n"GIFIX, KAPSUL",GFX 1,"baris 1\nbaris 2"\r\n"MADU ""ASLI""",M 2,\r\n';
    expect(parseDelimited(text, ',')).toEqual([
      ['NAMA PRODUK', 'NO BATCH', 'CATATAN'],
      ['GIFIX, KAPSUL', 'GFX 1', 'baris 1\nbaris 2'],
      ['MADU "ASLI"', 'M 2', ''],
    ]);
  });

  it('tempel dari spreadsheet (TSV), BOM dibuang, sel kosong di akhir dipertahankan', () => {
    const rows = parseDelimited('﻿A\tB\tC\n1\t\t3\n4\t5\t', '\t');
    expect(rows).toEqual([
      ['A', 'B', 'C'],
      ['1', '', '3'],
      ['4', '5', ''],
    ]);
  });

  it('baris pertama yang terisi menjadi header; baris kosong dilewati dan dihitung', () => {
    const p = parsePastedText('\n\nNAMA PRODUK\tNO BATCH\nGIFIX\tGFX 1\n\t\n"""1"""\t\nDUMA\tD 2\n\n\n');
    expect(p.headers).toEqual(['NAMA PRODUK', 'NO BATCH']);
    expect(p.rows.map((r) => [r.line, r.cells[0]])).toEqual([
      [4, 'GIFIX'],
      [7, 'DUMA'],
    ]);
    // sel berisi "1" (disalin dari spreadsheet sebagai """1""") = sampah → baris itu kosong;
    // baris kosong di tengah dihitung, baris kosong di akhir teks tidak
    expect(p.blankRows).toBe(2);
  });

  it('teks kosong tidak menghasilkan header', () => {
    expect(parsePastedText('  \n\n').headers).toEqual([]);
  });
});

describe('pemetaan kolom', () => {
  it('memakai alias header impor Excel dan alias tambahan', () => {
    const maps = autoMapColumns(['No.', 'Nama Produk', 'Kode Batch', 'Gramasi', 'Tgl. CPB', 'Sampel Pertinggal', 'PIC', 'Catatan', 'Warna Tutup', '']);
    expect(maps.map((m) => m.field)).toEqual([null, 'nama_produk', 'no_batch', 'gramasi', 'tanggal_cpb', 'sampel_pertinggal', 'pic', 'catatan', null, null]);
    expect(maps[0].note).toBe('dihitung otomatis di aplikasi');
    expect(maps[8].note).toBe('kolom tidak dikenali');
    expect(maps[9].note).toBe('kolom tanpa judul');
  });

  it('header ganda: kolom kedua tidak dipetakan', () => {
    const maps = autoMapColumns(['NAMA PRODUK', 'PRODUK']);
    expect(maps.map((m) => m.field)).toEqual(['nama_produk', null]);
    expect(maps[1].note).toMatch(/ganda/);
  });

  it('mengganti field: kolom lain yang memakai field sama jadi abaikan', () => {
    const maps = setColumnField(autoMapColumns(['NAMA PRODUK', 'NAMA LAIN']), 1, 'nama_produk');
    expect(maps.map((m) => m.field)).toEqual([null, 'nama_produk']);
    expect(setColumnField(maps, 1, null).map((m) => m.field)).toEqual([null, null]);
  });

  it('nama produk wajib, no batch disarankan', () => {
    expect(mappingProblems(autoMapColumns(['GRAMASI'])).errors).toHaveLength(1);
    const p = mappingProblems(autoMapColumns(['NAMA PRODUK']));
    expect(p.errors).toEqual([]);
    expect(p.warnings).toHaveLength(1);
    expect(mappingProblems(autoMapColumns(['NAMA PRODUK', 'NO BATCH'])).warnings).toEqual([]);
  });
});

describe('normalisasi', () => {
  it('merapikan spasi dan karakter tak terlihat', () => {
    expect(cleanText('  gifix   kapsul​ ')).toBe('gifix kapsul');
  });

  it('gramasi: satuan dibakukan, bentuk lain dibiarkan', () => {
    expect(normalizeGramasi('180gr')).toBe('180 g');
    expect(normalizeGramasi('180 GR')).toBe('180 g');
    expect(normalizeGramasi('180 gram')).toBe('180 g');
    expect(normalizeGramasi('15G')).toBe('15 g');
    expect(normalizeGramasi('60caps')).toBe('60 caps');
    expect(normalizeGramasi('60 caps')).toBe('60 caps');
    expect(normalizeGramasi('60 KPS')).toBe('60 caps');
    expect(normalizeGramasi('150 ML')).toBe('150 ml');
    expect(normalizeGramasi('2,5 gr.')).toBe('2,5 g');
    expect(normalizeGramasi('10 sachet')).toBe('10 sachet');
    expect(normalizeGramasi('60')).toBe('60');
    expect(normalizeGramasi('10 x 5 g')).toBe('10 x 5 g');
    expect(normalizeGramasi('180  gr  botol')).toBe('180 gr botol');
  });

  it('tanggal: DD/MM/YYYY, YYYY-MM-DD, nomor seri Excel, nama bulan', () => {
    expect(parseDateText('08/07/2026')).toBe('2026-07-08');
    expect(parseDateText('8-7-26')).toBe('2026-07-08');
    expect(parseDateText('2026-10-28')).toBe('2026-10-28');
    expect(parseDateText('2026/10/28')).toBe('2026-10-28');
    expect(parseDateText('46000')).toBe('2025-12-09');
    expect(parseDateText('13 Apr 2026')).toBe('2026-04-13');
    expect(parseDateText('28 Oktober 2026')).toBe('2026-10-28');
    expect(parseDateText('31/02/2026')).toBeNull();
    expect(parseDateText('2026-13-01')).toBeNull();
    expect(parseDateText('besok')).toBeNull();
  });

  it('pilihan dicocokkan tanpa beda huruf/spasi, nilai baku dari daftar', () => {
    expect(matchChoice('belum di cek', ['BELUM DICEK', 'ADA'])).toBe('BELUM DICEK');
    expect(matchChoice('rina', ['Rina'])).toBe('Rina');
    expect(matchChoice('mungkin', ['ADA'])).toBeNull();
  });

  it('sel sampah hanya yang jelas: "1" ber-tanda kutip', () => {
    expect(isJunkCell('"1"')).toBe(true);
    expect(isJunkCell(' "" ')).toBe(true);
    expect(isJunkCell('1')).toBe(false);
    expect(isJunkCell('KAPSUL "1"')).toBe(false);
    const c = normalizeCell('catatan', '"1"', ctx);
    expect(c.value).toBeNull();
    expect(c.changed).toBe(true);
    expect(c.note).toMatch(/dibuang/);
  });

  it('sel per jenis: huruf besar, tanggal, pilihan tidak valid, brand berbeda', () => {
    expect(normalizeCell('nama_produk', ' gifix  ', ctx)).toMatchObject({ value: 'GIFIX', changed: true });
    expect(normalizeCell('no_batch', 'GFX 281026', ctx)).toMatchObject({ value: 'GFX 281026', changed: false });
    expect(normalizeCell('tanggal_cpb', '28/10/2026', ctx)).toMatchObject({ value: '2026-10-28', changed: true });
    expect(normalizeCell('tanggal_cpb', '99/99/2026', ctx).error).toMatch(/bukan tanggal/);
    expect(normalizeCell('sediaan', 'kapsul', ctx).value).toBe('KAPSUL');
    expect(normalizeCell('sediaan', 'cair', ctx).error).toMatch(/tidak ada di pilihan/);
    expect(normalizeCell('sampel_pertinggal', 'tidak berlaku', ctx).value).toBe('TIDAK BERLAKU');
    expect(normalizeCell('sampel_pertinggal', 'hilang', ctx).error).toMatch(/Sampel Pertinggal/);
    expect(normalizeCell('pic', 'budi', ctx).value).toBe('Budi');
    expect(normalizeCell('pic', 'Siapa', ctx).error).toBeTruthy();
    expect(normalizeCell('pic', 'Siapa', { ...ctx, picOptions: [] }).value).toBe('Siapa');
    expect(normalizeCell('brand', 'azh', ctx)).toMatchObject({ value: 'AZH' });
    expect(normalizeCell('brand', 'EPI', ctx).error).toMatch(/tidak sama dengan brand project AZH/);
    expect(normalizeCell('catatan', '  baris 1  \n  baris   2 ', ctx).value).toBe('baris 1\nbaris 2');
    expect(normalizeCell('file_kemasan', ' https://drive/AbC ', ctx).value).toBe('https://drive/AbC');
  });

  it('alias master produk → nama resmi, isi sediaan/gramasi dari master, peringatan gramasi', () => {
    const parsed = parsePastedText(tsv([['NAMA PRODUK', 'NO BATCH', 'GRAMASI'], ['biosfera promandel', 'BKP 1', '150gr'], ['GIFIX', 'GFX 2', '']]));
    const [a, b] = normalizeRows(parsed, autoMapColumns(parsed.headers), ctx);
    expect(a.values.nama_produk).toBe('BIOSFERA KIDS PROMANDEL');
    expect(a.cells.nama_produk).toMatchObject({ original: 'biosfera promandel', value: 'BIOSFERA KIDS PROMANDEL', changed: true });
    expect(a.notes.join(' ')).toMatch(/nama resmi master produk/);
    expect(a.values.gramasi).toBe('150 g');
    expect(a.fromMaster).toEqual({ sediaan: 'COL' });
    expect(a.warnings[0]).toMatch(/berbeda dari standar master/);
    expect(b.fromMaster).toEqual({ sediaan: 'KAPSUL', gramasi: '60 caps' });
    expect(b.warnings).toEqual([]);
  });

  it('master produk hanya untuk brand project', () => {
    const parsed = parsePastedText(tsv([['NAMA PRODUK'], ['biosfera promandel']]));
    const [r] = normalizeRows(parsed, autoMapColumns(parsed.headers), { ...ctx, brand: 'EPI' });
    expect(r.values.nama_produk).toBe('MADU ANAK');
  });
});

describe('cek ke seluruh database', () => {
  it('mengelompokkan setiap status', () => {
    const rows = check(
      tsv([
        ['NAMA PRODUK', 'NO BATCH', 'GRAMASI', 'TGL CPB', 'BRAND', 'SEDIAAN'],
        ['GIFIX', 'gfx  281026', '60 caps', '28/10/2026', 'AZH', 'kapsul'], // sama persis (beda huruf/spasi)
        ['BIOSFERA KIDS PROMANDEL', 'BKL 021026', '150 g', '28/10/2026', '', ''], // berbeda
        ['DUMA', 'DMA 010126', '', '', '', ''], // project lain (AZH)
        ['MADU ANAK', 'NEW 111126', '', '', '', ''], // batch sama tapi brand EPI → baru
        ['GIFIX', 'GFX 281026', '', '', '', ''], // ganda di data kiriman
        ['PRODUK EPI', 'PE 1', '', '', 'EPI', ''], // brand berbeda
        ['PRODUK B', 'PB 1', '', '31/02/2026', '', ''], // tanggal tidak valid
        ['', 'X 1', '', '', '', ''], // nama kosong
        ['SALEP X', '', '', '', '', ''], // tanpa batch, sudah ada di project
        ['SALEP Y', '', '', '', '', ''], // tanpa batch, baru
      ]),
    );
    expect(rows.map((r) => [r.line, r.status])).toEqual([
      [2, 'cocok'],
      [3, 'perbarui'],
      [4, 'proyek-lain'],
      [5, 'baru'],
      [6, 'ganda'],
      [7, 'tidak-valid'],
      [8, 'tidak-valid'],
      [9, 'tidak-valid'],
      [10, 'cocok'],
      [11, 'baru'],
    ]);
    expect(rows[2].reason).toBe('Batch DMA 010126 sudah ada di DUMA di AZH — SISIPAN 15.');
    expect(rows[2].locations).toEqual(['DUMA di AZH — SISIPAN 15']);
    expect(rows[4].reason).toMatch(/baris 2/);
    expect(rows[5].reason).toMatch(/Brand EPI tidak sama/);
    expect(rows[6].reason).toMatch(/bukan tanggal/);
    expect(rows[7].reason).toMatch(/Nama produk kosong/);

    const c = summarize(rows);
    expect(summaryText(c)).toBe('10 baris diperiksa · 2 sudah cocok · 2 baru · 1 perlu diperbarui · 3 tidak valid · 1 ada di project lain · 1 ganda');
  });

  it('perbedaan hanya kolom yang berubah; sel kosong tidak menghapus data web', () => {
    const [r] = check(tsv([['NAMA PRODUK', 'NO BATCH', 'GRAMASI', 'TGL CPB', 'CATATAN'], ['BIOSFERA KIDS PROMANDEL', 'BKL 021026', '150gr', '08/07/2026', '']]));
    expect(r.status).toBe('perbarui');
    expect(r.existing?.id).toBe('i2');
    expect(r.diffs).toEqual([{ field: 'gramasi', label: 'Gramasi', web: '180 G', kiriman: '150 g' }]);
  });

  it('gramasi "180 G" di web sama dengan kiriman "180gr"', () => {
    const [r] = check(tsv([['NAMA PRODUK', 'NO BATCH', 'GRAMASI'], ['BIOSFERA KIDS PROMANDEL', 'BKL 021026', '180gr']]));
    expect(r.status).toBe('cocok');
  });

  it('alias master dicocokkan ke record dengan nama resmi', () => {
    const [r] = check(tsv([['NAMA PRODUK', 'NO BATCH'], ['bkp', 'BKL 021026']]));
    expect(r.status).toBe('cocok');
  });

  it('batch yang juga ada di project lain tetap dibandingkan dengan project tujuan', () => {
    const snap: DbSnapshot = { ...db, items: [...items, item({ id: 'i9', project_id: 'p15', brand: 'AZH', nama_produk: 'GIFIX', no_batch: 'GFX 281026' })] };
    const [r] = check(tsv([['NAMA PRODUK', 'NO BATCH'], ['GIFIX', 'GFX 281026']]), snap);
    expect(r.status).toBe('cocok');
    expect(r.notes.join(' ')).toMatch(/juga ada di GIFIX di AZH — SISIPAN 15/);
  });

  it('baris tidak valid tidak menyebabkan baris berikutnya dianggap ganda', () => {
    const rows = check(tsv([['NAMA PRODUK', 'NO BATCH', 'TGL CPB'], ['A', 'Z 1', 'salah'], ['A', 'Z 1', '01/01/2026']]));
    expect(rows.map((r) => r.status)).toEqual(['tidak-valid', 'baru']);
  });

  it('isi master produk hanya dicatat untuk data baru', () => {
    const rows = check(tsv([['NAMA PRODUK', 'NO BATCH'], ['GIFIX', 'GFX 999'], ['GIFIX', 'GFX 281026']]));
    expect(rows[0].notes.join(' ')).toMatch(/Sediaan diisi dari master produk: KAPSUL/);
    expect(rows[1].notes.join(' ')).not.toMatch(/diisi dari master/);
  });
});

describe('simpan & laporan', () => {
  const rows = check(
    tsv([
      ['NAMA PRODUK', 'NO BATCH', 'GRAMASI', 'TGL CPB', 'BRAND', 'PIC'],
      ['GIFIX', 'GFX 999', '', '01/11/2026', 'azh', 'rina'],
      ['BIOSFERA KIDS PROMANDEL', 'BKL 021026', '150 g', '28/10/2026', '', ''],
      ['GIFIX', 'GFX 281026', '60 caps', '28/10/2026', '', 'budi'],
      ['DUMA', 'DMA 010126', '', '', '', ''],
    ]),
  );

  it('insert: brand project, default sampel pertinggal, isi dari master; update hanya kolom berubah', () => {
    expect(rows.map((r) => r.status)).toEqual(['baru', 'perbarui', 'perbarui', 'proyek-lain']);
    const p = buildImportPayload(rows, { 3: 'kiriman', 4: 'tinjau' }, { brand: 'AZH' });
    expect(p.inserts).toEqual([
      {
        brand: 'AZH',
        nama_produk: 'GIFIX',
        no_batch: 'GFX 999',
        tanggal_cpb: '2026-11-01',
        pic: 'Rina',
        sediaan: 'KAPSUL',
        gramasi: '60 caps',
        sampel_pertinggal: 'BELUM DICEK',
      },
    ]);
    expect(p.updates).toEqual([{ id: 'i2', changes: { gramasi: '150 g', tanggal_cpb: '2026-10-28' } }]);
    expect(p.review.map((r) => r.line)).toEqual([4]);
    expect(p.skipped).toBe(2);
  });

  it('bawaan tindakan "Lewati": tidak ada pembaruan', () => {
    const p = buildImportPayload(rows, {}, { brand: 'AZH' });
    expect(p.updates).toEqual([]);
    expect(p.inserts).toHaveLength(1);
    expect(p.skipped).toBe(3);
  });

  it('sampel pertinggal dari kiriman dipakai bila dipetakan', () => {
    const r = check(tsv([['NAMA PRODUK', 'NO BATCH', 'SAMPEL PERTINGGAL'], ['BARU', 'B 1', 'ada']]));
    expect(buildImportPayload(r, {}, { brand: 'AZH' }).inserts[0].sampel_pertinggal).toBe('ADA');
  });

  it('CSV laporan berisi semua baris dengan status, alasan, tindakan', () => {
    const csv = buildReportCsv(rows, { 3: 'kiriman' }, ['nama_produk', 'no_batch', 'gramasi']);
    expect(csv.startsWith('﻿')).toBe(true);
    const lines = csv.slice(1).split('\r\n');
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe('Baris;Status;Keterangan;Tindakan;Nama Produk;No Batch;Gramasi;Perbedaan (data web → data kiriman);Catatan normalisasi;Peringatan');
    expect(lines[1]).toMatch(/^2;BARU;Belum ada di database\.;Tambah;GIFIX;GFX 999;;/);
    expect(lines[2]).toMatch(/^3;PERLU DIPERBARUI;.*;Gunakan data kiriman;BIOSFERA KIDS PROMANDEL;BKL 021026;150 g;"Gramasi: 180 G → 150 g; Tgl CPB/);
    expect(lines[4]).toMatch(/^5;ADA DI PROJECT LAIN;.*;Lewati;/);
    // nilai dengan pemisah diberi tanda kutip dan dapat dibaca ulang
    const back = parseDelimited(csv, ';');
    expect(back[2][7]).toBe('Gramasi: 180 G → 150 g; Tgl CPB: 2026-07-08 → 2026-10-28');
  });
});

describe('sampel belum ada dari Excel lama → tandai TIDAK ADA di item', () => {
  const candidates = [
    { id: 'i1', brand: 'AZH' as const, nama_produk: 'GIFIX', no_batch: 'GFX 281026', location: 'AZH — SISIPAN 14', sampel_pertinggal: 'BELUM DICEK' },
    { id: 'i3', brand: 'AZH' as const, nama_produk: 'DUMA', no_batch: 'DMA 010126', location: 'AZH — SISIPAN 15', sampel_pertinggal: 'TIDAK ADA' },
    { id: 'i4', brand: 'EPI' as const, nama_produk: 'MADU', no_batch: 'GFX 281026', location: 'EPI — SISIPAN 13', sampel_pertinggal: 'ADA' },
    { id: null, brand: 'AZH' as const, nama_produk: 'SALEP', no_batch: 'SKD 130426', location: 'AZH — SISIPAN 16 (baru dari file ini)', sampel_pertinggal: 'BELUM DICEK' },
  ];
  const samples = [
    { brand: 'AZH' as const, nama_produk: 'GIFIX', no_batch: 'gfx  281026' },
    { brand: 'AZH' as const, nama_produk: 'DUMA', no_batch: 'DMA 010126' },
    { brand: 'AZH' as const, nama_produk: 'X', no_batch: 'X 1' },
    { brand: 'AZH' as const, nama_produk: 'Y', no_batch: null },
    { brand: 'AZH' as const, nama_produk: 'SALEP', no_batch: 'SKD 130426' },
  ];

  it('mencocokkan brand + no batch di semua project', () => {
    const m = matchMissingSamples(samples, candidates);
    expect(m.map((x) => x.status)).toEqual(['tandai', 'sudah', 'tidak-ditemukan', 'tanpa-batch', 'tandai']);
    // brand EPI dengan batch sama tidak ikut
    expect(m[0].matches.map((c) => c.location)).toEqual(['AZH — SISIPAN 14']);
  });

  it('rencana: hanya baris yang dicentang; item baru ditandai lewat kunci', () => {
    const m = matchMissingSamples(samples, candidates);
    const all = sampleMarkPlan(m, new Set(['s0', 's1', 's2', 's3', 's4']));
    expect(all.updateIds).toEqual(['i1']);
    expect([...all.newKeys]).toEqual(['AZH|SKD 130426']);
    expect(sampleMarkPlan(m, new Set(['s4'])).updateIds).toEqual([]);
  });
});
