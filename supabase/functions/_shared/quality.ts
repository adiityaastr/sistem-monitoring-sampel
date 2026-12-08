// =====================================================================
// Impor terkendali, perbandingan data, duplikat, dan kualitas data
// (rencana §6, §7, §9, §15, §22) untuk server MCP & REST API.
// - validate_import / preview_import: BACA-SAJA (klasifikasi + payload).
// - commit_import: satu panggilan import_items = SATU transaksi tercatat
//   (bisa di-rollback). Butuh kunci berizin tulis + izin anggota 'impor'.
// - find_duplicates, compare_records, get_data_quality_summary,
//   get_missing_fields: BACA-SAJA, hanya brand yang boleh diakses.
// =====================================================================

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import { derive, langkahBerikutnya, norm, sortItems } from "./rules.ts";
import {
  type Akses,
  assertBrand,
  brandFilter,
  check,
  fetchAllItems,
  fetchDeletedRecords,
  fetchProducts,
  fetchProjectsList,
  findProduct,
  formatWib,
  InputError,
  itemView,
  type Json,
  type KeyOwner,
  projectLabel,
  requireIzin,
  requireWrite,
  resolveProject,
  type Row,
  sameGramasi,
  transactionView,
  TX_COLS,
  bolehBrand,
  bolehBrandAtauKosong,
} from "./monitoring.ts";
import {
  applyMaster,
  asArray,
  blankValue,
  buildPatch,
  callRpc,
  fetchBrandBatches,
  fetchItemsByIds,
  ITEM_ALIASES,
  ITEM_DEFAULTS,
  ITEM_FIELDS,
  loadOptions,
  normalizeValue,
  type Options,
  pencatat,
  PESAN_PRATINJAU,
  PESAN_TRANSAKSI,
  type Sumber,
} from "./mutations.ts";

export const MAX_IMPORT = 500;
const HARI_30 = 30 * 24 * 3600_000;

const clamp = (v: unknown, bawaan: number, max: number) => Math.min(Math.max(Math.trunc(Number(v)) || bawaan, 1), max);
const hasValue = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== "";

const DATE_FIELDS = new Set(["tanggal_cpb", "tanggal_diserahkan_koding", "tanggal_terima_koding", "tanggal_diserahkan", "tanggal_terima_produksi"]);

/** Sama atau tidak, per jenis kolom (huruf besar/kecil & spasi diabaikan; sama dengan aplikasi). */
export function sameField(field: string, web: unknown, kiriman: unknown): boolean {
  const w = web == null ? "" : String(web);
  const k = kiriman == null ? "" : String(kiriman);
  if (DATE_FIELDS.has(field)) return w.slice(0, 10) === k.slice(0, 10);
  if (field === "gramasi") return sameGramasi(w, k);
  if (field === "file_kemasan") return w.trim() === k.trim();
  return norm(w) === norm(k);
}

/** Ringkasan item untuk contoh/lokasi. */
function briefItem(i: Row, labels: Map<string, string>, extra: Json = {}): Json {
  const label = labels.get(i.project_id) ?? null;
  return {
    id: i.id,
    jenis_record: "item",
    status_record: "aktif",
    brand: i.brand,
    project: label,
    lokasi: label,
    project_id: i.project_id,
    nama_produk: i.nama_produk,
    no_batch: i.no_batch ?? null,
    gramasi: i.gramasi ?? null,
    tanggal_cpb: i.tanggal_cpb ?? null,
    pic: i.pic ?? null,
    status_sampel: i.status_sampel ?? null,
    sampel_pertinggal: i.sampel_pertinggal ?? null,
    selesai: i.selesai ?? null,
    langkah_berikutnya: langkahBerikutnya(i),
    dibuat_pada: i.created_at ?? null,
    diubah_oleh: i.updated_by ?? null,
    diubah_pada: i.updated_at ?? null,
    ...extra,
  };
}

/**
 * Normalisasi satu baris kiriman (seperti add_items): alias → nama resmi, isi dari master, validasi pilihan.
 * Sel kosong = tidak diisi. dariMaster = kolom yang diisi dari master produk (hanya untuk data baru,
 * tidak dibandingkan dengan data web).
 */
function normalizeRow(raw: unknown, brand: string, products: Row[], options: Options): { patch: Record<string, string | null>; notes: string[]; dariMaster: Set<string> } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InputError("Baris harus berupa objek {kolom: nilai}.");
  const { brand: rowBrand, ...rest } = raw as Json;
  if (hasValue(rowBrand)) {
    const b = normalizeValue("brand", { kind: "brand" }, rowBrand, options);
    if (b !== brand) throw new InputError(`Brand ${b} berbeda dengan brand tujuan ${brand}.`);
  }
  const filled = Object.fromEntries(Object.entries(rest).filter(([, v]) => !blankValue(v)));
  const master = applyMaster(filled, products, brand, options);
  const patch = buildPatch({ nama_produk: master.input.nama_produk, ...master.input }, ITEM_FIELDS, options, ITEM_ALIASES);
  const dariMaster = new Set(["sediaan", "gramasi"].filter((k) => blankValue(filled[k]) && !blankValue(master.input[k])));
  return { patch, notes: master.notes(patch), dariMaster };
}

// ------------------------------------------------------------ impor

export type StatusImpor = "baru" | "sudah cocok" | "perlu diperbarui" | "ada di project lain" | "ganda di input" | "tidak valid";
const STATUS_KEY: Record<StatusImpor, string> = {
  baru: "baru",
  "sudah cocok": "sudah_cocok",
  "perlu diperbarui": "perlu_diperbarui",
  "ada di project lain": "ada_di_project_lain",
  "ganda di input": "ganda_di_input",
  "tidak valid": "tidak_valid",
};

interface BarisImpor {
  urutan: number;
  status: StatusImpor;
  alasan: string;
  nama_produk: string | null;
  no_batch: string | null;
  item_web?: { id: string; project: string | null };
  perbedaan?: { kolom: string; data_web: unknown; data_kiriman: unknown }[];
  lokasi?: Json[];
  peringatan?: string[];
  /** isian yang akan ditambahkan (status baru) */
  insert?: Row;
}

interface HasilKlasifikasi {
  project: Row;
  label: string;
  baris: BarisImpor[];
}

async function classifyImport(db: SupabaseClient, who: KeyOwner, args: Json): Promise<HasilKlasifikasi> {
  const p = await resolveProject(db, who, args.project, args.brand);
  assertBrand(who, p.brand);
  const label = projectLabel(p);
  const list = asArray(args.rows, "rows", MAX_IMPORT);
  const izinkanLintas = args.izinkan_duplikat_lintas_proyek === true;
  const options = await loadOptions(db);
  const [projectItems, brandItems, projects, products] = await Promise.all([
    fetchAllItems(db, who, p.id),
    fetchBrandBatches(db, p.brand),
    fetchProjectsList(db, who),
    fetchProducts(db, who, p.brand),
  ]);
  const labels = new Map(projects.map((x) => [x.id, projectLabel(x)]));
  const byId = new Map(projectItems.map((i) => [i.id, i]));
  const byBatch = new Map<string, Row[]>();
  for (const i of brandItems) {
    const k = norm(i.no_batch);
    if (k) byBatch.set(k, [...(byBatch.get(k) ?? []), i]);
  }
  const loc = (i: Row) => ({ id: i.id, project: labels.get(i.project_id) ?? "project lain", nama_produk: i.nama_produk, no_batch: i.no_batch });
  const seen = new Map<string, number>();

  const baris = list.map((raw, urutan): BarisImpor => {
    let patch: Record<string, string | null>;
    let notes: string[];
    let dariMaster: Set<string>;
    try {
      ({ patch, notes, dariMaster } = normalizeRow(raw, p.brand, products, options));
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      const r = raw && typeof raw === "object" ? (raw as Json) : {};
      return { urutan, status: "tidak valid", alasan: e.message, nama_produk: hasValue(r.nama_produk) ? norm(String(r.nama_produk)) : null, no_batch: hasValue(r.no_batch) ? norm(String(r.no_batch)) : null };
    }
    const base = { urutan, nama_produk: patch.nama_produk ?? null, no_batch: patch.no_batch ?? null };
    const batch = norm(patch.no_batch);
    const nama = norm(patch.nama_produk);
    const key = batch ? `B|${batch}` : `N|${nama}`;
    const first = seen.get(key);
    if (first !== undefined) {
      return { ...base, status: "ganda di input", alasan: `Sama dengan baris urutan ${first} di data kiriman (${batch ? `no batch ${batch}` : `produk ${nama} tanpa no batch`}).` };
    }
    seen.set(key, urutan);

    let existing: Row | undefined;
    const peringatan = [...notes];
    if (batch) {
      const matches = byBatch.get(batch) ?? [];
      const here = matches.filter((m) => m.project_id === p.id);
      const elsewhere = matches.filter((m) => m.project_id !== p.id);
      if (here.length) {
        existing = byId.get(here[0].id);
        if (here.length > 1) peringatan.push(`Batch ini tercatat ${here.length} kali di project tujuan; dibandingkan dengan yang pertama.`);
        if (elsewhere.length) peringatan.push(`Batch yang sama juga ada di ${elsewhere.map((m) => `${loc(m).project} (${m.nama_produk})`).join("; ")}.`);
      } else if (elsewhere.length) {
        const lokasi = elsewhere.map(loc);
        const teks = lokasi.map((l) => `${l.project} (${l.nama_produk})`).join("; ");
        if (!izinkanLintas) {
          return { ...base, status: "ada di project lain", alasan: `Batch ${batch} sudah ada di ${teks}.`, lokasi, ...(peringatan.length ? { peringatan } : {}) };
        }
        peringatan.push(`Ditambahkan walau batch ini sudah ada di ${teks} (izinkan_duplikat_lintas_proyek=true).`);
      }
    } else {
      existing = projectItems.find((i) => !norm(i.no_batch) && norm(i.nama_produk) === nama);
    }

    if (existing) {
      const perbedaan = Object.entries(patch)
        .filter(([k, v]) => v !== null && !dariMaster.has(k) && !sameField(k, existing![k], v))
        .map(([kolom, v]) => ({ kolom, data_web: existing![kolom] ?? null, data_kiriman: v }));
      const item_web = { id: existing.id, project: label };
      const extra = peringatan.length ? { peringatan } : {};
      if (!perbedaan.length) return { ...base, status: "sudah cocok", alasan: "Sudah ada di project ini dengan data yang sama.", item_web, ...extra };
      return {
        ...base,
        status: "perlu diperbarui",
        alasan: `Sudah ada di project ini, ${perbedaan.length} kolom berbeda: ${perbedaan.map((d) => d.kolom).join(", ")}.`,
        item_web,
        perbedaan,
        ...extra,
      };
    }
    return {
      ...base,
      status: "baru",
      alasan: batch ? "Belum ada di database." : "Belum ada di project ini (tanpa no batch).",
      insert: { ...ITEM_DEFAULTS, ...patch, brand: p.brand },
      ...(peringatan.length ? { peringatan } : {}),
    };
  });
  return { project: p, label, baris };
}

function hitung(baris: BarisImpor[]): Record<string, number> {
  const c: Record<string, number> = { total: baris.length, baru: 0, sudah_cocok: 0, perlu_diperbarui: 0, ada_di_project_lain: 0, ganda_di_input: 0, tidak_valid: 0 };
  for (const b of baris) c[STATUS_KEY[b.status]]++;
  return c;
}

const ringkasanText = (c: Record<string, number>) =>
  [
    `${c.total} baris diperiksa`,
    `${c.sudah_cocok} sudah cocok`,
    `${c.baru} baru`,
    `${c.perlu_diperbarui} perlu diperbarui`,
    `${c.tidak_valid} tidak valid`,
    ...(c.ada_di_project_lain ? [`${c.ada_di_project_lain} ada di project lain`] : []),
    ...(c.ganda_di_input ? [`${c.ganda_di_input} ganda di input`] : []),
  ].join(" · ");

/** Pilihan baris "perlu diperbarui" yang diterapkan: daftar no batch / id item / nomor urutan, atau 'semua'. Bawaan: tidak ada. */
function pilihPerbarui(v: unknown): (b: BarisImpor) => boolean {
  if (v === undefined || v === null) return () => false;
  if (typeof v === "string" && norm(v) === "SEMUA") return () => true;
  if (!Array.isArray(v)) throw new InputError("'perbarui' harus berupa daftar no batch / id item / nomor urutan baris, atau 'semua'.");
  const keys = new Set(v.filter((x) => typeof x === "string").map((x) => norm(x)));
  const nums = new Set(v.filter((x) => typeof x === "number"));
  return (b) => (b.no_batch !== null && keys.has(norm(b.no_batch))) || (!!b.item_web && keys.has(norm(b.item_web.id))) || nums.has(b.urutan);
}

function payloadOf(baris: BarisImpor[], perbarui: unknown) {
  const pilih = pilihPerbarui(perbarui);
  const inserts = baris.filter((b) => b.status === "baru").map((b) => b.insert!);
  const dipilih = baris.filter((b) => b.status === "perlu diperbarui" && pilih(b));
  const updates = dipilih.map((b) => ({ id: b.item_web!.id, changes: Object.fromEntries(b.perbedaan!.map((d) => [d.kolom, d.data_kiriman])) }));
  return { inserts, updates, dipilih, dilewati: baris.length - inserts.length - updates.length };
}

const tampilBaris = (b: BarisImpor) => {
  const { insert: _i, ...rest } = b;
  return rest;
};

/** Periksa data kiriman tanpa menyimpan: klasifikasi tiap baris. */
export async function validateImport(db: SupabaseClient, who: KeyOwner, args: Json): Promise<Json> {
  const { label, baris } = await classifyImport(db, who, args);
  const jumlah = hitung(baris);
  return {
    project: label,
    disimpan: false,
    jumlah,
    ringkasan: ringkasanText(jumlah),
    pesan:
      "Hasil pemeriksaan saja, tidak ada yang disimpan. 'perlu diperbarui' hanya diterapkan bila dipilih lewat 'perbarui' di commit_import; 'sudah cocok', 'ada di project lain', 'ganda di input', dan 'tidak valid' dilewati. Sel kosong di kiriman tidak menghapus data web.",
    baris: baris.map(tampilBaris),
  };
}

/** Pratinjau impor: hasil pemeriksaan + isi persis yang akan disimpan commit_import (dengan 'perbarui' yang sama). */
export async function previewImport(db: SupabaseClient, who: KeyOwner, args: Json): Promise<Json> {
  const { label, baris } = await classifyImport(db, who, args);
  const jumlah = hitung(baris);
  const pay = payloadOf(baris, args.perbarui);
  return {
    project: label,
    disimpan: false,
    pesan: `${PESAN_PRATINJAU} Simpan dengan commit_import (argumen sama, simpan=true).`,
    ...(who.canWrite && who.izin.impor ? {} : { izin: "Kunci/akun ini belum boleh menyimpan impor (butuh API key berizin tulis dan izin anggota 'Impor & tambah massal')." }),
    jumlah,
    ringkasan: ringkasanText(jumlah),
    akan_disimpan: {
      ditambahkan: pay.inserts.length,
      diperbarui: pay.updates.length,
      dilewati: pay.dilewati,
      tambah: pay.inserts,
      perbarui: pay.dipilih.map((b) => ({ urutan: b.urutan, id: b.item_web!.id, nama_produk: b.nama_produk, no_batch: b.no_batch, perubahan: b.perbedaan })),
    },
    baris: baris.map(tampilBaris),
  };
}

/** Simpan impor dalam SATU transaksi (import_items). Butuh simpan=true; tanpa itu = pratinjau. */
export async function commitImport(db: SupabaseClient, who: KeyOwner, args: Json, via: Sumber = "AI"): Promise<Json> {
  requireWrite(who);
  requireIzin(who, "impor");
  if (args.simpan !== true) return previewImport(db, who, args);
  const { project, label, baris } = await classifyImport(db, who, args);
  const jumlah = hitung(baris);
  const pay = payloadOf(baris, args.perbarui);
  if (!pay.inserts.length && !pay.updates.length) {
    return { project: label, disimpan: false, transaction_id: null, pesan: "Tidak ada baris baru atau pembaruan yang dipilih; tidak ada yang disimpan.", jumlah, ringkasan: ringkasanText(jumlah) };
  }
  const res = await callRpc(db, "import_items", {
    p_project: project.id,
    p_inserts: pay.inserts,
    p_updates: pay.updates,
    p_label: typeof args.label === "string" && args.label.trim()
      ? args.label.trim().slice(0, 200)
      : `Impor ke ${label}: ${pay.inserts.length} baru, ${pay.updates.length} pembaruan (${via === "AI" ? "via AI" : "via API"})`,
    p_via: via,
    p_by: pencatat(who, via),
  });
  const tx = res.transaction_id ?? null;
  return {
    project: label,
    disimpan: true,
    ditambahkan: Number(res.ditambahkan ?? pay.inserts.length),
    diperbarui: Number(res.diperbarui ?? pay.updates.length),
    dilewati: pay.dilewati,
    perubahan_tercatat: Number(res.perubahan ?? 0),
    transaction_id: tx,
    pesan: PESAN_TRANSAKSI(tx),
    jumlah,
    ringkasan: ringkasanText(jumlah),
    dilewati_detail: baris
      .filter((b) => b.status !== "baru" && !(b.status === "perlu diperbarui" && pay.dipilih.includes(b)))
      .map((b) => ({ urutan: b.urutan, status: b.status, alasan: b.alasan, nama_produk: b.nama_produk, no_batch: b.no_batch })),
  };
}

// ------------------------------------------------------------ duplikat

const batchDate = (batch: unknown) => /(\d{6})$/.exec(norm(batch == null ? "" : String(batch)).replace(/\s+/g, ""))?.[1] ?? null;

/** Batch ganda per brand + no batch (dinormalkan) di seluruh project; opsional kemungkinan ganda (produk sama + tanggal batch sama, tulisan batch beda). */
export async function findDuplicates(
  db: SupabaseClient,
  akses: Akses,
  f: { brand?: unknown; project?: unknown; sertakan_kemungkinan?: unknown; limit?: unknown } = {},
  maxLimit = 500,
): Promise<Json> {
  const brand = brandFilter(akses, f.brand);
  const project = hasValue(f.project) ? await resolveProject(db, akses, f.project, brand) : null;
  const limit = clamp(f.limit, 100, maxLimit);
  const [projects, allItems, products] = await Promise.all([fetchProjectsList(db, akses), fetchAllItems(db, akses), fetchProducts(db, akses)]);
  const labels = new Map(projects.map((p) => [p.id, projectLabel(p)]));
  const items = allItems.filter((i) => !brand || i.brand === brand);
  const touches = (rows: Row[]) => !project || rows.some((r) => r.project_id === project.id);
  const lokasi = (rows: Row[]) => sortItems(rows).map((i) => briefItem(i, labels));

  const exact = new Map<string, Row[]>();
  for (const i of items) {
    const b = norm(i.no_batch);
    if (b) exact.set(`${i.brand}|${b}`, [...(exact.get(`${i.brand}|${b}`) ?? []), i]);
  }
  const grupBatch = [...exact.values()]
    .filter((rows) => rows.length > 1 && touches(rows))
    .map((rows) => ({
      jenis: "batch sama",
      brand: rows[0].brand,
      no_batch: norm(rows[0].no_batch),
      jumlah: rows.length,
      satu_project: new Set(rows.map((r) => r.project_id)).size === 1,
      lokasi: lokasi(rows),
    }))
    .sort((a, b) => b.jumlah - a.jumlah || a.no_batch.localeCompare(b.no_batch));

  let grupKemungkinan: Json[] = [];
  if (f.sertakan_kemungkinan === true) {
    const likely = new Map<string, Row[]>();
    for (const i of items) {
      const d = batchDate(i.no_batch);
      if (!d) continue;
      const nama = findProduct(products, i.brand, i.nama_produk)?.product.nama ?? norm(i.nama_produk);
      const k = `${i.brand}|${norm(nama)}|${d}`;
      likely.set(k, [...(likely.get(k) ?? []), i]);
    }
    grupKemungkinan = [...likely.entries()]
      .filter(([, rows]) => new Set(rows.map((r) => norm(r.no_batch))).size > 1 && touches(rows))
      .map(([k, rows]) => ({
        jenis: "kemungkinan ganda",
        brand: rows[0].brand,
        nama_produk: k.split("|")[1],
        tanggal_batch: derive(rows[0]).tanggalBatch || batchDate(rows[0].no_batch),
        no_batch_berbeda: [...new Set(rows.map((r) => norm(r.no_batch)))],
        jumlah: rows.length,
        alasan: "Produk sama (setelah alias master produk) dan tanggal batch sama, tetapi tulisan no batch berbeda. Periksa apakah ini salah ketik.",
        lokasi: lokasi(rows),
      }));
  }
  return {
    ...(project ? { filter_project: projectLabel(project) } : {}),
    ...(brand ? { filter_brand: brand } : {}),
    jumlah: { batch_sama: grupBatch.length, ...(f.sertakan_kemungkinan === true ? { kemungkinan_ganda: grupKemungkinan.length } : {}) },
    limit,
    duplikat: grupBatch.slice(0, limit),
    ...(f.sertakan_kemungkinan === true ? { kemungkinan_ganda: grupKemungkinan.slice(0, limit) } : {}),
  };
}

// ------------------------------------------------------------ perbandingan

const COMPARE_FIELDS = ["brand", ...Object.keys(ITEM_FIELDS)];
const MAX_COMPARE_ITEMS = 20;

/**
 * Bandingkan per kolom (rencana §9): beberapa item yang ada (item_ids), atau data kiriman
 * (records, bentuk sama dengan add_items) vs item web yang cocok menurut brand + no batch.
 */
export async function compareRecords(
  db: SupabaseClient,
  akses: Akses,
  f: { item_ids?: unknown; records?: unknown; project?: unknown; brand?: unknown },
): Promise<Json> {
  const hasIds = Array.isArray(f.item_ids) && f.item_ids.length > 0;
  const hasRecords = Array.isArray(f.records) && f.records.length > 0;
  if (hasIds === hasRecords) throw new InputError("Isi salah satu: 'item_ids' (minimal 2 id item) atau 'records' (data kiriman, bentuk sama dengan add_items).");
  const projects = await fetchProjectsList(db, akses);
  const labels = new Map(projects.map((p) => [p.id, projectLabel(p)]));

  if (hasIds) {
    const ids = [...new Set(asArray(f.item_ids, "item_ids", MAX_COMPARE_ITEMS).map(String))];
    if (ids.length < 2) throw new InputError("'item_ids' minimal 2 id item yang berbeda.");
    const found = (await fetchItemsByIds(db, ids)).filter((i) => bolehBrand(akses, i.brand));
    const byId = new Map(found.map((i) => [i.id, i]));
    const rows = ids.map((id) => byId.get(id)).filter((r): r is Row => !!r);
    if (rows.length < 2) throw new InputError(`Item yang ditemukan kurang dari 2. Tidak ditemukan: ${ids.filter((id) => !byId.has(id)).join(", ") || "-"}.`, 404);
    const tabel = ["project", ...COMPARE_FIELDS].map((kolom) => {
      const nilai = rows.map((r) => (kolom === "project" ? labels.get(r.project_id) ?? null : r[kolom] ?? null));
      return { kolom, nilai, sama: nilai.every((v) => sameField(kolom, v, nilai[0])) };
    });
    return {
      mode: "antar item",
      records: rows.map((r) => ({ id: r.id, project: labels.get(r.project_id) ?? null, nama_produk: r.nama_produk, no_batch: r.no_batch })),
      tidak_ditemukan: ids.filter((id) => !byId.has(id)),
      kolom_berbeda: tabel.filter((t) => !t.sama).map((t) => t.kolom),
      tabel,
    };
  }

  const list = asArray(f.records, "records", MAX_IMPORT);
  const defaultBrand = brandFilter(akses, f.brand);
  const project = hasValue(f.project) ? await resolveProject(db, akses, f.project, defaultBrand) : null;
  const [options, products, items] = await Promise.all([loadOptions(db), fetchProducts(db, akses), fetchAllItems(db, akses, project?.id)]);
  const byBatch = new Map<string, Row[]>();
  for (const i of items) {
    const b = norm(i.no_batch);
    if (b) byBatch.set(`${i.brand}|${b}`, [...(byBatch.get(`${i.brand}|${b}`) ?? []), i]);
  }
  const hasil = list.map((raw, urutan) => {
    const r = raw && typeof raw === "object" ? (raw as Json) : {};
    const brand = (hasValue(r.brand) ? norm(String(r.brand)) : undefined) ?? defaultBrand ?? project?.brand;
    try {
      if (!brand) throw new InputError("Brand tidak diketahui: isi 'brand' di baris, parameter 'brand', atau 'project'.");
      brandFilter(akses, brand);
      const { patch, notes, dariMaster } = normalizeRow(raw, brand, products, options);
      const batch = norm(patch.no_batch);
      const base = { urutan, brand, nama_produk: patch.nama_produk, no_batch: patch.no_batch ?? null, ...(notes.length ? { peringatan: notes } : {}) };
      if (!batch) return { ...base, status: "tanpa no batch", alasan: "Tanpa no batch, tidak bisa dicocokkan dengan data web." };
      const matches = byBatch.get(`${brand}|${batch}`) ?? [];
      if (!matches.length) return { ...base, status: "tidak ditemukan", alasan: `Batch ${batch} (${brand}) belum ada di data web${project ? ` project ${projectLabel(project)}` : ""}.` };
      const perbandingan = matches.map((m) => {
        const tabel = Object.entries(patch).filter(([kolom]) => !dariMaster.has(kolom)).map(([kolom, v]) => ({ kolom, data_web: m[kolom] ?? null, data_kiriman: v, sama: v === null || sameField(kolom, m[kolom], v) }));
        return { id: m.id, project: labels.get(m.project_id) ?? null, kolom_berbeda: tabel.filter((t) => !t.sama).map((t) => t.kolom), tabel };
      });
      const beda = perbandingan.some((p) => p.kolom_berbeda.length);
      return { ...base, status: beda ? "berbeda" : "sama", alasan: beda ? "Ada kolom yang berbeda antara data web dan data kiriman." : "Data kiriman sama dengan data web.", perbandingan };
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      return { urutan, brand: brand ?? null, nama_produk: r.nama_produk ?? null, no_batch: r.no_batch ?? null, status: "tidak valid", alasan: e.message };
    }
  });
  const jumlah: Record<string, number> = {};
  for (const h of hasil) jumlah[h.status] = (jumlah[h.status] ?? 0) + 1;
  return {
    mode: "data web vs data kiriman",
    ...(project ? { filter_project: projectLabel(project) } : {}),
    jumlah,
    pesan: "Tindakan per baris: gunakan data web (lewati), gunakan data kiriman (commit_import dengan 'perbarui', atau update_items), atau tinjau manual.",
    hasil,
  };
}

// ------------------------------------------------------------ kualitas data

const isSudah = (v: unknown) => norm(v == null ? "" : String(v)) === "SUDAH";

/** Ringkasan kualitas data (rencana §15): jumlah + contoh per jenis masalah. */
export async function getDataQualitySummary(db: SupabaseClient, akses: Akses, f: { brand?: unknown; project?: unknown; contoh?: unknown } = {}): Promise<Json> {
  const brand = brandFilter(akses, f.brand);
  const project = hasValue(f.project) ? await resolveProject(db, akses, f.project, brand) : null;
  const nContoh = clamp(f.contoh, 5, 50);
  const now = Date.now();
  const since = new Date(now - HARI_30).toISOString();
  const [projects, allItems, products, deleted, txRows] = await Promise.all([
    fetchProjectsList(db, akses),
    fetchAllItems(db, akses),
    fetchProducts(db, akses),
    fetchDeletedRecords(db, akses),
    db.from("transactions").select(TX_COLS).eq("status", "DIBATALKAN").gte("rolled_back_at", since).order("rolled_back_at", { ascending: false }).limit(1000),
  ]);
  const labels = new Map(projects.map((p) => [p.id, projectLabel(p)]));
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const brandItems = allItems.filter((i) => !brand || i.brand === brand);
  const items = brandItems.filter((i) => !project || i.project_id === project.id);

  const cek: Json[] = [];
  const add = (kode: string, judul: string, rows: Row[], extra?: (i: Row) => Json) =>
    cek.push({ kode, judul, jumlah: rows.length, contoh: sortItems(rows).slice(0, nContoh).map((i) => briefItem(i, labels, extra ? extra(i) : {})) });

  // batch duplikat (lintas project, brand sama)
  const groups = new Map<string, Row[]>();
  for (const i of brandItems) {
    const b = norm(i.no_batch);
    if (b) groups.set(`${i.brand}|${b}`, [...(groups.get(`${i.brand}|${b}`) ?? []), i]);
  }
  const dup = [...groups.values()].filter((g) => g.length > 1 && (!project || g.some((i) => i.project_id === project.id)));
  cek.push({
    kode: "batch_duplikat",
    judul: "Batch duplikat (brand + no batch sama)",
    jumlah: dup.length,
    jumlah_item: dup.reduce((n, g) => n + g.length, 0),
    contoh: dup.slice(0, nContoh).map((g) => ({ brand: g[0].brand, no_batch: norm(g[0].no_batch), jumlah: g.length, lokasi: g.map((i) => briefItem(i, labels)) })),
  });

  add("tanpa_gramasi", "Item tanpa gramasi", items.filter((i) => !hasValue(i.gramasi)));
  add("tanpa_tanggal_cpb", "Item tanpa Tanggal CPB", items.filter((i) => !hasValue(i.tanggal_cpb)));
  add("tanpa_pic", "Item tanpa PIC", items.filter((i) => !hasValue(i.pic)));

  const gramasiBeda: Row[] = [];
  const bukanMaster: Row[] = [];
  const masterOf = new Map<string, Row>();
  for (const i of items) {
    const hit = findProduct(products, i.brand, i.nama_produk);
    if (!hit) bukanMaster.push(i);
    else {
      masterOf.set(i.id, hit.product);
      if (hit.product.gramasi && hasValue(i.gramasi) && !sameGramasi(hit.product.gramasi, i.gramasi)) gramasiBeda.push(i);
    }
  }
  add("gramasi_beda_master", "Gramasi berbeda dari master produk", gramasiBeda, (i) => ({ gramasi_master: masterOf.get(i.id)?.gramasi ?? null }));
  add("produk_tidak_di_master", "Produk belum ada di master produk", bukanMaster);

  const kontradiksi: { i: Row; masalah: string }[] = [];
  for (const i of items) {
    const ss = norm(i.status_sampel);
    if (isSudah(i.selesai) && ss !== "SAMPEL JADI") kontradiksi.push({ i, masalah: `Selesai = SUDAH tetapi status sampel = ${ss || "kosong"}.` });
    if (norm(i.sampel_pertinggal) === "ADA" && (!ss || ss === "BELUM DIBUAT")) kontradiksi.push({ i, masalah: `Sampel pertinggal ADA tetapi status sampel = ${ss || "kosong"}.` });
    if (isSudah(i.diserahkan_ke_produksi) && (!hasValue(i.koding_kemasan) || norm(i.koding_kemasan) === "BELUM")) {
      kontradiksi.push({ i, masalah: "Sudah diserahkan ke produksi tetapi koding kemasan BELUM." });
    }
  }
  cek.push({
    kode: "status_bertentangan",
    judul: "Status saling bertentangan",
    jumlah: kontradiksi.length,
    jumlah_item: new Set(kontradiksi.map((k) => k.i.id)).size,
    contoh: kontradiksi.slice(0, nContoh).map((k) => briefItem(k.i, labels, { masalah: k.masalah })),
  });

  add(
    "belum_dicek_lama",
    "Sampel pertinggal BELUM DICEK lebih dari 30 hari (sejak item dibuat)",
    items.filter((i) => norm(i.sampel_pertinggal) === "BELUM DICEK" && i.created_at && now - new Date(i.created_at).getTime() > HARI_30),
    (i) => ({ umur_hari: Math.floor((now - new Date(i.created_at).getTime()) / 86_400_000) }),
  );
  add(
    "brand_beda_project",
    "Brand item berbeda dari brand project",
    items.filter((i) => projectById.get(i.project_id)?.brand !== i.brand),
    (i) => ({ brand_project: projectById.get(i.project_id)?.brand ?? null }),
  );

  const terhapus = deleted.filter((r) => {
    const d: Row = r.data && typeof r.data === "object" ? r.data : {};
    if (String(r.deleted_at ?? "") < since) return false;
    if (brand && d.brand !== brand) return false;
    if (project && d.project_id !== project.id && r.record_id !== project.id) return false;
    return true;
  });
  cek.push({
    kode: "terhapus_30_hari",
    judul: "Data terhapus 30 hari terakhir",
    jumlah: terhapus.length,
    contoh: terhapus.slice(0, nContoh).map((r) => ({
      arsip_id: r.id,
      jenis_record: r.table_name === "items" ? "item" : r.table_name === "projects" ? "project" : r.table_name,
      status_record: r.restored_at ? "dipulihkan" : "arsip",
      brand: r.data?.brand ?? null,
      project: r.project_nama ?? null,
      nama: r.data?.nama_produk ?? r.data?.nama ?? null,
      no_batch: r.data?.no_batch ?? null,
      dihapus_oleh: r.deleted_by,
      dihapus_pada_wib: formatWib(r.deleted_at),
      alasan: r.alasan ?? null,
    })),
  });

  const rolled = (check(txRows) as Row[]).filter((t) => bolehBrandAtauKosong(akses, t.brand) && (!brand || t.brand === brand) && (!project || t.project_id === project.id));
  cek.push({
    kode: "rollback_30_hari",
    judul: "Transaksi yang di-rollback 30 hari terakhir",
    jumlah: rolled.length,
    contoh: rolled.slice(0, nContoh).map((t) => transactionView(t, t.project_id ? labels.get(t.project_id) ?? null : null)),
  });

  return {
    ...(project ? { filter_project: projectLabel(project) } : {}),
    ...(brand ? { filter_brand: brand } : {}),
    dihitung_pada_wib: formatWib(new Date(now).toISOString()),
    item_diperiksa: items.length,
    ringkasan: Object.fromEntries(cek.map((c) => [c.kode as string, c.jumlah as number])),
    cek,
  };
}

// ------------------------------------------------------------ kolom penting kosong

export const KOLOM_PENTING = ["gramasi", "no_batch", "tanggal_cpb", "pic", "sediaan", "kebutuhan", "file_kemasan"] as const;

function fieldList(v: unknown): string[] {
  if (v === undefined || v === null || v === "") return [...KOLOM_PENTING];
  const list = (Array.isArray(v) ? v : String(v).split(",")).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  const bad = list.filter((x) => !(KOLOM_PENTING as readonly string[]).includes(x));
  if (bad.length) throw new InputError(`Kolom ${bad.join(", ")} tidak dikenal. Pilihan: ${KOLOM_PENTING.join(", ")}.`);
  return list.length ? [...new Set(list)] : [...KOLOM_PENTING];
}

/** Item yang kolom pentingnya masih kosong; jumlah per kolom + daftar item (dengan 'kosong'). */
export async function getMissingFields(
  db: SupabaseClient,
  akses: Akses,
  f: { project?: unknown; brand?: unknown; fields?: unknown; limit?: unknown; offset?: unknown } = {},
  maxLimit = 300,
): Promise<Json> {
  const brand = brandFilter(akses, f.brand);
  const fields = fieldList(f.fields);
  const project = hasValue(f.project) ? await resolveProject(db, akses, f.project, brand) : null;
  const [projects, all] = await Promise.all([fetchProjectsList(db, akses), fetchAllItems(db, akses, project?.id)]);
  const labels = new Map(projects.map((p) => [p.id, projectLabel(p)]));
  const items = all.filter((i) => !brand || i.brand === brand);
  const kosongOf = (i: Row) => fields.filter((k) => !hasValue(i[k]));
  const per: Record<string, number> = Object.fromEntries(fields.map((k) => [k, 0]));
  const hit: Row[] = [];
  for (const i of items) {
    const k = kosongOf(i);
    for (const x of k) per[x]++;
    if (k.length) hit.push(i);
  }
  const limit = clamp(f.limit, 100, maxLimit);
  const offset = Math.max(Math.trunc(Number(f.offset)) || 0, 0);
  const sorted = sortItems(hit);
  const page = sorted.slice(offset, offset + limit);
  return {
    ...(project ? { filter_project: projectLabel(project) } : {}),
    ...(brand ? { filter_brand: brand } : {}),
    kolom_diperiksa: fields,
    item_diperiksa: items.length,
    jumlah_per_kolom: per,
    total_cocok: sorted.length,
    offset,
    limit,
    ditampilkan: page.length,
    items: page.map((i) => ({ ...itemView(i, labels.get(i.project_id)), kosong: kosongOf(i) })),
  };
}
