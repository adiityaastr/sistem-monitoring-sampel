/**
 * Impor CSV / data tempel dari spreadsheet (rencana §6, §7, §9, §10, §11).
 *
 * Alur murni (tanpa akses database, mudah diuji):
 * 1. parsePastedText   — deteksi pemisah (tab / ; / ,), baca sel ber-tanda kutip,
 *                        baris pertama yang terisi = header, baris kosong dilewati.
 * 2. autoMapColumns    — header → field memakai alias impor Excel (+ alias tambahan).
 * 3. normalizeRows     — rapikan teks, huruf besar, tanggal, gramasi, pilihan;
 *                        cocokkan nama dengan master produk (alias → nama resmi).
 * 4. classifyRows      — bandingkan dengan SELURUH database: baru, sudah cocok,
 *                        perlu diperbarui, ada di project lain, ganda, tidak valid.
 * 5. buildImportPayload — inserts & updates (hanya kolom yang berubah) untuk import_items().
 * 6. buildReportCsv    — hasil pemeriksaan untuk diunduh.
 */
import { DATE_FIELDS, HEADER_ALIASES, LINK_FIELDS, UPPER_FIELDS, headerKey, parseDateValue, toIsoDate, type Field } from './excelImport';
import { ITEM_COLUMNS } from './columns';
import { batchKey, describeMatch, findBatchMatches } from './project';
import { findProduct, gramasiWarning } from './products';
import { norm } from './rules';
import { BRANDS, SAMPEL_PERTINGGAL, type Brand, type Item, type OptionKategori, type Product, type Project } from './types';

// ------------------------------------------------------------- fields

/** Field tujuan yang bisa dipetakan dari kolom sumber. */
export type ImportField = Exclude<Field, 'status_desain_manual'>;

export const IMPORT_FIELDS: { field: ImportField; label: string }[] = [
  { field: 'brand', label: 'Brand' },
  ...ITEM_COLUMNS.filter((c) => c.field && c.field !== 'status_desain_manual').map((c) => ({ field: c.field as ImportField, label: c.label })),
];

const FIELD_LABEL = new Map<ImportField, string>(IMPORT_FIELDS.map((f) => [f.field, f.label]));
export const fieldLabel = (f: ImportField): string => FIELD_LABEL.get(f) ?? f;

/** Alias tambahan khusus CSV (melengkapi alias impor Excel). */
const EXTRA_ALIASES: Record<string, ImportField> = {
  'KODE BATCH': 'no_batch',
  'BATCH NO': 'no_batch',
  'NO BATCH PRODUK': 'no_batch',
  'NAMA PRODUCT': 'nama_produk',
  'PRODUCT': 'nama_produk',
  'NAMA BARANG': 'nama_produk',
  'TANGGAL CPB PRODUK': 'tanggal_cpb',
  'TGL CPB PRODUK': 'tanggal_cpb',
  'STATUS PERTINGGAL': 'sampel_pertinggal',
  'SAMPEL RETAIN': 'sampel_pertinggal',
};

/** Kolom hasil hitungan di aplikasi: tidak diimpor. */
const COMPUTED_HEADERS = new Set(['NO', 'STATUS', 'LANGKAH BERIKUTNYA', 'LANGKAH', 'TGL BATCH', 'TANGGAL BATCH', 'STATUS DESAIN']);

/** Kolom yang boleh diubah lewat import_items() (lihat migrasi tahap 2). Brand tidak bisa diubah. */
const UPDATABLE = new Set<ImportField>(IMPORT_FIELDS.map((f) => f.field).filter((f) => f !== 'brand'));

export function aliasField(header: string): ImportField | null {
  const key = headerKey(header);
  const f = (HEADER_ALIASES[key] as ImportField | undefined) ?? EXTRA_ALIASES[key];
  return f && FIELD_LABEL.has(f) ? f : null;
}

// --------------------------------------------------------------- text

/** Rapikan teks satu baris: karakter tak terlihat dibuang, spasi ganda/baris baru jadi satu spasi. */
export function cleanText(v: string | null | undefined): string {
  return (v ?? '')
    .replace(/[​-‍⁠﻿]/g, '')
    .replace(/[   ]/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Seperti cleanText tetapi baris baru dipertahankan (untuk catatan). */
export function cleanMultiline(v: string | null | undefined): string {
  return (v ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => cleanText(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Sel sampah sisa salin-tempel: isinya HANYA tanda kutip, atau angka pendek
 * di dalam tanda kutip seperti `"1"`. Sengaja ketat agar data asli tidak hilang.
 */
export function isJunkCell(v: string | null | undefined): boolean {
  return /^"\s*\d{0,2}\s*"$/.test(cleanText(v));
}

const isEmptyCell = (v: string | null | undefined) => cleanText(v) === '' || isJunkCell(v);

// ------------------------------------------------------------ parsing

export type Delimiter = '\t' | ';' | ',';

/** Pemisah dari baris pertama yang terisi (di luar tanda kutip): tab > titik koma / koma terbanyak. */
export function detectDelimiter(text: string): Delimiter {
  const s = text.replace(/^﻿/, '').replace(/^(?:[ \t]*\r?\n)+/, '');
  const counts = { '\t': 0, ';': 0, ',': 0 };
  let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') inQ = !inQ;
    else if (!inQ && (c === '\n' || c === '\r')) break;
    else if (!inQ && (c === '\t' || c === ';' || c === ',')) counts[c]++;
  }
  if (counts['\t'] > 0) return '\t';
  return counts[';'] > counts[','] ? ';' : ',';
}

/** Baca teks ber-pemisah (RFC 4180): sel "…" boleh berisi pemisah, baris baru, dan "" untuk tanda kutip. */
export function parseDelimited(text: string, delim: Delimiter): string[][] {
  const s = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQ = false;
  let quoted = false; // sel ini diawali tanda kutip
  const endField = () => {
    row.push(field);
    field = '';
    quoted = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else inQ = false;
      } else field += c;
      continue;
    }
    if (c === '"' && !quoted && /^[ ]*$/.test(field)) {
      inQ = true;
      quoted = true;
      field = '';
    } else if (c === delim) endField();
    else if (c === '\r' || c === '\n') {
      endField();
      rows.push(row);
      row = [];
      if (c === '\r' && s[i + 1] === '\n') i++;
    } else field += c;
  }
  if (field !== '' || quoted || row.length) {
    endField();
    rows.push(row);
  }
  return rows;
}

export interface SourceRow {
  /** nomor baris di data sumber (header = baris pertama yang terisi) */
  line: number;
  cells: string[];
}

export interface ParsedPaste {
  delimiter: Delimiter;
  headers: string[];
  rows: SourceRow[];
  /** baris kosong (atau hanya berisi sel sampah) yang dilewati */
  blankRows: number;
}

export function parsePastedText(text: string): ParsedPaste {
  const delimiter = detectDelimiter(text);
  const grid = parseDelimited(text, delimiter);
  const headerIdx = grid.findIndex((r) => r.some((c) => !isEmptyCell(c)));
  if (headerIdx < 0) return { delimiter, headers: [], rows: [], blankRows: 0 };
  const width = Math.max(...grid.slice(headerIdx).map((r) => r.length));
  const headers = Array.from({ length: width }, (_, i) => cleanText(grid[headerIdx][i]));
  const rows: SourceRow[] = [];
  let blankRows = 0;
  grid.slice(headerIdx + 1).forEach((cells, i) => {
    if (cells.every(isEmptyCell)) blankRows++;
    else rows.push({ line: headerIdx + i + 2, cells });
  });
  // baris kosong di akhir teks tempel bukan "dilewati"
  for (let i = grid.length - 1; i > headerIdx && grid[i].every(isEmptyCell); i--) blankRows--;
  return { delimiter, headers, rows, blankRows: Math.max(0, blankRows) };
}

// ------------------------------------------------------------ mapping

export interface ColumnMap {
  index: number;
  header: string;
  field: ImportField | null;
  /** dipetakan otomatis dari nama header */
  auto: boolean;
  /** keterangan bila tidak dipetakan */
  note?: string;
}

export function autoMapColumns(headers: string[]): ColumnMap[] {
  const used = new Set<ImportField>();
  return headers.map((header, index) => {
    const field = aliasField(header);
    if (field && !used.has(field)) {
      used.add(field);
      return { index, header, field, auto: true };
    }
    const note = !header
      ? 'kolom tanpa judul'
      : field
        ? `ganda dengan kolom lain untuk ${fieldLabel(field)}`
        : COMPUTED_HEADERS.has(headerKey(header))
          ? 'dihitung otomatis di aplikasi'
          : 'kolom tidak dikenali';
    return { index, header, field: null, auto: false, note };
  });
}

/** Ganti field satu kolom; kolom lain yang memakai field yang sama menjadi "abaikan". */
export function setColumnField(maps: ColumnMap[], index: number, field: ImportField | null): ColumnMap[] {
  return maps.map((m) => {
    if (m.index === index) return { ...m, field, auto: false, note: field ? undefined : 'diabaikan' };
    if (field && m.field === field) return { ...m, field: null, auto: false, note: `diganti kolom "${maps[index]?.header || `Kolom ${index + 1}`}"` };
    return m;
  });
}

export function mappingProblems(maps: ColumnMap[]): { errors: string[]; warnings: string[] } {
  const fields = new Set(maps.map((m) => m.field).filter(Boolean));
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!fields.has('nama_produk')) errors.push('Kolom Nama Produk wajib dipetakan.');
  if (!fields.has('no_batch')) warnings.push('Kolom No Batch belum dipetakan: duplikat hanya bisa dicek dari nama produk.');
  return { errors, warnings };
}

// -------------------------------------------------------- normalizing

/** Variasi satuan gramasi → satuan baku. Hanya bentuk "<angka> <satuan>" yang diubah. */
const GRAMASI_UNITS: [RegExp, string][] = [
  [/^(G|GR|GRS|GRM|GRAM|GRAMS)$/, 'g'],
  [/^KG$/, 'kg'],
  [/^MG$/, 'mg'],
  [/^(ML|MLS)$/, 'ml'],
  [/^(CAP|CAPS|CAPSUL|CAPSULE|CAPSULES|KAPSUL|KAPS|KPS)$/, 'caps'],
  [/^(TAB|TABS|TABLET|TABLETS)$/, 'tablet'],
  [/^(SACHET|SACHETS|SACH|SCH|SASET)$/, 'sachet'],
];

/** "180gr" / "180 GR" → "180 g", "60kapsul" / "60 kps" → "60 caps" (sama dengan data yang ada). Bentuk lain hanya dirapikan spasinya. */
export function normalizeGramasi(v: string | null | undefined): string {
  const s = cleanText(v);
  const m = /^(\d+(?:[.,]\d+)?)\s*([A-Za-z]+)\.?$/.exec(s);
  if (!m) return s;
  const unit = m[2].toUpperCase();
  for (const [re, out] of GRAMASI_UNITS) if (re.test(unit)) return `${m[1]} ${out}`;
  return s;
}

const gramasiKey = (v: string | null | undefined) => norm(normalizeGramasi(v)).replace(/\s+/g, '');

const MONTHS: Record<string, number> = {
  JAN: 1, JANUARI: 1, JANUARY: 1, FEB: 2, FEBRUARI: 2, FEBRUARY: 2, MAR: 3, MARET: 3, MARCH: 3,
  APR: 4, APRIL: 4, MEI: 5, MAY: 5, JUN: 6, JUNI: 6, JUNE: 6, JUL: 7, JULI: 7, JULY: 7,
  AGU: 8, AGS: 8, AGT: 8, AGUSTUS: 8, AUG: 8, AUGUST: 8, SEP: 9, SEPT: 9, SEPTEMBER: 9,
  OKT: 10, OKTOBER: 10, OCT: 10, OCTOBER: 10, NOV: 11, NOPEMBER: 11, NOVEMBER: 11, DES: 12, DESEMBER: 12, DEC: 12, DECEMBER: 12,
};

function ymd(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? toIsoDate(dt) : null;
}

/** Teks tanggal → "YYYY-MM-DD": DD/MM/YYYY, YYYY-MM-DD, YYYY/MM/DD, nomor seri Excel, "13 Apr 2026". null bila tidak valid. */
export function parseDateText(v: string | null | undefined): string | null {
  const s = cleanText(v);
  if (!s) return null;
  if (/^\d{5}(\.\d+)?$/.test(s)) return parseDateValue(Number(s));
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(s);
  if (m) return ymd(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[\s/.-]+([A-Za-z]+)\.?[\s/.-]+(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const mon = MONTHS[m[2].toUpperCase()];
    return mon ? ymd(Number(m[3]), mon, Number(m[1])) : null;
  }
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:\s.*)?$/.exec(s);
  if (m) return ymd(Number(m[3]), Number(m[2]), Number(m[1]));
  return null;
}

/** Bandingkan pilihan tanpa beda huruf besar/kecil & spasi: "Belum di cek" = "BELUM DICEK". */
const squash = (v: string) => norm(v).replace(/\s+/g, '');

export function matchChoice(value: string, choices: readonly string[]): string | null {
  const key = squash(value);
  return choices.find((c) => squash(c) === key) ?? null;
}

export interface ChoiceSource {
  options: Record<OptionKategori, string[]>;
  picOptions: string[];
}

/** Daftar pilihan sah untuk sebuah field; null = teks bebas. */
export function choicesFor(field: ImportField, src: ChoiceSource): readonly string[] | null {
  if (field === 'brand') return BRANDS;
  if (field === 'sampel_pertinggal') return SAMPEL_PERTINGGAL;
  if (field === 'pic') return src.picOptions.length ? src.picOptions : null;
  const col = ITEM_COLUMNS.find((c) => c.field === field);
  if (col?.choices) return col.choices;
  if (col?.kategori) return src.options[col.kategori]?.length ? src.options[col.kategori] : null;
  return null;
}

export interface CellValue {
  /** isi asli sel */
  original: string;
  /** nilai setelah dinormalkan; null = kosong / tidak valid */
  value: string | null;
  /** nilai berubah karena normalisasi (bukan sekadar spasi di ujung) */
  changed: boolean;
  error?: string;
  note?: string;
}

export interface NormalizeContext extends ChoiceSource {
  /** brand project tujuan */
  brand: Brand;
  products: Product[];
}

/** Normalkan satu sel untuk field tertentu. */
export function normalizeCell(field: ImportField, raw: string | undefined, ctx: NormalizeContext): CellValue {
  const original = raw ?? '';
  const out = (value: string | null, extra: Partial<CellValue> = {}): CellValue => ({
    original,
    value,
    changed: !extra.error && (value ?? '') !== original.trim(),
    ...extra,
  });
  if (isJunkCell(original)) return out(null, { note: `teks tambahan ${cleanText(original)} dibuang` });
  const text = field === 'catatan' || field === 'catatan_sampel' ? cleanMultiline(original) : cleanText(original);
  if (!text) return out(null);

  if (DATE_FIELDS.has(field)) {
    const d = parseDateText(text);
    return d ? out(d) : out(null, { error: `${fieldLabel(field)} "${text}" bukan tanggal yang valid` });
  }
  if (field === 'gramasi') return out(normalizeGramasi(text));
  if (LINK_FIELDS.has(field) || field === 'catatan' || field === 'catatan_sampel') return out(text);
  if (field === 'nama_produk' || field === 'no_batch') return out(norm(text));

  const choices = choicesFor(field, ctx);
  if (field === 'brand') {
    const b = matchChoice(text, BRANDS);
    if (!b) return out(null, { error: `Brand "${text}" tidak dikenal (pilihan: ${BRANDS.join(', ')})` });
    if (b !== ctx.brand) return out(b, { error: `Brand ${b} tidak sama dengan brand project ${ctx.brand}` });
    return out(b);
  }
  if (choices) {
    const c = matchChoice(text, choices);
    if (!c) return out(null, { error: `${fieldLabel(field)} "${text}" tidak ada di pilihan (${choices.join(', ')})` });
    return out(c);
  }
  return out(UPPER_FIELDS.has(field) ? norm(text) : text);
}

export interface NormalizedRow {
  line: number;
  /** sel per field yang dipetakan */
  cells: Partial<Record<ImportField, CellValue>>;
  /** nilai akhir yang terisi & valid (setelah master produk) */
  values: Partial<Record<ImportField, string>>;
  /** nilai pengisi dari master produk (hanya dipakai untuk data baru) */
  fromMaster: Partial<Record<'sediaan' | 'gramasi', string>>;
  product: Product | null;
  /** catatan normalisasi (mis. alias → nama resmi) */
  notes: string[];
  /** peringatan yang tidak menghalangi simpan (mis. gramasi beda master) */
  warnings: string[];
  /** alasan tidak valid */
  errors: string[];
}

export function normalizeRows(parsed: Pick<ParsedPaste, 'rows'>, maps: ColumnMap[], ctx: NormalizeContext): NormalizedRow[] {
  const mapped = maps.filter((m): m is ColumnMap & { field: ImportField } => m.field !== null);
  return parsed.rows.map(({ line, cells: raw }) => {
    const row: NormalizedRow = { line, cells: {}, values: {}, fromMaster: {}, product: null, notes: [], warnings: [], errors: [] };
    for (const m of mapped) {
      const cell = normalizeCell(m.field, raw[m.index], ctx);
      row.cells[m.field] = cell;
      if (cell.error) row.errors.push(cell.error);
      else if (cell.value !== null) row.values[m.field] = cell.value;
      if (cell.note) row.notes.push(`${fieldLabel(m.field)}: ${cell.note}`);
    }
    if (!row.values.nama_produk) {
      row.errors.unshift('Nama produk kosong');
      return row;
    }
    const product = findProduct(ctx.products, ctx.brand, row.values.nama_produk);
    row.product = product;
    if (product) {
      if (norm(product.nama) !== norm(row.values.nama_produk)) {
        row.notes.push(`Nama "${row.values.nama_produk}" disesuaikan ke nama resmi master produk: ${product.nama}`);
        row.values.nama_produk = product.nama;
        const c = row.cells.nama_produk!;
        row.cells.nama_produk = { ...c, value: product.nama, changed: true, note: 'alias master produk' };
      }
      if (!row.values.sediaan && product.sediaan) row.fromMaster.sediaan = product.sediaan;
      if (!row.values.gramasi && product.gramasi) row.fromMaster.gramasi = product.gramasi;
      const w = gramasiWarning(product, row.values.gramasi);
      if (w) row.warnings.push(w);
    }
    return row;
  });
}

// ------------------------------------------------------- classifying

export type CheckStatus = 'baru' | 'cocok' | 'perbarui' | 'proyek-lain' | 'ganda' | 'tidak-valid';

export const STATUS_ORDER: CheckStatus[] = ['perbarui', 'tidak-valid', 'proyek-lain', 'ganda', 'baru', 'cocok'];

export const STATUS_INFO: Record<CheckStatus, { label: string; section: string; tone: 'green' | 'gray' | 'yellow' | 'red' | 'blue' }> = {
  baru: { label: 'BARU', section: 'Data baru', tone: 'green' },
  cocok: { label: 'SUDAH COCOK', section: 'Sudah cocok (dilewati)', tone: 'gray' },
  perbarui: { label: 'PERLU DIPERBARUI', section: 'Perlu diperbarui', tone: 'blue' },
  'proyek-lain': { label: 'ADA DI PROJECT LAIN', section: 'Ada di project lain (dilewati)', tone: 'yellow' },
  ganda: { label: 'GANDA', section: 'Ganda di data kiriman (dilewati)', tone: 'yellow' },
  'tidak-valid': { label: 'TIDAK VALID', section: 'Tidak valid (dilewati)', tone: 'red' },
};

export interface FieldDiff {
  field: ImportField;
  label: string;
  web: string | null;
  kiriman: string;
}

export interface CheckedRow extends NormalizedRow {
  status: CheckStatus;
  reason: string;
  /** record di project tujuan yang cocok (cocok / perbarui) */
  existing: Item | null;
  diffs: FieldDiff[];
  /** lokasi batch yang sama di project lain */
  locations: string[];
}

/** Sama atau tidak, dengan aturan per jenis kolom (huruf besar/kecil & spasi diabaikan). */
export function sameValue(field: ImportField, web: string | null | undefined, kiriman: string | null | undefined): boolean {
  if (DATE_FIELDS.has(field)) return (web ?? '').slice(0, 10) === (kiriman ?? '');
  if (field === 'gramasi') return gramasiKey(web) === gramasiKey(kiriman);
  if (LINK_FIELDS.has(field)) return (web ?? '').trim() === (kiriman ?? '').trim();
  return norm(web) === norm(kiriman);
}

/** Kolom kiriman yang berbeda dari record web. Sel kiriman yang kosong tidak menghapus data web. */
export function diffRow(row: NormalizedRow, existing: Item): FieldDiff[] {
  const out: FieldDiff[] = [];
  for (const f of IMPORT_FIELDS) {
    const kiriman = row.values[f.field];
    if (!UPDATABLE.has(f.field) || kiriman === undefined) continue;
    const web = (existing[f.field as keyof Item] as string | null | undefined) ?? null;
    if (!sameValue(f.field, web, kiriman)) out.push({ field: f.field, label: f.label, web, kiriman });
  }
  return out;
}

export interface DbSnapshot {
  project: Pick<Project, 'id' | 'brand' | 'nama'>;
  projects: Pick<Project, 'id' | 'brand' | 'nama'>[];
  /** semua item di seluruh database */
  items: Item[];
}

export function classifyRows(rows: NormalizedRow[], db: DbSnapshot): CheckedRow[] {
  const { project } = db;
  const projectItems = db.items.filter((i) => i.project_id === project.id);
  const seen = new Map<string, number>();

  return rows.map((row): CheckedRow => {
    const base = { ...row, existing: null, diffs: [], locations: [] };
    if (row.errors.length) return { ...base, status: 'tidak-valid', reason: row.errors.join('; ') + '.' };

    const batch = batchKey(row.values.no_batch);
    const nama = norm(row.values.nama_produk);
    const key = batch ? `B|${batch}` : `N|${nama}`;
    const first = seen.get(key);
    if (first !== undefined) {
      return { ...base, status: 'ganda', reason: `Sama dengan baris ${first} di data kiriman (${batch ? `no batch ${batch}` : `produk ${nama} tanpa no batch`}).` };
    }
    seen.set(key, row.line);

    let existing: Item | null = null;
    const notes = [...row.notes];
    if (batch) {
      const matches = findBatchMatches(project.brand, batch, db.items, db.projects);
      const here = matches.filter((m) => m.item.project_id === project.id);
      const elsewhere = matches.filter((m) => m.item.project_id !== project.id).map(describeMatch);
      if (here.length) {
        existing = projectItems.find((i) => i.id === here[0].item.id) ?? null;
        if (here.length > 1) notes.push(`Batch ini tercatat ${here.length} kali di project tujuan; dibandingkan dengan yang pertama.`);
        if (elsewhere.length) notes.push(`Batch yang sama juga ada di ${elsewhere.join('; ')}.`);
      } else if (elsewhere.length) {
        return { ...base, locations: elsewhere, status: 'proyek-lain', reason: `Batch ${batch} sudah ada di ${elsewhere.join('; ')}.` };
      }
    } else {
      existing = projectItems.find((i) => !batchKey(i.no_batch) && norm(i.nama_produk) === nama) ?? null;
    }

    if (existing) {
      const diffs = diffRow(row, existing);
      if (!diffs.length) return { ...base, notes, existing, status: 'cocok', reason: 'Sudah ada di project ini dengan data yang sama.' };
      return { ...base, notes, existing, diffs, status: 'perbarui', reason: `Sudah ada di project ini, ${diffs.length} kolom berbeda: ${diffs.map((d) => d.label).join(', ')}.` };
    }

    const fill = Object.entries(row.fromMaster).map(([f, v]) => `${fieldLabel(f as ImportField)} diisi dari master produk: ${v}`);
    return {
      ...base,
      notes: [...notes, ...fill],
      status: 'baru',
      reason: batch ? 'Belum ada di database.' : 'Belum ada di project ini (tanpa no batch).',
    };
  });
}

export type StatusCounts = Record<CheckStatus, number> & { total: number };

export function summarize(rows: Pick<CheckedRow, 'status'>[]): StatusCounts {
  const c: StatusCounts = { total: rows.length, baru: 0, cocok: 0, perbarui: 0, 'proyek-lain': 0, ganda: 0, 'tidak-valid': 0 };
  for (const r of rows) c[r.status]++;
  return c;
}

/** "21 baris diperiksa · 15 sudah cocok · 6 baru · 0 perlu diperbarui · 0 tidak valid" (+ lainnya bila ada). */
export function summaryText(c: StatusCounts): string {
  const parts = [`${c.total} baris diperiksa`, `${c.cocok} sudah cocok`, `${c.baru} baru`, `${c.perbarui} perlu diperbarui`, `${c['tidak-valid']} tidak valid`];
  if (c['proyek-lain']) parts.push(`${c['proyek-lain']} ada di project lain`);
  if (c.ganda) parts.push(`${c.ganda} ganda`);
  return parts.join(' · ');
}

// ------------------------------------------------------------ payload

export type RowAction = 'lewati' | 'kiriman' | 'tinjau';

export const ACTION_LABEL: Record<RowAction, string> = {
  lewati: 'Lewati',
  kiriman: 'Gunakan data kiriman',
  tinjau: 'Tinjau manual',
};

export type ActionMap = Record<number, RowAction | undefined>;

export const actionOf = (actions: ActionMap, line: number): RowAction => actions[line] ?? 'lewati';

export interface ImportPayload {
  inserts: Partial<Item>[];
  updates: { id: string; changes: Partial<Item> }[];
  /** baris yang tidak disimpan */
  skipped: number;
  /** baris "perlu diperbarui" yang ditandai tinjau manual */
  review: CheckedRow[];
}

export function buildImportPayload(rows: CheckedRow[], actions: ActionMap, project: Pick<Project, 'brand'>): ImportPayload {
  const out: ImportPayload = { inserts: [], updates: [], skipped: 0, review: [] };
  for (const r of rows) {
    if (r.status === 'baru') {
      const ins: Partial<Item> = { ...r.fromMaster };
      for (const [f, v] of Object.entries(r.values) as [ImportField, string][]) if (f !== 'brand') (ins as Record<string, unknown>)[f] = v;
      ins.brand = project.brand;
      ins.sampel_pertinggal = (r.values.sampel_pertinggal as Item['sampel_pertinggal'] | undefined) ?? 'BELUM DICEK';
      out.inserts.push(ins);
    } else if (r.status === 'perbarui' && r.existing && actionOf(actions, r.line) === 'kiriman') {
      const changes: Partial<Item> = {};
      for (const d of r.diffs) (changes as Record<string, unknown>)[d.field] = d.kiriman;
      out.updates.push({ id: r.existing.id, changes });
    } else {
      out.skipped++;
      if (r.status === 'perbarui' && actionOf(actions, r.line) === 'tinjau') out.review.push(r);
    }
  }
  return out;
}

// ------------------------------------------------------------- report

function csvCell(v: string, delim: string): string {
  return /["\r\n]/.test(v) || v.includes(delim) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(rows: string[][], delim = ';'): string {
  return rows.map((r) => r.map((v) => csvCell(v ?? '', delim)).join(delim)).join('\r\n');
}

function actionText(r: CheckedRow, actions: ActionMap): string {
  if (r.status === 'baru') return 'Tambah';
  if (r.status === 'perbarui') return ACTION_LABEL[actionOf(actions, r.line)];
  return 'Lewati';
}

/**
 * Hasil pemeriksaan sebagai CSV (pemisah titik koma agar langsung terbuka per kolom
 * di Excel berbahasa Indonesia): semua baris dengan status, alasan, dan tindakannya.
 */
export function buildReportCsv(rows: CheckedRow[], actions: ActionMap, fields: ImportField[], delim = ';'): string {
  const head = ['Baris', 'Status', 'Keterangan', 'Tindakan', ...fields.map(fieldLabel), 'Perbedaan (data web → data kiriman)', 'Catatan normalisasi', 'Peringatan'];
  const body = rows.map((r) => [
    String(r.line),
    STATUS_INFO[r.status].label,
    r.reason,
    actionText(r, actions),
    ...fields.map((f) => r.values[f] ?? r.cells[f]?.original.trim() ?? ''),
    r.diffs.map((d) => `${d.label}: ${d.web ?? '(kosong)'} → ${d.kiriman}`).join('; '),
    r.notes.join('; '),
    r.warnings.join('; '),
  ]);
  return '﻿' + toCsv([head, ...body], delim);
}

// ------------------------------------------ sampel belum ada (Excel lama)
// Tabel sample_missing tidak dipakai lagi: "Sampel Belum Ada" = item dengan
// sampel_pertinggal TIDAK ADA / BELUM DICEK. Baris sheet SAMPLE_YANG_BELUM_ADA
// dicocokkan ke item (brand + no batch, di project mana pun) untuk ditandai TIDAK ADA.

export interface SampleCandidate {
  /** id item di database; null = item baru dari file yang sama (belum tersimpan) */
  id: string | null;
  brand: Brand;
  nama_produk: string;
  no_batch: string | null;
  /** lokasi untuk ditampilkan, mis. "AZH — SISIPAN 14" */
  location: string;
  sampel_pertinggal: string | null;
}

export type SampleMatchStatus = 'tandai' | 'sudah' | 'tidak-ditemukan' | 'tanpa-batch';

export interface SampleMatch {
  /** kunci unik baris sampel (urutan di sheet) */
  key: string;
  brand: Brand;
  nama_produk: string;
  no_batch: string | null;
  status: SampleMatchStatus;
  /** item dengan brand + no batch yang sama */
  matches: SampleCandidate[];
}

export const SAMPLE_MATCH_INFO: Record<SampleMatchStatus, { label: string; tone: 'blue' | 'gray' | 'yellow' }> = {
  tandai: { label: 'TANDAI TIDAK ADA', tone: 'blue' },
  sudah: { label: 'SUDAH TIDAK ADA', tone: 'gray' },
  'tidak-ditemukan': { label: 'ITEM TIDAK DITEMUKAN', tone: 'yellow' },
  'tanpa-batch': { label: 'TANPA NO BATCH', tone: 'yellow' },
};

export function matchMissingSamples(samples: { brand: Brand; nama_produk: string; no_batch: string | null }[], candidates: SampleCandidate[]): SampleMatch[] {
  const byKey = new Map<string, SampleCandidate[]>();
  for (const c of candidates) {
    const b = batchKey(c.no_batch);
    if (b) byKey.set(`${c.brand}|${b}`, [...(byKey.get(`${c.brand}|${b}`) ?? []), c]);
  }
  return samples.map((s, i) => {
    const b = batchKey(s.no_batch);
    const matches = b ? (byKey.get(`${s.brand}|${b}`) ?? []) : [];
    const status: SampleMatchStatus = !b ? 'tanpa-batch' : !matches.length ? 'tidak-ditemukan' : matches.every((m) => m.sampel_pertinggal === 'TIDAK ADA') ? 'sudah' : 'tandai';
    return { key: `s${i}`, brand: s.brand, nama_produk: s.nama_produk, no_batch: s.no_batch, status, matches };
  });
}

/**
 * Rencana penandaan untuk baris sampel yang dicentang: id item database yang
 * diubah ke TIDAK ADA, dan kunci "brand|batch" untuk item baru dari file
 * (diisi TIDAK ADA saat disisipkan).
 */
export function sampleMarkPlan(matches: SampleMatch[], checked: ReadonlySet<string>): { updateIds: string[]; newKeys: Set<string> } {
  const updateIds = new Set<string>();
  const newKeys = new Set<string>();
  for (const m of matches) {
    if (m.status !== 'tandai' || !checked.has(m.key)) continue;
    for (const c of m.matches) {
      if (c.sampel_pertinggal === 'TIDAK ADA') continue;
      if (c.id) updateIds.add(c.id);
      else newKeys.add(`${c.brand}|${batchKey(c.no_batch)}`);
    }
  }
  return { updateIds: [...updateIds], newKeys };
}
