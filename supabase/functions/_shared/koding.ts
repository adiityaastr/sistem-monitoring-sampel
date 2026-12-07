// DIBUAT OTOMATIS dari src/lib oleh scripts/sync-mcp-shared.mjs — jangan diedit langsung.
import { langkahBerikutnya, norm, STEP, type RuleInput } from './rules.ts';

export const MAX_PER_KELOMPOK = 10;
export const KODING_PREFIX = 'KODING';

export interface KodingItem extends RuleInput {
  id: string;
  nama_produk: string;
  /** EPI / AZH. Satu kelompok koding hanya berisi satu brand. */
  brand?: string | null;
  kelompok_koding?: string | null;
}

/** Urutan brand saat membuat kelompok: EPI dulu, lalu AZH, lalu lainnya. */
const BRAND_ORDER = ['EPI', 'AZH'];
const brandRank = (b: string) => {
  const i = BRAND_ORDER.indexOf(b);
  return i === -1 ? BRAND_ORDER.length : i;
};

/** "KODING 3" → 3; selain format itu → null. */
export function kelompokNumber(label: string | null | undefined): number | null {
  const m = /^KODING\s*(\d+)$/.exec(norm(label));
  return m ? Number(m[1]) : null;
}

export function kelompokLabel(n: number): string {
  return `${KODING_PREFIX} ${n}`;
}

export function maxKelompokNumber(items: { kelompok_koding?: string | null }[]): number {
  return items.reduce((max, it) => Math.max(max, kelompokNumber(it.kelompok_koding) ?? 0), 0);
}

export interface KelompokOptions {
  /** kelompok berformat baku yang sudah dipakai di project, urut KODING 1, 2, … */
  labels: string[];
  /** kelompok baru berikutnya, mis. "KODING 4" */
  next: string;
}

/**
 * Pilihan kelompok untuk dropdown. Kelompok tidak pernah diketik manual
 * agar tidak ada kelompok "berbeda" karena salah tulis.
 *
 * Bila `brand` diisi, hanya kelompok milik brand itu yang ditawarkan
 * (kelompok koding tidak boleh mencampur EPI dan AZH). Nomor kelompok baru
 * tetap melanjutkan nomor terbesar di seluruh project.
 */
export function kelompokOptions(items: { kelompok_koding?: string | null; brand?: string | null }[], brand?: string): KelompokOptions {
  const nums = new Set<number>();
  for (const it of items) {
    if (brand && norm(it.brand) !== norm(brand)) continue;
    const n = kelompokNumber(it.kelompok_koding);
    if (n !== null) nums.add(n);
  }
  return { labels: [...nums].sort((a, b) => a - b).map(kelompokLabel), next: kelompokLabel(maxKelompokNumber(items) + 1) };
}

/** Brand-brand yang ada di sebuah kelompok (lebih dari satu = kelompok campuran). */
export function kelompokBrands(items: { kelompok_koding?: string | null; brand?: string | null }[], label: string): string[] {
  const key = norm(label);
  return [...new Set(items.filter((i) => norm(i.kelompok_koding) === key).map((i) => norm(i.brand)).filter(Boolean))].sort(
    (a, b) => brandRank(a) - brandRank(b),
  );
}

export interface GroupingResult {
  /** id item → label kelompok baru */
  assignments: Map<string, string>;
  /** kelompok yang terpaksa > 10 item (satu produk punya banyak batch) */
  oversized: string[];
}

const collator = new Intl.Collator('id', { numeric: true, sensitivity: 'base' });

/**
 * Kelompokkan otomatis item yang tahapnya SERAHKAN KE KODING dan belum
 * punya kelompok.
 *
 * - Satu kelompok hanya berisi satu brand (EPI dan AZH dikelompokkan terpisah,
 *   EPI dulu). Nomor kelompok tetap satu urutan untuk seluruh project.
 * - Maksimal 10 item per kelompok.
 * - Semua batch dengan nama_produk yang sama selalu di kelompok yang sama
 *   (kelompok boleh kurang dari 10). Bila satu produk punya > 10 batch,
 *   produk itu mendapat kelompok sendiri (dilaporkan di `oversized`).
 * - Bila produk itu sudah punya kelompok di antara item yang masih
 *   menunggu diserahkan ke koding, batch baru ikut ke kelompok tersebut.
 * - Nomor kelompok melanjutkan nomor terbesar yang sudah ada.
 *
 * `allItems` = seluruh item di project (untuk mencari nomor terakhir).
 */
export function autoGroupKoding(allItems: KodingItem[]): GroupingResult {
  const assignments = new Map<string, string>();
  const oversized: string[] = [];

  const pending = allItems.filter((it) => langkahBerikutnya(it) === STEP.SERAHKAN_KODING);

  // kunci produk = brand + nama produk, agar EPI & AZH tidak pernah sekelompok
  const productKey = (it: KodingItem) => `${norm(it.brand)}|${norm(it.nama_produk)}`;

  // kelompok yang sudah dipakai produk (hanya dari item yang belum diserahkan)
  const existingByProduct = new Map<string, string>();
  for (const it of pending) {
    const label = (it.kelompok_koding ?? '').trim();
    if (label && !existingByProduct.has(productKey(it))) {
      existingByProduct.set(productKey(it), norm(label));
    }
  }

  const ungrouped = pending.filter((it) => !(it.kelompok_koding ?? '').trim());

  // produk → batch-batchnya, urut nama produk lalu no batch
  const byProduct = new Map<string, KodingItem[]>();
  for (const it of ungrouped) {
    const key = productKey(it);
    const list = byProduct.get(key);
    if (list) list.push(it);
    else byProduct.set(key, [it]);
  }

  const products = [...byProduct.keys()].sort((a, b) => {
    const [ba, na] = a.split('|');
    const [bb, nb] = b.split('|');
    return brandRank(ba) - brandRank(bb) || collator.compare(ba, bb) || collator.compare(na, nb);
  });

  let next = maxKelompokNumber(allItems);
  let currentLabel: string | null = null;
  let currentCount = 0;
  let currentBrand: string | null = null;

  for (const product of products) {
    // ganti brand → selalu mulai kelompok baru
    const brand = product.split('|')[0];
    if (brand !== currentBrand) {
      currentBrand = brand;
      currentLabel = null;
      currentCount = 0;
    }
    const batch = byProduct.get(product)!.sort((a, b) => collator.compare(norm(a.no_batch), norm(b.no_batch)));

    const existing = existingByProduct.get(product);
    if (existing) {
      for (const it of batch) assignments.set(it.id, existing);
      continue;
    }

    if (batch.length > MAX_PER_KELOMPOK) {
      const label = kelompokLabel(++next);
      for (const it of batch) assignments.set(it.id, label);
      // kelompok penuh, mulai baru untuk produk berikutnya
      currentLabel = null;
      currentCount = 0;
      continue;
    }

    if (currentLabel === null || currentCount + batch.length > MAX_PER_KELOMPOK) {
      currentLabel = kelompokLabel(++next);
      currentCount = 0;
    }
    for (const it of batch) assignments.set(it.id, currentLabel);
    currentCount += batch.length;
  }

  // laporkan kelompok yang tersentuh dan isinya > 10
  const counts = new Map<string, number>();
  for (const it of pending) {
    const label = assignments.get(it.id) ?? norm(it.kelompok_koding);
    if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const touched = new Set(assignments.values());
  for (const [label, n] of counts) {
    if (touched.has(label) && n > MAX_PER_KELOMPOK) oversized.push(label);
  }
  oversized.sort(compareKelompok);

  return { assignments, oversized };
}

/** Urutkan label kelompok: KODING 1, KODING 2, ..., lalu label lain. */
export function compareKelompok(a: string, b: string): number {
  const na = kelompokNumber(a);
  const nb = kelompokNumber(b);
  if (na !== null && nb !== null) return na - nb;
  if (na !== null) return -1;
  if (nb !== null) return 1;
  return collator.compare(a, b);
}
