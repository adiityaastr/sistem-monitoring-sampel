import { cellText, ITEM_COLUMNS, type ItemColumn } from './columns';
import { kelompokNumber } from './koding';
import { compareItems, parseBatchDate, STEP_ORDER, type Derived } from './rules';
import type { Item } from './types';

/**
 * Pengurutan tabel item menurut kolom. Tanpa pengurutan (null) tabel memakai
 * urutan bawaan: langkah berikutnya → nama produk → no batch.
 */

export type SortDir = 'asc' | 'desc';
export interface SortState {
  key: string;
  dir: SortDir;
}

interface Row {
  it: Item;
  d: Derived;
}

const collator = new Intl.Collator('id', { numeric: true, sensitivity: 'base' });

/** Nilai pembanding sebuah sel; null = kosong (selalu ditaruh paling bawah). */
export function sortValue(col: ItemColumn, it: Item, d: Derived): number | string | null {
  switch (col.key) {
    case 'tanggal_batch':
      return parseBatchDate(it.no_batch)?.getTime() ?? null;
    case 'langkah':
      return STEP_ORDER.indexOf(d.langkah);
    case 'kelompok_koding': {
      const n = kelompokNumber(it.kelompok_koding);
      return n ?? ((it.kelompok_koding ?? '').trim() || null);
    }
  }
  if (col.type === 'date' && col.field) return (it[col.field] as string | null) || null; // ISO YYYY-MM-DD → urut sebagai teks
  return cellText(col, it, d).trim() || null;
}

export function compareRows(col: ItemColumn, dir: SortDir) {
  return (a: Row, b: Row): number => {
    const va = sortValue(col, a.it, a.d);
    const vb = sortValue(col, b.it, b.d);
    // kosong selalu di bawah, apa pun arahnya
    if (va === null || vb === null) {
      if (va === vb) return compareItems(a.it, b.it);
      return va === null ? 1 : -1;
    }
    let c: number;
    if (typeof va === 'number' && typeof vb === 'number') c = va - vb;
    else if (typeof va === 'number') c = -1; // angka (KODING n) sebelum label lain
    else if (typeof vb === 'number') c = 1;
    else c = collator.compare(va, vb);
    if (c === 0) return compareItems(a.it, b.it);
    return dir === 'asc' ? c : -c;
  };
}

export function applySort<T extends Row>(rows: T[], sort: SortState | null): T[] {
  if (!sort) return rows;
  const col = ITEM_COLUMNS.find((c) => c.key === sort.key);
  if (!col) return rows;
  return [...rows].sort(compareRows(col, sort.dir));
}

/** Klik judul kolom: naik → turun → kembali ke urutan bawaan. */
export function nextSort(current: SortState | null, key: string): SortState | null {
  if (!current || current.key !== key) return { key, dir: 'asc' };
  if (current.dir === 'asc') return { key, dir: 'desc' };
  return null;
}

/** Label arah yang mudah dipahami untuk kolom tertentu. */
export function dirLabel(key: string, dir: SortDir): string {
  const col = ITEM_COLUMNS.find((c) => c.key === key);
  if (key === 'tanggal_batch' || col?.type === 'date') return dir === 'asc' ? 'Terlama dulu' : 'Terbaru dulu';
  if (key === 'langkah') return dir === 'asc' ? 'Awal → akhir' : 'Akhir → awal';
  if (key === 'kelompok_koding') return dir === 'asc' ? 'Kecil → besar' : 'Besar → kecil';
  return dir === 'asc' ? 'A → Z' : 'Z → A';
}

// ------------------------------------------------------------ umum (tabel lain)

/** Bandingkan dua nilai sel: kosong selalu di bawah, angka sebelum teks, teks pakai urutan alami. */
export function compareValues(va: number | string | null, vb: number | string | null, dir: SortDir): number {
  if (va === null || vb === null) return va === vb ? 0 : va === null ? 1 : -1;
  let c: number;
  if (typeof va === 'number' && typeof vb === 'number') c = va - vb;
  else if (typeof va === 'number') c = -1;
  else if (typeof vb === 'number') c = 1;
  else c = collator.compare(va, vb);
  return dir === 'asc' ? c : -c;
}

/** Urutkan baris apa pun memakai fungsi nilai per kolom; `tiebreak` = urutan bawaan. */
export function sortRecords<T>(
  rows: T[],
  sort: SortState | null,
  valueOf: (row: T, key: string) => number | string | null,
  tiebreak: (a: T, b: T) => number,
): T[] {
  const sorted = [...rows];
  if (!sort) return sorted.sort(tiebreak);
  return sorted.sort((a, b) => compareValues(valueOf(a, sort.key), valueOf(b, sort.key), sort.dir) || tiebreak(a, b));
}
