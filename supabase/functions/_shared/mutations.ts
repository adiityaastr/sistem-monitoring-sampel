// =====================================================================
// Operasi TULIS untuk server MCP (tambah & ubah). Hapus ada di deletions.ts.
// Hanya dipanggil bila API key punya izin tulis (mcp_tokens.can_write).
// Semua nilai divalidasi seperti di aplikasi: pilihan dropdown harus sesuai
// master_options, kelompok koding berformat "KODING n", tanggal YYYY-MM-DD.
// Setiap perubahan dicatat di updated_by sebagai "<email> (via AI)".
// =====================================================================

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import { norm } from "./rules.ts";
import { autoGroupKoding, compareKelompok, kelompokLabel, kelompokNumber } from "./koding.ts";
import { check, fetchAllItems, InputError, ITEM_COLS, itemView, type Json, resolveProject, type Row } from "./monitoring.ts";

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
  | { kind: "brand" };

/** Kolom item yang boleh diisi lewat MCP. Kunci = nama kolom database. */
export const ITEM_FIELDS: Record<string, Kind & { desc: string }> = {
  nama_produk: { kind: "text", upper: true, required: true, desc: "Nama produk (otomatis huruf besar)." },
  gramasi: { kind: "text", desc: "Mis. '150 ml', '60 caps'." },
  no_batch: { kind: "text", upper: true, desc: "Mis. 'SKD 130426' (6 digit terakhir = tanggal DDMMYY)." },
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
  status_sampel: { kind: "option", kategori: "status_sampel", desc: "Status sampel." },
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

export const SAMPLE_FIELDS: Record<string, Kind & { desc: string }> = {
  brand: { kind: "brand", desc: "EPI atau AZH." },
  nama_produk: { kind: "text", upper: true, required: true, desc: "Nama produk." },
  gramasi: { kind: "text", desc: "Gramasi." },
  no_batch: { kind: "text", upper: true, desc: "No batch." },
  sediaan: { kind: "option", kategori: "sediaan", desc: "Sediaan." },
  cek_kemasan: { kind: "option", kategori: "status", desc: "Cek kemasan." },
  kemasan: { kind: "option", kategori: "kemasan", desc: "Kemasan." },
  selesai: { kind: "option", kategori: "status", desc: "Selesai?" },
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

export async function createProject(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const options = await loadOptions(db);
  const patch = buildPatch({ nama: args.nama, ...(args.link_folder_desain !== undefined ? { link_folder_desain: args.link_folder_desain } : {}) }, PROJECT_FIELDS, options);
  const { data, error } = await db
    .from("projects")
    .insert({ ...patch, full_cetak: "BELUM", project_selesai: "BELUM", updated_by: auditOf(email) })
    .select("id, nama, link_folder_desain, full_cetak, project_selesai")
    .single();
  if (error) throw new InputError(/duplicate|unique/i.test(error.message) ? `Project '${patch.nama}' sudah ada.` : error.message);
  return { dibuat: data };
}

export async function updateProject(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const p = await resolveProject(db, args.project);
  const patch = buildPatch(args.changes, PROJECT_FIELDS, await loadOptions(db));
  const { data, error } = await db
    .from("projects")
    .update({ ...patch, updated_by: auditOf(email) })
    .eq("id", p.id)
    .select("id, nama, link_folder_desain, full_cetak, project_selesai")
    .single();
  if (error) throw new InputError(dupMessage(error.message));
  return { diubah: data };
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

export async function addItems(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const p = await resolveProject(db, args.project);
  const list = asArray(args.items, "items");
  const options = await loadOptions(db);
  const projectItems = await fetchAllItems(db, p.id);
  const existing = new Set(projectItems.map((i) => `${i.brand}|${norm(i.no_batch)}`));
  // kelompok → brand yang memakainya (satu kelompok hanya satu brand)
  const kelompokBrand = new Map<string, string>();
  for (const i of projectItems) if (i.kelompok_koding) kelompokBrand.set(norm(i.kelompok_koding), i.brand);

  const rows: Row[] = [];
  const dilewati: Json[] = [];
  list.forEach((raw, idx) => {
    if (!raw || typeof raw !== "object") throw new InputError(`items[${idx}] harus berupa objek.`);
    const { brand, ...rest } = raw as Json;
    const b = normalizeValue("brand", { kind: "brand" }, brand, options)!;
    const patch = buildPatch({ nama_produk: (rest as Json).nama_produk, ...rest }, ITEM_FIELDS, options, ITEM_ALIASES);
    const key = `${b}|${norm(patch.no_batch)}`;
    if (existing.has(key)) {
      dilewati.push({ urutan: idx, brand: b, nama_produk: patch.nama_produk, no_batch: patch.no_batch, alasan: "No batch ini sudah ada untuk brand tersebut di project ini." });
      return;
    }
    if (patch.kelompok_koding) {
      const owner = kelompokBrand.get(patch.kelompok_koding);
      if (owner && owner !== b) throw new InputError(`items[${idx}]: ${patch.kelompok_koding} sudah dipakai brand ${owner}. Pilih kelompok ${b} lain atau kelompok baru.`);
      kelompokBrand.set(patch.kelompok_koding, b);
    }
    existing.add(key);
    rows.push({ ...ITEM_DEFAULTS, ...patch, brand: b, project_id: p.id, updated_by: auditOf(email) });
  });

  let added: Row[] = [];
  if (rows.length) {
    const { data, error } = await db.from("items").insert(rows).select(ITEM_COLS);
    if (error) throw new InputError(dupMessage(error.message));
    added = data as Row[];
  }
  return { project: p.nama, ditambahkan: added.length, dilewati, items: added.map((i) => itemView(i, p.nama)) };
}

export async function updateItems(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const ids = [...new Set(asArray(args.item_ids, "item_ids", 200).map(String))];
  const patch = buildPatch(args.changes, ITEM_FIELDS, await loadOptions(db), ITEM_ALIASES);
  if (patch.kelompok_koding) await assertKelompokBrand(db, ids, patch.kelompok_koding);
  const { data, error } = await db
    .from("items")
    .update({ ...patch, updated_by: auditOf(email) })
    .in("id", ids)
    .select(ITEM_COLS);
  if (error) throw new InputError(dupMessage(error.message));
  const rows = data as Row[];
  const found = new Set(rows.map((r) => r.id));
  const projects = check(await db.from("projects").select("id, nama")) as Row[];
  const names = new Map(projects.map((x) => [x.id, x.nama]));
  return {
    diubah: rows.length,
    tidak_ditemukan: ids.filter((id) => !found.has(id)),
    items: rows.map((r) => itemView(r, names.get(r.project_id))),
  };
}

/** Kelompokkan otomatis item SERAHKAN KE KODING yang belum berkelompok (aturan sama dengan aplikasi). */
export async function autoGroup(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const p = await resolveProject(db, args.project);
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

  if (assignments.size === 0) return { project: p.nama, disimpan: false, pesan: "Tidak ada item 'SERAHKAN KE KODING' yang belum berkelompok." };
  if (args.simpan !== true) {
    return {
      project: p.nama,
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
  return { project: p.nama, disimpan: true, jumlah_item: assignments.size, kelompok_terlalu_besar: oversized, rencana };
}

// ------------------------------------------------------------ sampel belum ada

const SAMPLE_COLS = "id,brand,nama_produk,gramasi,no_batch,sediaan,cek_kemasan,kemasan,selesai,updated_by,updated_at";

export async function addSamples(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const list = asArray(args.samples, "samples");
  const options = await loadOptions(db);
  const existing = new Set(
    (check(await db.from("sample_missing").select("brand, nama_produk, no_batch")) as Row[]).map((r) => `${r.brand}|${norm(r.nama_produk)}|${norm(r.no_batch)}`),
  );
  const rows: Row[] = [];
  const dilewati: Json[] = [];
  list.forEach((raw, idx) => {
    if (!raw || typeof raw !== "object") throw new InputError(`samples[${idx}] harus berupa objek.`);
    const patch = buildPatch(raw, SAMPLE_FIELDS, options);
    if (!patch.brand) throw new InputError(`samples[${idx}]: 'brand' wajib diisi.`);
    const key = `${patch.brand}|${patch.nama_produk}|${norm(patch.no_batch)}`;
    if (existing.has(key)) {
      dilewati.push({ urutan: idx, nama_produk: patch.nama_produk, no_batch: patch.no_batch, alasan: "Sudah ada di daftar sampel." });
      return;
    }
    existing.add(key);
    rows.push({ cek_kemasan: "BELUM", selesai: "BELUM", ...patch, updated_by: auditOf(email) });
  });
  let added: Row[] = [];
  if (rows.length) {
    const { data, error } = await db.from("sample_missing").insert(rows).select(SAMPLE_COLS);
    if (error) throw new InputError(dupMessage(error.message));
    added = data as Row[];
  }
  return { ditambahkan: added.length, dilewati, sampel: added };
}

export async function updateSamples(db: SupabaseClient, email: string, args: Json): Promise<Json> {
  const ids = [...new Set(asArray(args.sample_ids, "sample_ids", 200).map(String))];
  const patch = buildPatch(args.changes, SAMPLE_FIELDS, await loadOptions(db));
  const { data, error } = await db
    .from("sample_missing")
    .update({ ...patch, updated_by: auditOf(email) })
    .in("id", ids)
    .select(SAMPLE_COLS);
  if (error) throw new InputError(dupMessage(error.message));
  const rows = data as Row[];
  const found = new Set(rows.map((r) => r.id));
  return { diubah: rows.length, tidak_ditemukan: ids.filter((id) => !found.has(id)), sampel: rows };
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
