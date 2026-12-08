/**
 * Dashboard kualitas data (rencana §14–15). Semua fungsi murni: data masuk,
 * indikator keluar, agar mudah diuji dan bisa dipakai ulang (mis. MCP).
 */
import { formatIsoDate } from './columns';
import type { DeletedRecord } from './globalSearch';
import { gramasiWarning, findProduct } from './products';
import { batchKey, projectLabel } from './project';
import { langkahBerikutnya, norm, STEP, STEP_ORDER, type Step } from './rules';
import type { Brand, Item, Product, Project, Transaction } from './types';

export type Severity = 'merah' | 'kuning' | 'abu';

export const SEVERITY_LABEL: Record<Severity, string> = {
  merah: 'Bermasalah',
  kuning: 'Perlu tindakan',
  abu: 'Info',
};

const SEVERITY_RANK: Record<Severity, number> = { merah: 0, kuning: 1, abu: 2 };

/** Satu data yang terdampak indikator, lengkap dengan lokasinya. */
export interface QualityRow {
  id: string;
  brand: Brand | null;
  /** nama produk / nama project / label transaksi */
  judul: string;
  noBatch: string | null;
  /** lokasi data, mis. "AZH — SISIPAN 14" */
  lokasi: string;
  projectId: string | null;
  /** keterangan masalahnya */
  detail?: string;
  /** tautan ke data (null = tidak ada halaman tujuan) */
  href: string | null;
}

export interface QualityGroup {
  label: string;
  rows: QualityRow[];
}

export interface Indicator {
  key: string;
  label: string;
  /** penjelasan singkat aturan indikator */
  keterangan: string;
  severity: Severity;
  /** jumlah item (atau kelompok untuk batch duplikat) yang terdampak */
  count: number;
  rows: QualityRow[];
  /** hanya untuk indikator berkelompok (batch duplikat) */
  groups?: QualityGroup[];
}

export interface QualityInput {
  projects: Project[];
  items: Item[];
  products: Product[];
  deleted: DeletedRecord[];
  transactions: Transaction[];
  now: Date;
  /** filter brand ('' = semua) */
  brand?: Brand | '';
  /** filter project ('' = semua) */
  projectId?: string;
}

const DAY = 86_400_000;
export const PERTINGGAL_LAMA_HARI = 30;
export const RIWAYAT_HARI = 30;
export const TENGGAT_HARI = 7;

const isSudah = (v: string | null | undefined) => norm(v) === 'SUDAH';
const filled = (v: string | null | undefined) => (v ?? '').trim() !== '';

/** created_at tidak selalu ada di tipe Item, jadi dibaca dengan aman. */
export function itemCreatedAt(item: Item): string | null {
  return (item as { created_at?: string | null }).created_at ?? null;
}

function parseTime(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Selisih hari kalender dari `now` ke tanggal YYYY-MM-DD (negatif = sudah lewat). null bila tidak valid. */
export function daysUntil(dateStr: string | null | undefined, now: Date): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr ?? '');
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Math.round((d - startOfDay(now)) / DAY);
}

/** Item dianggap selesai bila kolom Selesai = SUDAH atau sampel sudah jadi. */
export function isItemDone(item: Item): boolean {
  return isSudah(item.selesai) || langkahBerikutnya(item) === STEP.SELESAI;
}

export interface Progress {
  selesai: number;
  total: number;
  /** 0–100, dibulatkan */
  persen: number;
}

export function progressOf(items: Item[]): Progress {
  const selesai = items.filter(isItemDone).length;
  return { selesai, total: items.length, persen: items.length ? Math.round((selesai / items.length) * 100) : 0 };
}

export function itemHref(item: Pick<Item, 'project_id' | 'no_batch' | 'nama_produk'>): string {
  const q = (item.no_batch ?? '').trim() || item.nama_produk;
  return `/project/${item.project_id}?cari=${encodeURIComponent(q)}`;
}

function itemRow(item: Item, byId: Map<string, Project>, detail?: string): QualityRow {
  const p = byId.get(item.project_id);
  return {
    id: item.id,
    brand: item.brand,
    judul: item.nama_produk || '(tanpa nama produk)',
    noBatch: item.no_batch,
    lokasi: p ? projectLabel(p) : 'Project tidak ditemukan',
    projectId: item.project_id,
    detail,
    href: p ? itemHref(item) : null,
  };
}

/** Daftar pertentangan status pada satu item (kosong = tidak ada). */
export function statusConflicts(item: Item): string[] {
  const out: string[] = [];
  const sampel = norm(item.status_sampel);
  if (isSudah(item.selesai) && sampel !== 'SAMPEL JADI') {
    out.push(`Selesai = SUDAH tapi status sampel ${sampel || 'kosong'}`);
  }
  if (item.sampel_pertinggal === 'ADA' && (!sampel || sampel === 'BELUM DIBUAT')) {
    out.push(`Sampel pertinggal ADA tapi status sampel ${sampel || 'kosong'}`);
  }
  if (isSudah(item.diserahkan_ke_produksi) && !isSudah(item.koding_kemasan)) {
    out.push('Sudah diserahkan ke produksi tapi koding kemasan belum');
  }
  if (!isSudah(item.diserahkan_ke_koding) && filled(item.tanggal_diserahkan_koding)) {
    out.push(`Belum diserahkan ke koding tapi tanggal serah koding terisi (${formatIsoDate(item.tanggal_diserahkan_koding)})`);
  }
  if (!isSudah(item.diserahkan_ke_koding) && filled(item.tanggal_terima_koding)) {
    out.push(`Belum diserahkan ke koding tapi tanggal terima koding terisi (${formatIsoDate(item.tanggal_terima_koding)})`);
  }
  if (!isSudah(item.diserahkan_ke_produksi) && filled(item.tanggal_diserahkan)) {
    out.push(`Belum diserahkan ke produksi tapi tanggal serah produksi terisi (${formatIsoDate(item.tanggal_diserahkan)})`);
  }
  if (filled(item.tanggal_terima_produksi) && sampel !== 'SAMPEL JADI') {
    out.push(`Tanggal terima sampel terisi (${formatIsoDate(item.tanggal_terima_produksi)}) tapi status sampel ${sampel || 'kosong'}`);
  }
  return out;
}

/**
 * Kelompok batch duplikat: brand + no batch baku yang sama di lebih dari satu item
 * (di project mana pun). Batch kosong tidak dihitung.
 */
export function duplicateBatchGroups(items: Item[]): Item[][] {
  const map = new Map<string, Item[]>();
  for (const it of items) {
    const k = batchKey(it.no_batch);
    if (!k) continue;
    const key = `${it.brand}|${k}`;
    const list = map.get(key);
    if (list) list.push(it);
    else map.set(key, [it]);
  }
  return [...map.values()].filter((g) => g.length > 1);
}

function matchesFilter(brand: Brand | null | undefined, projectId: string | null | undefined, f: Pick<QualityInput, 'brand' | 'projectId'>): boolean {
  if (f.brand && brand && brand !== f.brand) return false;
  if (f.brand && !brand) return false;
  if (f.projectId && projectId !== f.projectId) return false;
  return true;
}

/** Hitung semua indikator kualitas data. Indikator dengan jumlah 0 tetap dikembalikan. */
export function computeQuality(input: QualityInput): Indicator[] {
  const { now } = input;
  const nowMs = now.getTime();
  const byId = new Map(input.projects.map((p) => [p.id, p]));
  const items = input.items.filter((i) => matchesFilter(i.brand, i.project_id, input));
  const projects = input.projects.filter((p) => matchesFilter(p.brand, p.id, input));
  const out: Indicator[] = [];

  const simple = (key: string, label: string, keterangan: string, severity: Severity, pick: (i: Item) => string | boolean | null | undefined) => {
    const rows: QualityRow[] = [];
    for (const it of items) {
      const d = pick(it);
      if (d) rows.push(itemRow(it, byId, typeof d === 'string' ? d : undefined));
    }
    out.push({ key, label, keterangan, severity, count: rows.length, rows });
  };

  // 1. batch duplikat (dicari di semua item brand itu, ditampilkan bila menyentuh filter)
  const groups = duplicateBatchGroups(input.items.filter((i) => !input.brand || i.brand === input.brand))
    .filter((g) => !input.projectId || g.some((i) => i.project_id === input.projectId))
    .map<QualityGroup>((g) => ({
      label: `${g[0].brand} · ${batchKey(g[0].no_batch)} (${g.length} item)`,
      rows: g.map((it) => itemRow(it, byId)),
    }));
  out.push({
    key: 'batch_duplikat',
    label: 'Batch duplikat',
    keterangan: 'Brand + no batch yang sama tercatat lebih dari sekali (di project mana pun).',
    severity: 'merah',
    count: groups.length,
    rows: groups.flatMap((g) => g.rows),
    groups,
  });

  // 2. data tidak lengkap
  simple('tanpa_batch', 'Tanpa no batch', 'No batch adalah identitas utama batch.', 'merah', (i) => !filled(i.no_batch));
  simple('tanpa_gramasi', 'Produk tanpa gramasi', 'Kolom gramasi kosong.', 'kuning', (i) => !filled(i.gramasi));
  simple('tanpa_cpb', 'Tanpa Tanggal CPB', 'Kolom Tanggal CPB kosong.', 'kuning', (i) => !filled(i.tanggal_cpb));
  simple('tanpa_pic', 'Tanpa PIC', 'Belum ada penanggung jawab.', 'kuning', (i) => !filled(i.pic));
  simple(
    'tanpa_file_kemasan',
    'Tanpa link file kemasan',
    'Kebutuhan bukan TIDAK PERLU, tapi link file kemasan kosong.',
    'kuning',
    (i) => norm(i.kebutuhan) !== 'TIDAK PERLU' && !filled(i.file_kemasan) && `Kebutuhan: ${norm(i.kebutuhan) || 'belum ditentukan'}`,
  );

  // 3. master produk
  simple('gramasi_beda_master', 'Gramasi berbeda dari master produk', 'Gramasi item tidak sama dengan standar di master produk.', 'kuning', (i) =>
    gramasiWarning(findProduct(input.products, i.brand, i.nama_produk), i.gramasi),
  );
  simple('produk_tanpa_master', 'Produk belum ada di master', 'Nama produk tidak cocok dengan nama resmi atau alias di master produk brand-nya.', 'abu', (i) =>
    filled(i.nama_produk) && !findProduct(input.products, i.brand, i.nama_produk),
  );

  // 4. konsistensi project
  simple('tanpa_project', 'Item tanpa project', 'Project item tidak ditemukan (terhapus atau tidak bisa diakses).', 'merah', (i) => !byId.has(i.project_id));
  simple('brand_beda', 'Brand item berbeda dari project', 'Satu project hanya untuk satu brand.', 'merah', (i) => {
    const p = byId.get(i.project_id);
    return !!p && p.brand !== i.brand && `Brand item ${i.brand}, project ${p.brand}`;
  });

  // 5. status bertentangan
  simple('status_bertentangan', 'Status saling bertentangan', 'Kombinasi status/tanggal yang tidak masuk akal.', 'merah', (i) => statusConflicts(i).join('; '));

  // 6. sampel pertinggal belum dicek terlalu lama
  simple(
    'pertinggal_lama',
    `Sampel pertinggal belum dicek > ${PERTINGGAL_LAMA_HARI} hari`,
    'Status sampel pertinggal masih BELUM DICEK sejak item dibuat.',
    'kuning',
    (i) => {
      if (i.sampel_pertinggal !== 'BELUM DICEK') return false;
      const t = parseTime(itemCreatedAt(i));
      if (t === null) return false;
      const hari = Math.floor((nowMs - t) / DAY);
      return hari > PERTINGGAL_LAMA_HARI && `Dibuat ${hari} hari lalu`;
    },
  );

  // 7. data terhapus 30 hari terakhir (belum dipulihkan)
  const batasRiwayat = nowMs - RIWAYAT_HARI * DAY;
  const deletedRows: QualityRow[] = input.deleted
    .filter((d) => !d.restored_at)
    .filter((d) => (parseTime(d.deleted_at) ?? 0) >= batasRiwayat)
    .filter((d) => {
      const brand = (d.data?.brand as Brand | undefined) ?? (d.project_id ? byId.get(d.project_id)?.brand : undefined) ?? null;
      const pid = d.table_name === 'projects' ? d.record_id : (d.project_id ?? (d.data?.project_id as string | undefined) ?? null);
      return matchesFilter(brand, pid, input);
    })
    .map((d) => {
      const data = d.data ?? {};
      const brand = (data.brand as Brand | undefined) ?? null;
      const jenis = d.table_name === 'items' ? 'Item' : d.table_name === 'projects' ? 'Project' : d.table_name === 'products' ? 'Produk' : d.table_name;
      return {
        id: d.id,
        brand,
        judul: String(data.nama_produk ?? data.nama ?? d.record_id ?? '(tanpa nama)'),
        noBatch: (data.no_batch as string | undefined) ?? null,
        lokasi: d.project_nama || (d.table_name === 'products' ? 'Master produk' : '—'),
        projectId: d.project_id ?? null,
        detail: `${jenis} dihapus ${formatIsoDate(d.deleted_at)} oleh ${d.deleted_by}${d.alasan ? ` — ${d.alasan}` : ''}`,
        href: '/arsip',
      };
    });
  out.push({
    key: 'terhapus_30',
    label: `Data terhapus ${RIWAYAT_HARI} hari terakhir`,
    keterangan: 'Bisa dipulihkan dari menu Arsip.',
    severity: 'abu',
    count: deletedRows.length,
    rows: deletedRows,
  });

  // 8. transaksi di-rollback 30 hari terakhir
  const rbRows: QualityRow[] = input.transactions
    .filter((t) => t.status === 'DIBATALKAN')
    .filter((t) => (parseTime(t.rolled_back_at ?? t.created_at) ?? 0) >= batasRiwayat)
    .filter((t) => matchesFilter(t.brand ?? (t.project_id ? byId.get(t.project_id)?.brand : null), t.project_id, input))
    .map((t) => {
      const p = t.project_id ? byId.get(t.project_id) : undefined;
      return {
        id: t.id,
        brand: t.brand,
        judul: t.label || t.jenis,
        noBatch: null,
        lokasi: p ? projectLabel(p) : t.brand ?? 'Semua brand',
        projectId: t.project_id,
        detail: `${t.jenis} (${t.jumlah} baris) dibatalkan ${formatIsoDate(t.rolled_back_at ?? t.created_at)}${t.rolled_back_by ? ` oleh ${t.rolled_back_by}` : ''}`,
        href: '/transaksi',
      };
    });
  out.push({
    key: 'rollback_30',
    label: `Transaksi di-rollback ${RIWAYAT_HARI} hari terakhir`,
    keterangan: 'Impor atau ubah massal yang dibatalkan.',
    severity: 'abu',
    count: rbRows.length,
    rows: rbRows,
  });

  // 9. project lewat / mendekati tenggat
  let adaLewat = false;
  const tenggatRows: QualityRow[] = [];
  for (const p of projects) {
    if (isSudah(p.project_selesai)) continue;
    const hari = daysUntil(p.tenggat, now);
    if (hari === null || hari > TENGGAT_HARI) continue;
    if (hari < 0) adaLewat = true;
    const prog = progressOf(input.items.filter((i) => i.project_id === p.id));
    const kapan = hari < 0 ? `Lewat ${-hari} hari` : hari === 0 ? 'Tenggat hari ini' : `${hari} hari lagi`;
    tenggatRows.push({
      id: p.id,
      brand: p.brand,
      judul: projectLabel(p),
      noBatch: null,
      lokasi: projectLabel(p),
      projectId: p.id,
      detail: `${kapan} (${formatIsoDate(p.tenggat)}) · progres ${prog.persen}% (${prog.selesai}/${prog.total})`,
      href: `/project/${p.id}`,
    });
  }
  out.push({
    key: 'tenggat',
    label: 'Project lewat / mendekati tenggat',
    keterangan: `Tenggat ≤ ${TENGGAT_HARI} hari lagi atau sudah lewat, project belum selesai.`,
    severity: adaLewat ? 'merah' : 'kuning',
    count: tenggatRows.length,
    rows: tenggatRows,
  });

  return out;
}

/** Urutan tampilan: yang bermasalah dulu, lalu tingkat keparahan, lalu urutan asli. */
export function sortIndicators(list: Indicator[]): Indicator[] {
  return list
    .map((ind, i) => ({ ind, i }))
    .sort((a, b) => Number(b.ind.count > 0) - Number(a.ind.count > 0) || SEVERITY_RANK[a.ind.severity] - SEVERITY_RANK[b.ind.severity] || a.i - b.i)
    .map((x) => x.ind);
}

// ---------------------------------------------------------------------
// Dashboard per brand (rencana §14)
// ---------------------------------------------------------------------

/** Item dianggap tidak lengkap bila salah satu kolom inti kosong. */
export function isIncomplete(item: Item): boolean {
  return !filled(item.nama_produk) || !filled(item.no_batch) || !filled(item.gramasi) || !filled(item.tanggal_cpb) || !filled(item.pic);
}

export interface BrandSummary {
  brand: Brand;
  projectAktif: number;
  totalItem: number;
  belumDicek: number;
  sampelTidakAda: number;
  tidakLengkap: number;
  perLangkah: Record<Step, number>;
  progres: Progress;
}

/**
 * Ringkasan satu brand. Dihitung dari project yang belum selesai
 * (atau hanya project tertentu bila `projectId` diisi).
 */
export function brandSummary(projects: Project[], items: Item[], brand: Brand, projectId?: string): BrandSummary {
  const scope = projects.filter((p) => p.brand === brand && (projectId ? p.id === projectId : !isSudah(p.project_selesai)));
  const ids = new Set(scope.map((p) => p.id));
  const list = items.filter((i) => i.brand === brand && ids.has(i.project_id));
  const perLangkah = Object.fromEntries(STEP_ORDER.map((s) => [s, 0])) as Record<Step, number>;
  for (const it of list) perLangkah[langkahBerikutnya(it)]++;
  return {
    brand,
    projectAktif: scope.filter((p) => !isSudah(p.project_selesai)).length,
    totalItem: list.length,
    belumDicek: list.filter((i) => i.sampel_pertinggal === 'BELUM DICEK').length,
    sampelTidakAda: list.filter((i) => i.sampel_pertinggal === 'TIDAK ADA').length,
    tidakLengkap: list.filter(isIncomplete).length,
    perLangkah,
    progres: progressOf(list),
  };
}

export interface PicLoad {
  pic: string;
  total: number;
  perBrand: Record<Brand, number>;
}

export const TANPA_PIC = 'Tanpa PIC';

/** Beban kerja per PIC: item yang belum selesai, terbanyak dulu. */
export function picWorkload(items: Item[]): PicLoad[] {
  const map = new Map<string, PicLoad>();
  for (const it of items) {
    if (isItemDone(it)) continue;
    const pic = (it.pic ?? '').trim() || TANPA_PIC;
    const key = norm(pic);
    let row = map.get(key);
    if (!row) {
      row = { pic, total: 0, perBrand: { AZH: 0, EPI: 0 } };
      map.set(key, row);
    }
    row.total++;
    row.perBrand[it.brand] = (row.perBrand[it.brand] ?? 0) + 1;
  }
  return [...map.values()].sort((a, b) => Number(a.pic === TANPA_PIC) - Number(b.pic === TANPA_PIC) || b.total - a.total || a.pic.localeCompare(b.pic, 'id'));
}
