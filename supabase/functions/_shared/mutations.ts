// =====================================================================
// Operasi TULIS untuk server MCP (tambah & ubah). Hapus ada di deletions.ts.
// Hanya dipanggil bila API key punya izin tulis (mcp_tokens.can_write).
// Semua nilai divalidasi seperti di aplikasi: pilihan dropdown harus sesuai
// master_options, kelompok koding berformat "KODING n", tanggal YYYY-MM-DD.
// Setiap perubahan dicatat di updated_by sebagai "<email> (via AI)" (MCP)
// atau "<email>" (REST API).
// Perubahan massal (lebih dari 1 isian/id) hanya PRATINJAU kecuali simpan=true.
//
// TRANSAKSI (Tahap 3): ubah item, kelompokkan koding, dan tambah item berjalan
// lewat fungsi database apply_item_changes / import_items, sehingga setiap
// penyimpanan = SATU transaksi tercatat (tabel transactions) yang id-nya
// dikembalikan (transaction_id) dan bisa di-rollback (rollback_transaction).
//
// HAK AKSES: service role melewati RLS, jadi brand & izin anggota (KeyOwner)
// dicek di sini: brand lain ditolak, tambah >1 baris butuh izin impor,
// pulihkan butuh izin pulihkan, rollback butuh izin rollback.
// =====================================================================

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import { norm } from "./rules.ts";
import { autoGroupKoding, compareKelompok, kelompokLabel, kelompokNumber } from "./koding.ts";
import {
  archiveView,
  ARCHIVE_COLS,
  assertBrand,
  bolehBrand,
  bolehBrandAtauKosong,
  check,
  fetchAllItems,
  fetchProducts,
  fetchProjectsList,
  findProduct,
  formatWib,
  InputError,
  ITEM_COLS,
  itemView,
  type Json,
  type KeyOwner,
  loadTransaction,
  PESAN_SAMPEL_LAMA,
  PRODUCT_COLS,
  productView,
  projectLabel,
  requireIzin,
  requireWrite,
  resolveProject,
  type Row,
  SAMPEL_PERTINGGAL,
  sameGramasi,
  transactionView,
  UUID_RE,
} from "./monitoring.ts";

export const MAX_BATCH = 100;

// ------------------------------------------------------------ pilihan dropdown

/** Cadangan bila tabel master_options kosong (sama dengan aplikasi). */
const DEFAULT_OPTIONS = {
  status: ["SUDAH", "BELUM", "SISIPAN TAMBAHAN"],
  sediaan: ["COD", "COD (SACHET)", "COL", "KAPSUL", "SERBUK", "SEMI SOLID", "TEH"],
  kebutuhan: ["BUAT BARU", "GANTI CODING", "GANTI KEMASAN", "PERBAIKI DESAIN", "TIDAK PERLU"],
  kemasan: ["PERLU CETAK", "TIDAK PERLU", "SUDAH DICETAK"],
  status_sampel: ["BELUM DIBUAT", "PROSES PRODUKSI", "SAMPEL JADI"],
  pic: [] as string[],
};
export type Kategori = keyof typeof DEFAULT_OPTIONS;
export type Options = Record<Kategori, string[]>;

export async function loadOptions(db: SupabaseClient): Promise<Options> {
  const rows = check(await db.from("master_options").select("kategori, nilai, aktif, urutan").order("urutan")) as Row[];
  const out = {} as Options;
  for (const k of Object.keys(DEFAULT_OPTIONS) as Kategori[]) {
    const vals = rows.filter((r) => r.kategori === k && r.aktif).map((r) => norm(r.nilai));
    out[k] = vals.length ? vals : DEFAULT_OPTIONS[k];
  }
  return out;
}

// ------------------------------------------------------------ definisi kolom

type Kind =
  | { kind: "text"; upper?: boolean; required?: boolean }
  | { kind: "option"; kategori: Kategori }
  | { kind: "date" }
  | { kind: "desain" }
  | { kind: "kelompok" }
  | { kind: "brand" }
  /** daftar tetap (bukan dari master_options), wajib diisi */
  | { kind: "enum"; values: readonly string[] };

/** Kolom item yang boleh diisi lewat MCP. Kunci = nama kolom database. */
export const ITEM_FIELDS: Record<string, Kind & { desc: string }> = {
  nama_produk: { kind: "text", upper: true, required: true, desc: "Nama produk (otomatis huruf besar)." },
  gramasi: { kind: "text", desc: "Mis. '150 ml', '60 caps'." },
  no_batch: { kind: "text", upper: true, desc: "Mis. 'SKD 130426' (6 digit terakhir = tanggal DDMMYY)." },
  tanggal_cpb: { kind: "date", desc: "Tanggal CPB (catatan pengolahan batch), YYYY-MM-DD; null = kosongkan." },
  sediaan: { kind: "option", kategori: "sediaan", desc: "Sediaan." },
  kebutuhan: { kind: "option", kategori: "kebutuhan", desc: "Kebutuhan." },
  cek_kemasan: { kind: "option", kategori: "status", desc: "Cek kemasan di Danamon/Mayang." },
  status_desain_manual: { kind: "desain", desc: "Isi manual Status Desain ('SUDAH ADA' / 'BELUM ADA'); null = otomatis." },
  file_kemasan: { kind: "text", desc: "Link file kemasan (URL)." },
  kemasan: { kind: "option", kategori: "kemasan", desc: "Kemasan." },
  kelompok_koding: { kind: "kelompok", desc: "Kelompok koding berformat 'KODING n'; null = tanpa kelompok." },
  diserahkan_ke_koding: { kind: "option", kategori: "status", desc: "Sudah diserahkan ke tim koding?" },
  tanggal_diserahkan_koding: { kind: "date", desc: "Tanggal serah ke koding (YYYY-MM-DD)." },
  koding_kemasan: { kind: "option", kategori: "status", desc: "Koding kemasan sudah jadi?" },
  tanggal_terima_koding: { kind: "date", desc: "Tanggal terima hasil dari koding (YYYY-MM-DD)." },
  diserahkan_ke_produksi: { kind: "option", kategori: "status", desc: "Sudah diserahkan ke produksi?" },
  tanggal_diserahkan: { kind: "date", desc: "Tanggal serah ke produksi (YYYY-MM-DD)." },
  status_sampel: { kind: "option", kategori: "status_sampel", desc: "Status sampel (produksi)." },
  sampel_pertinggal: {
    kind: "enum",
    values: SAMPEL_PERTINGGAL,
    desc: "Status sampel pertinggal, terpisah dari status sampel produksi: BELUM DICEK, ADA, TIDAK ADA, atau TIDAK BERLAKU. Tidak boleh kosong.",
  },
  tanggal_terima_produksi: { kind: "date", desc: "Tanggal terima sampel dari produksi (YYYY-MM-DD)." },
  selesai: { kind: "option", kategori: "status", desc: "Item selesai?" },
  catatan: { kind: "text", desc: "Catatan." },
  catatan_sampel: { kind: "text", desc: "Catatan sampel." },
  pic: { kind: "option", kategori: "pic", desc: "PIC (penanggung jawab) item, dari daftar PIC di Pengaturan; null = tanpa PIC." },
};

/** Nama yang dipakai di hasil baca → nama kolom database. */
const ITEM_ALIASES: Record<string, string> = {
  tgl_serah_ke_koding: "tanggal_diserahkan_koding",
  tgl_terima_dari_koding: "tanggal_terima_koding",
  tgl_serah_ke_produksi: "tanggal_diserahkan",
  tgl_terima_dari_produksi: "tanggal_terima_produksi",
};

export const PROJECT_FIELDS: Record<string, Kind & { desc: string }> = {
  nama: { kind: "text", upper: true, required: true, desc: "Nama project, mis. 'SISIPAN 14'." },
  link_folder_desain: { kind: "text", desc: "Link folder desain." },
  full_cetak: { kind: "option", kategori: "status", desc: "Full cetak?" },
  project_selesai: { kind: "option", kategori: "status", desc: "Project selesai?" },
};

// ------------------------------------------------------------ validasi

function toIsoDate(v: string, label: string): string {
  const s = v.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else throw new InputError(`${label}: tanggal '${v}' tidak valid. Pakai YYYY-MM-DD.`);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) throw new InputError(`${label}: tanggal '${v}' tidak ada di kalender.`);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function normalizeValue(field: string, spec: Kind, value: unknown, options: Options): string | null {
  if (value === null || value === undefined || String(value).trim() === "") {
    if (spec.kind === "enum") throw new InputError(`'${field}' wajib diisi salah satu dari: ${spec.values.join(", ")}.`);
    if ((spec.kind === "text" && spec.required) || spec.kind === "brand") throw new InputError(`'${field}' wajib diisi.`);
    return null;
  }
  if (typeof value !== "string" && typeof value !== "number") throw new InputError(`'${field}' harus berupa teks.`);
  const raw = String(value);
  switch (spec.kind) {
    case "text":
      return spec.upper ? norm(raw) : raw.trim();
    case "brand": {
      const v = norm(raw);
      if (v !== "EPI" && v !== "AZH") throw new InputError(`'${field}' harus EPI atau AZH.`);
      return v;
    }
    case "option": {
      const v = norm(raw);
      const allowed = options[spec.kategori];
      if (!allowed.includes(v)) {
        throw new InputError(
          allowed.length
            ? `'${field}' = '${raw}' tidak dikenal. Pilihan: ${allowed.join(", ")}.`
            : `'${field}' belum punya pilihan. Tambahkan dulu di Pengaturan → Pilihan dropdown.`,
        );
      }
      return v;
    }
    case "enum": {
      const v = norm(raw.replace(/_/g, " "));
      if (!spec.values.includes(v)) throw new InputError(`'${field}' = '${raw}' tidak dikenal. Pilihan: ${spec.values.join(", ")}.`);
      return v;
    }
    case "desain": {
      const v = norm(raw);
      if (v !== "SUDAH ADA" && v !== "BELUM ADA") throw new InputError(`'${field}' harus 'SUDAH ADA', 'BELUM ADA', atau null (otomatis).`);
      return v;
    }
    case "kelompok": {
      const n = kelompokNumber(raw);
      if (n === null || n < 1) throw new InputError(`'${field}' harus berformat 'KODING n' (mis. 'KODING 3') atau null.`);
      return kelompokLabel(n);
    }
    case "date":
      return toIsoDate(raw, field);
  }
}

/** Validasi objek perubahan; kembalikan patch dengan nama kolom database. */
export function buildPatch(
  input: unknown,
  fields: Record<string, Kind>,
  options: Options,
  aliases: Record<string, string> = {},
): Record<string, string | null> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new InputError("'changes' harus berupa objek {kolom: nilai}.");
  const patch: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(input as Json)) {
    const field = aliases[key] ?? key;
    const spec = fields[field];
    if (!spec) throw new InputError(`Kolom '${key}' tidak bisa diubah. Kolom yang boleh: ${Object.keys(fields).join(", ")}.`);
    patch[field] = normalizeValue(field, spec, value, options);
  }
  if (Object.keys(patch).length === 0) throw new InputError("Tidak ada perubahan yang dikirim.");
  return patch;
}

export function asArray(v: unknown, name: string, max = MAX_BATCH): unknown[] {
  if (!Array.isArray(v) || v.length === 0) throw new InputError(`'${name}' harus berupa daftar berisi minimal 1 isian.`);
  if (v.length > max) throw new InputError(`'${name}' maksimal ${max} isian per panggilan.`);
  return v;
}

export const auditOf = (email: string) => `${email} (via AI)`;

/** Jalur penulisan: "AI" = server MCP, "API" = REST API. Dicatat sebagai sumber transaksi. */
export type Sumber = "AI" | "API";

/** Nama pencatat (updated_by / changed_by / created_by transaksi). */
export const pencatat = (who: KeyOwner, via: Sumber) => (via === "AI" ? auditOf(who.email) : who.email);

/** Perubahan massal lewat MCP wajib pratinjau dulu: true bila harus berhenti di pratinjau. */
export const needsPreview = (count: number, args: Json) => count > 1 && args.simpan !== true;
export const PESAN_PRATINJAU =
  "Ini PRATINJAU, belum ada yang disimpan. Tunjukkan ringkasan ini ke pengguna; panggil lagi dengan argumen yang sama plus simpan=true HANYA setelah pengguna menyetujui.";

/** Pesan setelah tersimpan: sebut transaction_id agar bisa di-rollback. */
export const PESAN_TRANSAKSI = (tx: unknown) =>
  tx
    ? `Tersimpan sebagai satu transaksi (transaction_id ${tx}). Bila perlu dibatalkan, pakai rollback_transaction dengan id ini (pratinjau dulu).`
    : "Tidak ada perubahan yang perlu disimpan.";

/** Panggil fungsi database; galat dari fungsi (pesan berbahasa Indonesia) diteruskan ke pengguna. */
export async function callRpc(db: SupabaseClient, fn: string, params: Json): Promise<Row> {
  const { data, error } = await db.rpc(fn, params);
  if (error) {
    if (new RegExp(fn, "i").test(error.message) && /(could not find|does not exist|schema cache)/i.test(error.message)) {
      throw new Error(`Fungsi database ${fn} (versi Tahap 3) belum tersedia. Jalankan migrasi 20261208020000_tahap3_akses_transaksi_notifikasi.sql dulu.`);
    }
    throw new InputError(dupMessage(error.message));
  }
  return (data ?? {}) as Row;
}

/** Id item yang ditambahkan sebuah transaksi (dari riwayat perubahan). */
async function insertedIds(db: SupabaseClient, tx: string): Promise<string[]> {
  const rows = check(await db.from("audit_log").select("record_id").eq("transaction_id", tx).eq("action", "INSERT").eq("table_name", "items")) as Row[];
  return rows.map((r) => String(r.record_id));
}

/** Ambil item menurut id (per 100). */
export async function fetchItemsByIds(db: SupabaseClient, ids: string[]): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...(check(await db.from("items").select(ITEM_COLS).in("id", ids.slice(i, i + 100))) as Row[]));
  return out;
}

/** Item yang akan ditulis harus brand yang boleh; tolak dengan pesan brand pertama yang tidak boleh. */
function assertRowsBrand(who: KeyOwner, rows: Row[]): void {
  const bad = rows.find((r) => !bolehBrand(who, r.brand));
  if (bad) assertBrand(who, bad.brand);
}

/** Kolom yang berubah: {kolom: {lama, baru}}; kolom yang nilainya sama tidak ditampilkan. */
function diffOf(row: Row, patch: Record<string, string | null>): Record<string, { lama: unknown; baru: unknown }> {
  const out: Record<string, { lama: unknown; baru: unknown }> = {};
  for (const [k, baru] of Object.entries(patch)) {
    const lama = row[k] ?? null;
    if (String(lama ?? "") !== String(baru ?? "")) out[k] = { lama, baru };
  }
  return out;
}

/**
 * Satu kelompok koding hanya untuk satu brand. Tolak bila item yang diubah
 * campuran brand, atau kelompok tujuan sudah dipakai brand lain di project itu.
 */
async function assertKelompokBrand(db: SupabaseClient, ids: string[], label: string): Promise<void> {
  const rows = check(await db.from("items").select("id, brand, project_id").in("id", ids)) as Row[];
  if (rows.length === 0) return;
  const brands = [...new Set(rows.map((r) => r.brand))];
  if (brands.length > 1) throw new InputError("Item yang dipilih campuran EPI & AZH. Satu kelompok koding hanya untuk satu brand; ubah per brand.");
  const projectIds = [...new Set(rows.map((r) => r.project_id))];
  const others = check(
    await db.from("items").select("id, brand").in("project_id", projectIds).eq("kelompok_koding", label),
  ) as Row[];
  const clash = others.find((o) => !ids.includes(o.id) && o.brand !== brands[0]);
  if (clash) throw new InputError(`${label} sudah dipakai brand ${clash.brand}. Pilih kelompok ${brands[0]} lain atau kelompok baru.`);
}
export const dupMessage = (msg: string) => (/duplicate|unique/i.test(msg) ? "Data ganda: kombinasi tersebut sudah ada." : msg);

// ------------------------------------------------------------ project

const PROJECT_COLS = "id, brand, nama, link_folder_desain, full_cetak, project_selesai";

export async function createProject(db: SupabaseClient, who: KeyOwner, args: Json, via: Sumber = "AI"): Promise<Json> {
  const options = await loadOptions(db);
  const brand = normalizeValue("brand", { kind: "brand" }, args.brand, options)!;
  assertBrand(who, brand);
  const patch = buildPatch({ nama: args.nama, ...(args.link_folder_desain !== undefined ? { link_folder_desain: args.link_folder_desain } : {}) }, PROJECT_FIELDS, options);
  const label = projectLabel({ brand, nama: patch.nama });
  const same = check(await db.from("projects").select("id").eq("brand", brand).eq("nama", patch.nama!)) as Row[];
  if (same.length) throw new InputError(`Project '${label}' sudah ada.`);
  const { data, error } = await db
    .from("projects")
    .insert({ ...patch, brand, full_cetak: "BELUM", project_selesai: "BELUM", updated_by: pencatat(who, via) })
    .select(PROJECT_COLS)
    .single();
  if (error) throw new InputError(/duplicate|unique/i.test(error.message) ? `Project '${label}' sudah ada.` : error.message);
  return { dibuat: { ...(data as Row), label: projectLabel(data as Row) } };
}

export async function updateProject(db: SupabaseClient, who: KeyOwner, args: Json, via: Sumber = "AI"): Promise<Json> {
  const p = await resolveProject(db, who, args.project, args.brand);
  assertBrand(who, p.brand);
  if (args.changes && typeof args.changes === "object" && "brand" in (args.changes as Json)) {
    throw new InputError("Brand project tidak bisa diubah. Buat project baru untuk brand lain.");
  }
  const patch = buildPatch(args.changes, PROJECT_FIELDS, await loadOptions(db));
  const { data, error } = await db
    .from("projects")
    .update({ ...patch, updated_by: pencatat(who, via) })
    .eq("id", p.id)
    .select(PROJECT_COLS)
    .single();
  if (error) {
    throw new InputError(/duplicate|unique/i.test(error.message) ? `Project '${projectLabel({ brand: p.brand, nama: patch.nama ?? p.nama })}' sudah ada.` : error.message);
  }
  return { diubah: { ...(data as Row), label: projectLabel(data as Row) } };
}

// ------------------------------------------------------------ item

export const ITEM_DEFAULTS = {
  cek_kemasan: "BELUM",
  diserahkan_ke_koding: "BELUM",
  koding_kemasan: "BELUM",
  diserahkan_ke_produksi: "BELUM",
  status_sampel: "BELUM DIBUAT",
  selesai: "BELUM",
};

/** Semua item satu brand (kolom ringkas) untuk cek duplikat lintas project. */
export async function fetchBrandBatches(db: SupabaseClient, brand: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const rows = check(
      await db.from("items").select("id,project_id,brand,nama_produk,no_batch").eq("brand", brand).not("no_batch", "is", null).order("id").range(from, from + 999),
    ) as Row[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

export const blankValue = (v: unknown) => v === undefined || v === null || String(v).trim() === "";

/**
 * Lengkapi isian item dari master produk brand itu: alias → nama resmi, sediaan &
 * gramasi yang kosong diisi standar master. notes(patch) = peringatan informasi
 * (gramasi beda dari master, produk belum ada di master); tidak memblokir.
 */
export function applyMaster(raw: Json, products: Row[], brand: string, options: Options): { input: Json; notes: (patch: Record<string, string | null>) => string[] } {
  const input: Json = { ...raw };
  const notes: string[] = [];
  const hit = findProduct(products, brand, input.nama_produk);
  const product = hit?.product;
  const diisi: string[] = [];
  if (hit && product) {
    if (hit.lewatAlias) {
      notes.push(`Nama '${norm(String(input.nama_produk))}' adalah alias di master produk; diganti nama resmi '${product.nama}'.`);
      input.nama_produk = product.nama;
    }
    if (blankValue(input.sediaan) && product.sediaan && options.sediaan.includes(norm(product.sediaan))) {
      input.sediaan = product.sediaan;
      diisi.push(`sediaan ${norm(product.sediaan)}`);
    }
    if (blankValue(input.gramasi) && product.gramasi) {
      input.gramasi = product.gramasi;
      diisi.push(`gramasi ${product.gramasi}`);
    }
    if (product.aktif === false) notes.push(`Produk ${product.nama} berstatus nonaktif di master produk.`);
  }
  const gramasiDariMaster = diisi.some((d) => d.startsWith("gramasi"));
  return {
    input,
    notes: (patch) => {
      const out = [...notes];
      if (diisi.length) out.push(`${diisi.join(" & ")} diisi dari master produk ${product!.nama}.`);
      if (product?.gramasi && patch.gramasi && !gramasiDariMaster && !sameGramasi(product.gramasi, patch.gramasi)) {
        out.push(`Gramasi ${patch.gramasi} berbeda dari standar master ${product.nama}: ${product.gramasi}.`);
      }
      if (!hit && patch.nama_produk) out.push(`Produk '${patch.nama_produk}' belum ada di master produk ${brand}; tambahkan lewat upsert_products bila perlu.`);
      return out;
    },
  };
}

export async function addItems(db: SupabaseClient, who: KeyOwner, args: Json, via: Sumber = "AI"): Promise<Json> {
  const p = await resolveProject(db, who, args.project, args.brand);
  assertBrand(who, p.brand);
  const label = projectLabel(p);
  const list = asArray(args.items, "items");
  const izinkanLintas = args.izinkan_duplikat_lintas_proyek === true;
  const options = await loadOptions(db);
  const [projectItems, brandItems, projects, products] = await Promise.all([
    fetchAllItems(db, who, p.id),
    fetchBrandBatches(db, p.brand),
    fetchProjectsList(db, who),
    fetchProducts(db, who, p.brand),
  ]);
  const labels = new Map(projects.map((x) => [x.id, projectLabel(x)]));
  // brand + no batch (dinormalkan) → item yang sudah ada di project mana pun
  const existing = new Map<string, Row[]>();
  for (const i of brandItems) {
    const k = norm(i.no_batch);
    if (k) existing.set(k, [...(existing.get(k) ?? []), i]);
  }
  const where = (i: Row) => `${labels.get(i.project_id) ?? "project lain"} (${i.nama_produk}${i.id ? `, id ${i.id}` : ""})`;
  // kelompok → brand yang memakainya (satu kelompok hanya satu brand)
  const kelompokBrand = new Map<string, string>();
  for (const i of projectItems) if (i.kelompok_koding) kelompokBrand.set(norm(i.kelompok_koding), i.brand);

  const rows: Row[] = [];
  const dilewati: Json[] = [];
  const peringatan: Json[] = [];
  const dalamPermintaan = new Map<string, number>();
  list.forEach((raw, idx) => {
    if (!raw || typeof raw !== "object") throw new InputError(`items[${idx}] harus berupa objek.`);
    const { brand, ...rest } = raw as Json;
    const b = brand === undefined || brand === null || String(brand).trim() === "" ? p.brand : normalizeValue("brand", { kind: "brand" }, brand, options)!;
    if (b !== p.brand) {
      throw new InputError(`items[${idx}]: Project ${label} hanya untuk brand ${p.brand}; item brand ${b} tidak bisa ditambahkan ke sini. Tambahkan ke project ${b}.`);
    }
    const master = applyMaster(rest as Json, products, b, options);
    const patch = buildPatch({ nama_produk: master.input.nama_produk, ...master.input }, ITEM_FIELDS, options, ITEM_ALIASES);
    const batch = norm(patch.no_batch);
    const info = { urutan: idx, brand: b, nama_produk: patch.nama_produk, no_batch: patch.no_batch };
    const catatanMaster = master.notes(patch);
    if (batch) {
      if (dalamPermintaan.has(batch)) {
        dilewati.push({ ...info, alasan: `Batch ini ganda dalam permintaan yang sama (sama dengan items[${dalamPermintaan.get(batch)}]).` });
        return;
      }
      const found = existing.get(batch) ?? [];
      const sameProject = found.filter((i) => i.project_id === p.id);
      const otherProject = found.filter((i) => i.project_id !== p.id);
      if (sameProject.length) {
        dilewati.push({ ...info, alasan: `Batch ini sudah ada di ${where(sameProject[0])}.`, sudah_ada_di: sameProject.map((i) => ({ id: i.id, project: labels.get(i.project_id) ?? null, nama_produk: i.nama_produk })) });
        return;
      }
      if (otherProject.length && !izinkanLintas) {
        dilewati.push({
          ...info,
          alasan: `Batch ini sudah ada di ${otherProject.map(where).join("; ")}. Isi izinkan_duplikat_lintas_proyek=true bila memang perlu ditambahkan lagi.`,
          sudah_ada_di: otherProject.map((i) => ({ id: i.id, project: labels.get(i.project_id) ?? null, nama_produk: i.nama_produk })),
        });
        return;
      }
      if (otherProject.length) peringatan.push({ ...info, pesan: `Ditambahkan walau batch ini sudah ada di ${otherProject.map(where).join("; ")}.` });
      dalamPermintaan.set(batch, idx);
    }
    if (patch.kelompok_koding) {
      const owner = kelompokBrand.get(patch.kelompok_koding);
      if (owner && owner !== b) throw new InputError(`items[${idx}]: ${patch.kelompok_koding} sudah dipakai brand ${owner}. Pilih kelompok ${b} lain atau kelompok baru.`);
      kelompokBrand.set(patch.kelompok_koding, b);
    }
    for (const pesan of catatanMaster) peringatan.push({ ...info, pesan });
    rows.push({ ...ITEM_DEFAULTS, ...patch, brand: b });
  });

  if (needsPreview(list.length, args)) {
    return {
      project: label,
      disimpan: false,
      pesan: PESAN_PRATINJAU,
      ...(who.izin.impor ? {} : { izin: "Akun Anda tidak punya izin 'Impor & tambah massal'; penyimpanan lebih dari 1 baris akan ditolak. Tambahkan satu per satu atau minta admin mencentang izin itu." }),
      jumlah: { diperiksa: list.length, akan_ditambahkan: rows.length, dilewati: dilewati.length },
      akan_ditambahkan: rows,
      dilewati,
      ...(peringatan.length ? { peringatan } : {}),
    };
  }
  if (list.length > 1) requireIzin(who, "impor");

  let added: Row[] = [];
  let tx: unknown = null;
  if (rows.length) {
    const res = await callRpc(db, "import_items", {
      p_project: p.id,
      p_inserts: rows,
      p_updates: [],
      p_label: `Tambah ${rows.length} item ke ${label} (${via === "AI" ? "via AI" : "via API"})`,
      p_via: via,
      p_by: pencatat(who, via),
    });
    tx = res.transaction_id ?? null;
    if (tx) added = await fetchItemsByIds(db, await insertedIds(db, String(tx)));
  }
  return {
    project: label,
    disimpan: true,
    ditambahkan: added.length || rows.length,
    transaction_id: tx,
    pesan: PESAN_TRANSAKSI(tx),
    dilewati,
    ...(peringatan.length ? { peringatan } : {}),
    items: added.map((i) => itemView(i, label)),
  };
}

export async function updateItems(db: SupabaseClient, who: KeyOwner, args: Json, via: Sumber = "AI"): Promise<Json> {
  const ids = [...new Set(asArray(args.item_ids, "item_ids", 200).map(String))];
  const patch = buildPatch(args.changes, ITEM_FIELDS, await loadOptions(db), ITEM_ALIASES);
  const current = await fetchItemsByIds(db, ids);
  assertRowsBrand(who, current);
  if (patch.kelompok_koding) await assertKelompokBrand(db, ids, patch.kelompok_koding);
  const projects = await fetchProjectsList(db, who);
  const names = new Map(projects.map((x) => [x.id, projectLabel(x)]));
  const found = new Set(current.map((r) => r.id));
  const tidakDitemukan = ids.filter((id) => !found.has(id));

  if (needsPreview(ids.length, args)) {
    const rencana = current.map((r) => ({
      id: r.id,
      project: names.get(r.project_id) ?? null,
      brand: r.brand,
      nama_produk: r.nama_produk,
      no_batch: r.no_batch,
      perubahan: diffOf(r, patch),
    }));
    const berubah = rencana.filter((r) => Object.keys(r.perubahan).length > 0);
    return {
      disimpan: false,
      pesan: PESAN_PRATINJAU,
      jumlah: { item_ditemukan: current.length, akan_berubah: berubah.length, tanpa_perubahan: current.length - berubah.length, tidak_ditemukan: tidakDitemukan.length },
      rencana: berubah,
      tanpa_perubahan: rencana.filter((r) => Object.keys(r.perubahan).length === 0).map((r) => r.id),
      tidak_ditemukan: tidakDitemukan,
    };
  }
  if (current.length === 0) throw new InputError(`Item tidak ditemukan: ${tidakDitemukan.join(", ")}. Cari id item lewat search_items / global_search.`, 404);

  const res = await callRpc(db, "apply_item_changes", {
    p_changes: current.map((r) => ({ id: r.id, changes: patch })),
    p_jenis: "UBAH_MASSAL",
    p_label: `Ubah ${current.length} item (${Object.keys(patch).join(", ")}) ${via === "AI" ? "via AI" : "via API"}`,
    p_via: via,
    p_by: pencatat(who, via),
  });
  const tx = res.transaction_id ?? null;
  const rows = await fetchItemsByIds(db, current.map((r) => r.id));
  return {
    disimpan: true,
    diubah: Number(res.diubah ?? rows.length),
    perubahan_tercatat: Number(res.perubahan ?? 0),
    transaction_id: tx,
    pesan: PESAN_TRANSAKSI(tx),
    tidak_ditemukan: tidakDitemukan,
    items: rows.map((r) => itemView(r, names.get(r.project_id))),
  };
}

/** Kelompokkan otomatis item SERAHKAN KE KODING yang belum berkelompok (aturan sama dengan aplikasi). */
export async function autoGroup(db: SupabaseClient, who: KeyOwner, args: Json, via: Sumber = "AI"): Promise<Json> {
  const p = await resolveProject(db, who, args.project, args.brand);
  assertBrand(who, p.brand);
  const label = projectLabel(p);
  const items = await fetchAllItems(db, who, p.id);
  const { assignments, oversized } = autoGroupKoding(items as never);
  const byLabel = new Map<string, Row[]>();
  for (const it of items) {
    const label = assignments.get(it.id);
    if (label) byLabel.set(label, [...(byLabel.get(label) ?? []), it]);
  }
  const rencana = [...byLabel.entries()]
    .sort(([a], [b]) => compareKelompok(a, b))
    .map(([kelompok, rows]) => ({ kelompok, item: rows.map((r) => ({ id: r.id, brand: r.brand, nama_produk: r.nama_produk, no_batch: r.no_batch })) }));

  if (assignments.size === 0) return { project: label, disimpan: false, pesan: "Tidak ada item 'SERAHKAN KE KODING' yang belum berkelompok." };
  if (args.simpan !== true) {
    return {
      project: label,
      disimpan: false,
      pesan: "Ini PRATINJAU. Panggil lagi dengan simpan=true untuk menyimpan.",
      jumlah_item: assignments.size,
      kelompok_terlalu_besar: oversized,
      rencana,
    };
  }
  const changes = [...byLabel].flatMap(([kelompok, rows]) => rows.map((r) => ({ id: r.id, changes: { kelompok_koding: kelompok } })));
  const res = await callRpc(db, "apply_item_changes", {
    p_changes: changes,
    p_jenis: "KELOMPOK_KODING",
    p_label: `Kelompokkan koding otomatis ${label}: ${changes.length} item, ${byLabel.size} kelompok (${via === "AI" ? "via AI" : "via API"})`,
    p_via: via,
    p_by: pencatat(who, via),
  });
  const tx = res.transaction_id ?? null;
  return { project: label, disimpan: true, jumlah_item: assignments.size, transaction_id: tx, pesan: PESAN_TRANSAKSI(tx), kelompok_terlalu_besar: oversized, rencana };
}

// ------------------------------------------------------------ sampel belum ada (tidak dipakai lagi)

/** Tabel sample_missing tidak dipakai lagi: "Sampel Belum Ada" = item dengan sampel_pertinggal TIDAK ADA / BELUM DICEK. */
export function addSamples(_db: SupabaseClient, _email: string, _args: Json): Promise<Json> {
  return Promise.reject(new InputError(PESAN_SAMPEL_LAMA, 410));
}

export function updateSamples(_db: SupabaseClient, _email: string, _args: Json): Promise<Json> {
  return Promise.reject(new InputError(PESAN_SAMPEL_LAMA, 410));
}

// ------------------------------------------------------------ master produk

/** Kolom master produk yang boleh diisi (selain brand, nama, alias, aktif). */
const PRODUCT_TEXT_FIELDS: Record<string, Kind> = {
  kode: { kind: "text", upper: true },
  sediaan: { kind: "option", kategori: "sediaan" },
  gramasi: { kind: "text" },
  kemasan: { kind: "option", kategori: "kemasan" },
  catatan: { kind: "text" },
};
const PRODUCT_KEYS = ["brand", "nama", ...Object.keys(PRODUCT_TEXT_FIELDS), "alias", "aktif"];

function aliasList(v: unknown, label: string, nama: string): string[] {
  if (v === null) return [];
  const list = typeof v === "string" ? v.split(/[,;\n]/) : v;
  if (!Array.isArray(list)) throw new InputError(`${label}: 'alias' harus berupa daftar teks, mis. ["GIFIX KAPSUL", "GI FIX"].`);
  const out: string[] = [];
  for (const a of list) {
    if (a !== null && typeof a !== "string" && typeof a !== "number") throw new InputError(`${label}: setiap alias harus berupa teks.`);
    const n = norm(a == null ? "" : String(a));
    if (n && n !== nama && !out.includes(n)) out.push(n);
  }
  return out;
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Tambah/ubah master produk. Dicocokkan menurut brand + nama (tidak peka huruf besar/kecil):
 * sudah ada → diubah (hanya kolom yang dikirim), belum ada → ditambahkan.
 * Lebih dari 1 isian = pratinjau kecuali simpan=true.
 */
export async function upsertProducts(db: SupabaseClient, who: KeyOwner, args: Json, via: Sumber = "AI"): Promise<Json> {
  const list = asArray(args.products, "products");
  const options = await loadOptions(db);
  const existing = await fetchProducts(db, who);
  const byKey = new Map(existing.map((p) => [`${p.brand}|${norm(p.nama)}`, p]));

  const inserts: Row[] = [];
  const updates: { id: string; patch: Row; info: Json }[] = [];
  const tanpaPerubahan: Json[] = [];
  const peringatan: Json[] = [];
  const seen = new Map<string, number>();

  list.forEach((raw, idx) => {
    const label = `products[${idx}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InputError(`${label} harus berupa objek.`);
    const input = raw as Json;
    const unknown = Object.keys(input).filter((k) => !PRODUCT_KEYS.includes(k));
    if (unknown.length) throw new InputError(`${label}: kolom ${unknown.join(", ")} tidak dikenal. Kolom yang boleh: ${PRODUCT_KEYS.join(", ")}.`);
    const brand = normalizeValue("brand", { kind: "brand" }, input.brand, options)!;
    assertBrand(who, brand);
    const nama = normalizeValue("nama", { kind: "text", upper: true, required: true }, input.nama, options)!;
    const key = `${brand}|${nama}`;
    if (seen.has(key)) throw new InputError(`${label}: produk ${brand} '${nama}' ganda dalam permintaan yang sama (sama dengan products[${seen.get(key)}]).`);
    seen.set(key, idx);

    const patch: Row = {};
    for (const [field, spec] of Object.entries(PRODUCT_TEXT_FIELDS)) {
      if (field in input) patch[field] = normalizeValue(field, spec, input[field], options);
    }
    if ("alias" in input) patch.alias = aliasList(input.alias, label, nama);
    if ("aktif" in input) {
      if (typeof input.aktif !== "boolean") throw new InputError(`${label}: 'aktif' harus true atau false.`);
      patch.aktif = input.aktif;
    }

    // alias yang sudah dipakai produk lain di brand yang sama (informasi, tidak memblokir)
    const others = existing.filter((p) => p.brand === brand && norm(p.nama) !== nama);
    for (const a of (patch.alias as string[] | undefined) ?? []) {
      const clash = others.find((p) => norm(p.nama) === a || (Array.isArray(p.alias) ? p.alias : []).some((x: string) => norm(x) === a));
      if (clash) peringatan.push({ urutan: idx, brand, nama, pesan: `Alias '${a}' juga dipakai/menjadi nama produk ${clash.nama}.` });
    }
    const asAlias = others.find((p) => (Array.isArray(p.alias) ? p.alias : []).some((x: string) => norm(x) === nama));
    if (asAlias) peringatan.push({ urutan: idx, brand, nama, pesan: `'${nama}' tercatat sebagai alias produk ${asAlias.nama}.` });

    const cur = byKey.get(key);
    if (!cur) {
      inserts.push({ brand, nama, ...patch, updated_by: pencatat(who, via) });
      return;
    }
    const perubahan: Record<string, { lama: unknown; baru: unknown }> = {};
    for (const [k, baru] of Object.entries(patch)) {
      const lama = k === "alias" ? (Array.isArray(cur.alias) ? cur.alias : []) : cur[k] ?? null;
      if (!sameValue(lama, baru)) perubahan[k] = { lama, baru };
    }
    // nama sama tetapi beda huruf besar/kecil → rapikan ke huruf besar
    if (cur.nama !== nama) perubahan.nama = { lama: cur.nama, baru: nama };
    const info = { id: cur.id, brand, nama };
    if (Object.keys(perubahan).length === 0) {
      tanpaPerubahan.push(info);
      return;
    }
    updates.push({ id: cur.id, patch: Object.fromEntries(Object.entries(perubahan).map(([k, v]) => [k, v.baru])), info: { ...info, perubahan } });
  });

  if (needsPreview(list.length, args)) {
    return {
      disimpan: false,
      pesan: PESAN_PRATINJAU,
      jumlah: { diperiksa: list.length, akan_ditambahkan: inserts.length, akan_diubah: updates.length, tanpa_perubahan: tanpaPerubahan.length },
      akan_ditambahkan: inserts.map(({ updated_by: _u, ...r }) => r),
      akan_diubah: updates.map((u) => u.info),
      tanpa_perubahan: tanpaPerubahan,
      ...(peringatan.length ? { peringatan } : {}),
    };
  }

  const ditambahkan: Row[] = [];
  if (inserts.length) {
    const { data, error } = await db.from("products").insert(inserts).select(PRODUCT_COLS);
    if (error) throw new InputError(/duplicate|unique/i.test(error.message) ? "Data ganda: produk dengan brand + nama tersebut sudah ada." : error.message);
    ditambahkan.push(...(data as Row[]));
  }
  const diubah: Row[] = [];
  for (const u of updates) {
    const { data, error } = await db.from("products").update({ ...u.patch, updated_by: pencatat(who, via) }).eq("id", u.id).select(PRODUCT_COLS).single();
    if (error) throw new InputError(/duplicate|unique/i.test(error.message) ? `Data ganda: produk ${u.info.brand} '${u.info.nama}' sudah ada.` : error.message);
    diubah.push(data as Row);
  }
  return {
    disimpan: true,
    ditambahkan: ditambahkan.length,
    diubah: diubah.length,
    tanpa_perubahan: tanpaPerubahan,
    ...(peringatan.length ? { peringatan } : {}),
    produk: [...ditambahkan, ...diubah].map(productView),
  };
}

// ------------------------------------------------------------ rollback & pulihkan

const MAX_TAMPIL = 300;

/**
 * Rollback satu transaksi lewat fungsi database rollback_transaction.
 * simpan≠true = PRATINJAU (rencana + konflik). Butuh kunci berizin tulis, izin anggota
 * 'rollback', dan akses ke semua brand yang disentuh transaksi itu.
 */
export async function rollbackTransaction(db: SupabaseClient, who: KeyOwner, args: Json, via: Sumber = "AI"): Promise<Json> {
  requireWrite(who);
  requireIzin(who, "rollback");
  const t = await loadTransaction(db, who, args.transaction_id);
  if (t.brand) assertBrand(who, t.brand);
  // transaksi tanpa brand (campuran): semua brand yang disentuh harus boleh
  const touched = check(await db.from("audit_log").select("brand").eq("transaction_id", t.id)) as Row[];
  for (const b of new Set(touched.map((r) => r.brand).filter(Boolean))) assertBrand(who, b);
  if (t.jenis === "ROLLBACK") throw new InputError("Transaksi rollback tidak bisa di-rollback lagi.");
  if (t.status !== "BERHASIL") {
    throw new InputError(`Transaksi ini sudah di-rollback${t.rolled_back_at ? ` pada ${formatWib(t.rolled_back_at)}` : ""}${t.rolled_back_tx ? ` (transaksi rollback ${t.rolled_back_tx})` : ""}.`);
  }

  const simpan = args.simpan === true;
  const res = await callRpc(db, "rollback_transaction", { p_tx: t.id, p_simpan: simpan, p_by: pencatat(who, via) });
  const rencana = Array.isArray(res.rencana) ? res.rencana : [];
  const konflik = Array.isArray(res.konflik) ? res.konflik : [];
  const newTx = res.rollback_transaction_id ?? null;
  const ringkas = {
    transaksi: transactionView(t),
    jumlah: {
      rencana: rencana.length,
      pulihkan: rencana.filter((r: Row) => r.aksi === "PULIHKAN").length,
      kembalikan: rencana.filter((r: Row) => r.aksi === "KEMBALIKAN").length,
      hapus: rencana.filter((r: Row) => r.aksi === "HAPUS").length,
      konflik: konflik.length,
    },
    rencana: rencana.slice(0, MAX_TAMPIL),
    konflik: konflik.slice(0, MAX_TAMPIL),
    ...(rencana.length > MAX_TAMPIL || konflik.length > MAX_TAMPIL ? { catatan: `Hanya ${MAX_TAMPIL} baris pertama rencana/konflik yang ditampilkan.` } : {}),
  };
  if (!simpan) {
    return {
      disimpan: false,
      pesan:
        "Ini PRATINJAU rollback, belum ada yang diubah. Tunjukkan rencana (PULIHKAN = data terhapus dikembalikan, KEMBALIKAN = nilai dikembalikan ke nilai lama, HAPUS = data yang ditambahkan dihapus/diarsipkan) dan konflik (sudah diubah lagi setelah transaksi ini; TIDAK akan ditimpa) ke pengguna, lalu panggil lagi dengan simpan=true HANYA setelah pengguna menyetujui.",
      ...ringkas,
    };
  }
  return {
    disimpan: true,
    pesan: `Rollback selesai sebagai transaksi baru (rollback_transaction_id ${newTx}). Transaksi asal berstatus DIBATALKAN.${konflik.length ? ` ${konflik.length} perubahan dilewati karena konflik.` : ""}`,
    rollback_transaction_id: newTx,
    transaction_id: newTx,
    ...ringkas,
  };
}

/**
 * Pulihkan satu baris arsip (deleted_records) lewat fungsi database restore_deleted.
 * simpan≠true = PRATINJAU. Butuh kunci berizin tulis, izin anggota 'pulihkan', dan akses brand.
 */
export async function restoreRecord(db: SupabaseClient, who: KeyOwner, args: Json, via: Sumber = "AI"): Promise<Json> {
  requireWrite(who);
  requireIzin(who, "pulihkan");
  const id = String(args.arsip_id ?? "").trim();
  if (!UUID_RE.test(id)) throw new InputError(`'arsip_id' = '${id}' bukan id arsip yang valid. Cari lewat list_archive atau global_search (hasil bertipe 'terhapus').`);
  const rec = check(await db.from("deleted_records").select(ARCHIVE_COLS).eq("id", id).maybeSingle()) as Row | null;
  const d: Row = rec?.data && typeof rec.data === "object" ? rec.data : {};
  if (!rec || !bolehBrandAtauKosong(who, d.brand)) throw new InputError(`Arsip '${id}' tidak ditemukan.`, 404);
  if (d.brand) assertBrand(who, d.brand);
  if (rec.restored_at) throw new InputError(`Data ini sudah dipulihkan pada ${formatWib(rec.restored_at)}${rec.restored_by ? ` oleh ${rec.restored_by}` : ""}.`);
  const sertakan = args.sertakan_item !== false;

  // pemeriksaan sebelum pulihkan (informasi; database tetap memeriksa ulang)
  const masalah: string[] = [];
  const peringatan: string[] = [];
  let itemIkut: Row[] = [];
  if (rec.table_name === "items") {
    const p = check(await db.from("projects").select("id,brand,nama").eq("id", d.project_id).maybeSingle()) as Row | null;
    if (!p) {
      const parent = check(await db.from("deleted_records").select("id,restored_at").eq("table_name", "projects").eq("record_id", d.project_id).limit(1)) as Row[];
      masalah.push(`Project item ini sudah tidak ada. Pulihkan project-nya dulu${parent[0] && !parent[0].restored_at ? ` (arsip_id ${parent[0].id})` : ""}.`);
    }
    if (d.no_batch && d.brand) {
      const same = (await fetchBrandBatches(db, d.brand)).filter((i) => norm(i.no_batch) === norm(d.no_batch));
      if (same.length) {
        const labels = new Map((await fetchProjectsList(db, who)).map((x) => [x.id, projectLabel(x)]));
        const here = same.filter((i) => i.project_id === d.project_id);
        const lokasi = same.map((i) => `${labels.get(i.project_id) ?? "project lain"} (${i.nama_produk})`).join("; ");
        (here.length ? masalah : peringatan).push(`Batch ${d.no_batch} sudah ada lagi di ${lokasi}.${here.length ? " Pemulihan kemungkinan gagal karena data ganda." : ""}`);
      }
    }
  } else if (rec.table_name === "projects") {
    if (!d.brand) masalah.push("Arsip project ini dibuat sebelum ada brand per project; buat ulang project-nya secara manual.");
    const same = check(await db.from("projects").select("id,brand,nama").eq("brand", d.brand ?? "").eq("nama", d.nama ?? "")) as Row[];
    if (same.length) masalah.push(`Project ${projectLabel(d)} sudah ada lagi; pemulihan kemungkinan gagal karena nama ganda.`);
    if (sertakan) {
      itemIkut = (check(await db.from("deleted_records").select(ARCHIVE_COLS).eq("table_name", "items").eq("project_id", rec.record_id)) as Row[])
        .filter((r) => !r.restored_at);
    }
  }

  if (args.simpan !== true) {
    return {
      disimpan: false,
      pesan: "Ini PRATINJAU pemulihan, belum ada yang diubah. Tunjukkan data ini ke pengguna; panggil lagi dengan simpan=true HANYA setelah pengguna menyetujui.",
      akan_dipulihkan: archiveView(rec),
      ...(rec.table_name === "projects"
        ? { item_ikut_dipulihkan: sertakan ? itemIkut.length : 0, ...(sertakan ? {} : { catatan: "sertakan_item=false: item project yang ikut terhapus tetap di arsip." }) }
        : {}),
      ...(masalah.length ? { masalah } : {}),
      ...(peringatan.length ? { peringatan } : {}),
    };
  }

  const by = pencatat(who, via);
  // p_by: pemilik kunci tercatat sebagai pelaksana (transaksi, riwayat, dan arsip)
  const res = await callRpc(db, "restore_deleted", { p_id: id, p_with_items: sertakan, p_by: by });
  const tx = res.transaction_id ?? null;
  return {
    disimpan: true,
    dipulihkan: archiveView({ ...rec, restored_at: new Date().toISOString(), restored_by: by }),
    item_ikut_dipulihkan: Number(res.item_ikut_dipulihkan ?? 0),
    transaction_id: tx,
    pesan: PESAN_TRANSAKSI(tx),
    ...(peringatan.length ? { peringatan } : {}),
  };
}

// ------------------------------------------------------------ skema untuk AI

/** Skema JSON untuk objek 'changes', lengkap dengan pilihan dropdown terkini. */
export function changesSchema(fields: Record<string, Kind & { desc: string }>, options: Options, aliases: Record<string, string> = {}): Json {
  const prop = (spec: Kind & { desc: string }): Json => {
    switch (spec.kind) {
      case "option":
        return { type: ["string", "null"], enum: [...options[spec.kategori], null], description: spec.desc };
      case "desain":
        return { type: ["string", "null"], enum: ["SUDAH ADA", "BELUM ADA", null], description: spec.desc };
      case "brand":
        return { type: "string", enum: ["EPI", "AZH"], description: spec.desc };
      case "enum":
        return { type: "string", enum: [...spec.values], description: spec.desc };
      case "date":
        return { type: ["string", "null"], format: "date", description: spec.desc };
      case "kelompok":
        return { type: ["string", "null"], pattern: "^KODING [0-9]+$", description: spec.desc };
      default:
        return { type: spec.kind === "text" && spec.required ? "string" : ["string", "null"], description: spec.desc };
    }
  };
  const properties: Json = Object.fromEntries(Object.entries(fields).map(([k, s]) => [k, prop(s)]));
  for (const [alias, target] of Object.entries(aliases)) properties[alias] = { ...(properties[target] as Json), description: `Sama dengan '${target}'.` };
  return { type: "object", properties, additionalProperties: false, minProperties: 1 };
}

export { ITEM_ALIASES };
