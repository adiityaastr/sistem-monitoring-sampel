// =====================================================================
// Operasi TULIS untuk server MCP (tambah & ubah). Hapus ada di deletions.ts.
// Hanya dipanggil bila API key punya izin tulis (mcp_tokens.can_write).
// Semua nilai divalidasi seperti di aplikasi: pilihan dropdown harus sesuai
// master_options, kelompok koding berformat "KODING n", tanggal YYYY-MM-DD.
// Setiap perubahan dicatat di updated_by sebagai "<email> (via AI)".
// Perubahan massal (lebih dari 1 isian/id) hanya PRATINJAU kecuali simpan=true.
// =====================================================================

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import { norm } from "./rules.ts";
import { autoGroupKoding, compareKelompok, kelompokLabel, kelompokNumber } from "./koding.ts";
import {
  check,
  fetchAllItems,
  fetchProducts,
  fetchProjectsList,
  findProduct,
  InputError,
  ITEM_COLS,
  itemView,
  type Json,
  PESAN_SAMPEL_LAMA,
  PRODUCT_COLS,
  productView,
  projectLabel,
  resolveProject,
  type Row,
  SAMPEL_PERTINGGAL,
  sameGramasi,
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

function normalizeValue(field: string, spec: Kind, value: unknown, options: Options): string | null {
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

function asArray(v: unknown, name: string, max = MAX_BATCH): unknown[] {
  if (!Array.isArray(v) || v.length === 0) throw new InputError(`'${name}' harus berupa daftar berisi minimal 1 isian.`);
  if (v.length > max) throw new InputError(`'${name}' maksimal ${max} isian per panggilan.`);
  return v;
}

const auditOf = (email: string) => `${email} (via AI)`;

/** Perubahan massal lewat MCP wajib pratinjau dulu: true bila harus berhenti di pratinjau. */
const needsPreview = (count: number, args: Json) => count > 1 && args.simpan !== true;
const PESAN_PRATINJAU =
  "Ini PRATINJAU, belum ada yang disimpan. Tunjukkan ringkasan ini ke pengguna; panggil lagi dengan argumen yang sama plus simpan=true HANYA setelah pengguna menyetujui.";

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
const dupMessage = (msg: string) => (/duplicate|unique/i.test(msg) ? "Data ganda: kombinasi tersebut sudah ada." : msg);

// ------------------------------------------------------------ project

const PROJECT_COLS = "id, brand, nama, link_folder_desain, full_cetak, project_selesai";

export async function createProject(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const options = await loadOptions(db);
  const brand = normalizeValue("brand", { kind: "brand" }, args.brand, options)!;
  const patch = buildPatch({ nama: args.nama, ...(args.link_folder_desain !== undefined ? { link_folder_desain: args.link_folder_desain } : {}) }, PROJECT_FIELDS, options);
  const label = projectLabel({ brand, nama: patch.nama });
  const same = check(await db.from("projects").select("id").eq("brand", brand).eq("nama", patch.nama!)) as Row[];
  if (same.length) throw new InputError(`Project '${label}' sudah ada.`);
  const { data, error } = await db
    .from("projects")
    .insert({ ...patch, brand, full_cetak: "BELUM", project_selesai: "BELUM", updated_by: auditOf(email) })
    .select(PROJECT_COLS)
    .single();
  if (error) throw new InputError(/duplicate|unique/i.test(error.message) ? `Project '${label}' sudah ada.` : error.message);
  return { dibuat: { ...(data as Row), label: projectLabel(data as Row) } };
}

export async function updateProject(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const p = await resolveProject(db, args.project, args.brand);
  if (args.changes && typeof args.changes === "object" && "brand" in (args.changes as Json)) {
    throw new InputError("Brand project tidak bisa diubah. Buat project baru untuk brand lain.");
  }
  const patch = buildPatch(args.changes, PROJECT_FIELDS, await loadOptions(db));
  const { data, error } = await db
    .from("projects")
    .update({ ...patch, updated_by: auditOf(email) })
    .eq("id", p.id)
    .select(PROJECT_COLS)
    .single();
  if (error) {
    throw new InputError(/duplicate|unique/i.test(error.message) ? `Project '${projectLabel({ brand: p.brand, nama: patch.nama ?? p.nama })}' sudah ada.` : error.message);
  }
  return { diubah: { ...(data as Row), label: projectLabel(data as Row) } };
}

// ------------------------------------------------------------ item

const ITEM_DEFAULTS = {
  cek_kemasan: "BELUM",
  diserahkan_ke_koding: "BELUM",
  koding_kemasan: "BELUM",
  diserahkan_ke_produksi: "BELUM",
  status_sampel: "BELUM DIBUAT",
  selesai: "BELUM",
};

/** Semua item satu brand (kolom ringkas) untuk cek duplikat lintas project. */
async function fetchBrandBatches(db: SupabaseClient, brand: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const rows = check(
      await db.from("items").select("id,project_id,brand,nama_produk,no_batch").eq("brand", brand).not("no_batch", "is", null).order("id").range(from, from + 999),
    ) as Row[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

const blankValue = (v: unknown) => v === undefined || v === null || String(v).trim() === "";

/**
 * Lengkapi isian item dari master produk brand itu: alias → nama resmi, sediaan &
 * gramasi yang kosong diisi standar master. notes(patch) = peringatan informasi
 * (gramasi beda dari master, produk belum ada di master); tidak memblokir.
 */
function applyMaster(raw: Json, products: Row[], brand: string, options: Options): { input: Json; notes: (patch: Record<string, string | null>) => string[] } {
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

export async function addItems(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const p = await resolveProject(db, args.project, args.brand);
  const label = projectLabel(p);
  const list = asArray(args.items, "items");
  const izinkanLintas = args.izinkan_duplikat_lintas_proyek === true;
  const options = await loadOptions(db);
  const [projectItems, brandItems, projects, products] = await Promise.all([
    fetchAllItems(db, p.id),
    fetchBrandBatches(db, p.brand),
    fetchProjectsList(db),
    fetchProducts(db, p.brand),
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
    rows.push({ ...ITEM_DEFAULTS, ...patch, brand: b, project_id: p.id, updated_by: auditOf(email) });
  });

  if (needsPreview(list.length, args)) {
    return {
      project: label,
      disimpan: false,
      pesan: PESAN_PRATINJAU,
      jumlah: { diperiksa: list.length, akan_ditambahkan: rows.length, dilewati: dilewati.length },
      akan_ditambahkan: rows.map(({ project_id: _p, updated_by: _u, ...r }) => r),
      dilewati,
      ...(peringatan.length ? { peringatan } : {}),
    };
  }

  let added: Row[] = [];
  if (rows.length) {
    const { data, error } = await db.from("items").insert(rows).select(ITEM_COLS);
    if (error) throw new InputError(dupMessage(error.message));
    added = data as Row[];
  }
  return {
    project: label,
    disimpan: true,
    ditambahkan: added.length,
    dilewati,
    ...(peringatan.length ? { peringatan } : {}),
    items: added.map((i) => itemView(i, label)),
  };
}

export async function updateItems(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const ids = [...new Set(asArray(args.item_ids, "item_ids", 200).map(String))];
  const patch = buildPatch(args.changes, ITEM_FIELDS, await loadOptions(db), ITEM_ALIASES);
  if (patch.kelompok_koding) await assertKelompokBrand(db, ids, patch.kelompok_koding);
  const projects = check(await db.from("projects").select("id, brand, nama")) as Row[];
  const names = new Map(projects.map((x) => [x.id, projectLabel(x)]));

  if (needsPreview(ids.length, args)) {
    const current = check(await db.from("items").select(ITEM_COLS).in("id", ids)) as Row[];
    const found = new Set(current.map((r) => r.id));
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
      jumlah: { item_ditemukan: current.length, akan_berubah: berubah.length, tanpa_perubahan: current.length - berubah.length, tidak_ditemukan: ids.length - current.length },
      rencana: berubah,
      tanpa_perubahan: rencana.filter((r) => Object.keys(r.perubahan).length === 0).map((r) => r.id),
      tidak_ditemukan: ids.filter((id) => !found.has(id)),
    };
  }

  const { data, error } = await db
    .from("items")
    .update({ ...patch, updated_by: auditOf(email) })
    .in("id", ids)
    .select(ITEM_COLS);
  if (error) throw new InputError(dupMessage(error.message));
  const rows = data as Row[];
  const found = new Set(rows.map((r) => r.id));
  return {
    disimpan: true,
    diubah: rows.length,
    tidak_ditemukan: ids.filter((id) => !found.has(id)),
    items: rows.map((r) => itemView(r, names.get(r.project_id))),
  };
}

/** Kelompokkan otomatis item SERAHKAN KE KODING yang belum berkelompok (aturan sama dengan aplikasi). */
export async function autoGroup(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const p = await resolveProject(db, args.project, args.brand);
  const label = projectLabel(p);
  const items = await fetchAllItems(db, p.id);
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
  for (const [label, rows] of byLabel) {
    check(await db.from("items").update({ kelompok_koding: label, updated_by: auditOf(email) }).in("id", rows.map((r) => r.id)));
  }
  return { project: label, disimpan: true, jumlah_item: assignments.size, kelompok_terlalu_besar: oversized, rencana };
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
export async function upsertProducts(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const list = asArray(args.products, "products");
  const options = await loadOptions(db);
  const existing = check(await db.from("products").select(PRODUCT_COLS)) as Row[];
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
      inserts.push({ brand, nama, ...patch, updated_by: auditOf(email) });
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
    const { data, error } = await db.from("products").update({ ...u.patch, updated_by: auditOf(email) }).eq("id", u.id).select(PRODUCT_COLS).single();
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
