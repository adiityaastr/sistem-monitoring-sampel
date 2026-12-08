// =====================================================================
// Logika data bersama untuk Edge Function "mcp" (MCP) dan "api" (REST).
// Semua fungsi di sini BACA-SAJA. Autentikasi memakai API key milik
// anggota tim (tabel mcp_tokens, hanya hash SHA-256 yang disimpan).
// =====================================================================

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import { derive, kebutuhanKategori, langkahBerikutnya, norm, REKAP_KEBUTUHAN, sortItems, STEP, STEP_ORDER } from "./rules.ts";
import { compareKelompok, kelompokNumber } from "./koding.ts";

export { STEP_ORDER };
export { MAX_PER_KELOMPOK } from "./koding.ts";

export type Row = Record<string, any>;
export type Json = Record<string, unknown>;

/** Kesalahan input/data yang pesannya aman ditampilkan ke pemanggil. */
export class InputError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const ITEM_COLS =
  "id,project_id,brand,nama_produk,gramasi,no_batch,tanggal_cpb,sediaan,kebutuhan,cek_kemasan,status_desain_manual,file_kemasan,kemasan,kelompok_koding," +
  "diserahkan_ke_koding,tanggal_diserahkan_koding,koding_kemasan,tanggal_terima_koding,diserahkan_ke_produksi,tanggal_diserahkan," +
  "status_sampel,sampel_pertinggal,tanggal_terima_produksi,selesai,catatan,catatan_sampel,pic,updated_by,updated_at";

export const BRANDS = ["EPI", "AZH"] as const;

/** Status sampel pertinggal (daftar tetap, terpisah dari status produksi sampel). */
export const SAMPEL_PERTINGGAL = ["BELUM DICEK", "ADA", "TIDAK ADA", "TIDAK BERLAKU"] as const;

/** Label project yang dipakai di mana-mana: "AZH — SISIPAN 14". */
export const projectLabel = (p: { brand?: unknown; nama?: unknown }) => (p.brand ? `${p.brand} — ${p.nama}` : String(p.nama ?? ""));

/** Validasi brand opsional (EPI/AZH); kosong = undefined. */
export function optionalBrand(v: unknown, name = "brand"): "EPI" | "AZH" | undefined {
  const b = norm(v == null ? "" : String(v));
  if (!b) return undefined;
  if (b !== "EPI" && b !== "AZH") throw new InputError(`'${name}' harus EPI atau AZH.`);
  return b;
}

/** Validasi filter sampel pertinggal (huruf kecil & garis bawah diterima). */
export function optionalPertinggal(v: unknown): string | undefined {
  const s = norm(v == null ? "" : String(v).replace(/_/g, " "));
  if (!s) return undefined;
  if (!(SAMPEL_PERTINGGAL as readonly string[]).includes(s)) throw new InputError(`sampel_pertinggal harus salah satu dari: ${SAMPEL_PERTINGGAL.join(", ")}.`);
  return s;
}

export function serviceClient(): SupabaseClient {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function check<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

const isSudah = (v: unknown) => norm(v as string) === "SUDAH";
const noLink = (i: Row) => !String(i.file_kemasan ?? "").trim();

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------------ auth

/**
 * Ambil API key dari header "Authorization: Bearer", header "X-API-Key",
 * atau parameter URL ?key= / ?token=. Kunci berlaku bila hash-nya terdaftar
 * dan pemiliknya masih anggota tim yang aktif.
 */
export interface KeyOwner {
  email: string;
  /** kunci boleh menambah/mengubah data (hanya dipakai server MCP) */
  canWrite: boolean;
  /** kunci boleh menghapus item & sampel (MCP dan REST API) */
  canDelete: boolean;
  /** pemilik kunci ber-peran admin (syarat hapus project) */
  isAdmin: boolean;
}

export async function authenticateKey(req: Request, db: SupabaseClient): Promise<KeyOwner | null> {
  const url = new URL(req.url);
  const bearer = (req.headers.get("Authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1];
  const key = (bearer ?? req.headers.get("X-API-Key") ?? url.searchParams.get("key") ?? url.searchParams.get("token") ?? "").trim();
  if (!key.startsWith("msm_")) return null;

  const { data: tok } = await db.from("mcp_tokens").select("id, member_email, can_write, can_delete").eq("token_hash", await sha256Hex(key)).maybeSingle();
  if (!tok) return null;

  const { data: member } = await db
    .from("team_members")
    .select("aktif, role")
    .ilike("email", String(tok.member_email).replace(/[%_\\]/g, "\\$&"))
    .maybeSingle();
  if (!member?.aktif) return null;

  // catat pemakaian terakhir (tidak ditunggu)
  db.from("mcp_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", tok.id).then(() => {});
  return { email: tok.member_email, canWrite: tok.can_write === true, canDelete: tok.can_delete === true, isAdmin: member.role === "admin" };
}

// ------------------------------------------------------------------ data

export async function fetchAllItems(db: SupabaseClient, projectId?: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    let q = db.from("items").select(ITEM_COLS).order("id").range(from, from + 999);
    if (projectId) q = q.eq("project_id", projectId);
    const rows = check(await q) as Row[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

async function fetchProjects(db: SupabaseClient): Promise<Row[]> {
  return check(await db.from("projects").select("id,brand,nama,link_folder_desain,full_cetak,project_selesai,created_at,updated_at").order("created_at")) as Row[];
}

export async function fetchProjectsList(db: SupabaseClient): Promise<Row[]> {
  return fetchProjects(db);
}

/** Pilih project dari daftar menurut nama/nomor (tanpa brand). Lempar InputError bila ganda. */
function matchByName(projects: Row[], raw: string): Row | undefined {
  const key = norm(raw);
  const pick = (list: Row[]): Row | undefined => {
    if (list.length <= 1) return list[0];
    throw new InputError(
      `Project '${raw}' ada lebih dari satu: ${list.map(projectLabel).join(", ")}. Sertakan brand-nya, mis. '${projectLabel(list[0])}' atau isi parameter brand.`,
    );
  };
  const exact = projects.filter((p) => norm(p.nama) === key);
  if (exact.length) return pick(exact);
  if (/^\d+$/.test(key)) {
    const n = String(Number(key));
    const byNumber = projects.filter((p) => {
      const m = /(\d+)$/.exec(norm(p.nama));
      return m !== null && String(Number(m[1])) === n;
    });
    if (byNumber.length) return pick(byNumber);
  }
  const partial = projects.filter((p) => norm(p.nama).includes(key));
  return partial.length === 1 ? partial[0] : undefined;
}

/**
 * Cari project dari id, label ("AZH — SISIPAN 14", "AZH - SISIPAN 14", "AZH SISIPAN 14"),
 * nama ("SISIPAN 14"), atau nomor ("14"). Nama/nomor tanpa brand hanya diterima bila
 * cocok dengan tepat satu project; `brand` (opsional) membatasi pencarian.
 */
export async function resolveProject(db: SupabaseClient, ref: unknown, brand?: unknown): Promise<Row> {
  return pickProject(await fetchProjects(db), ref, brand);
}

/** Bagian murni dari resolveProject (tanpa database), dipakai juga oleh pencarian global. */
export function pickProject(projects: Row[], ref: unknown, brand?: unknown): Row {
  const raw = String(ref ?? "").trim();
  if (!raw) throw new InputError("Parameter 'project' wajib diisi (label mis. 'AZH — SISIPAN 14', nama, nomor, atau id project).");
  const b = optionalBrand(brand);

  const byId = projects.find((p) => p.id === raw);
  if (byId) {
    if (b && byId.brand !== b) throw new InputError(`Project ${projectLabel(byId)} adalah brand ${byId.brand}, bukan ${b}.`);
    return byId;
  }

  // "AZH — SISIPAN 14", "AZH - SISIPAN 14", "AZH: SISIPAN 14", "AZH SISIPAN 14"
  const label = /^(EPI|AZH)(?:\s*[—–\-:|/]\s*|\s+)(.+)$/.exec(norm(raw));
  let hit: Row | undefined;
  if (label && (!b || b === label[1])) hit = matchByName(projects.filter((p) => p.brand === label[1]), label[2]);
  if (label && b && b !== label[1] && !projects.some((p) => norm(p.nama) === norm(raw))) {
    throw new InputError(`Project '${raw}' bertuliskan brand ${label[1]}, tetapi parameter brand = ${b}.`);
  }
  // nama project yang memang diawali kata EPI/AZH, atau nama/nomor tanpa brand
  hit ??= matchByName(b ? projects.filter((p) => p.brand === b) : projects, raw);

  if (!hit) {
    const pool = b ? projects.filter((p) => p.brand === b) : projects;
    throw new InputError(`Project '${raw}'${b ? ` (brand ${b})` : ""} tidak ditemukan. Project yang ada: ${pool.map(projectLabel).join(", ") || "(belum ada)"}.`, 404);
  }
  return hit;
}

/** Item lengkap: kolom isi + hasil hitungan aplikasi (langkah, status, status desain). */
export function itemView(it: Row, projectLabelText?: string): Json {
  const d = derive(it);
  return {
    id: it.id,
    ...(projectLabelText ? { project: projectLabelText } : {}),
    project_id: it.project_id,
    brand: it.brand,
    nama_produk: it.nama_produk,
    gramasi: it.gramasi,
    no_batch: it.no_batch,
    tanggal_batch: d.tanggalBatch || null,
    tanggal_cpb: it.tanggal_cpb ?? null,
    sediaan: it.sediaan,
    pic: it.pic,
    kebutuhan: it.kebutuhan,
    langkah_berikutnya: d.langkah,
    status: d.status,
    status_desain: d.statusDesain,
    cek_kemasan: it.cek_kemasan,
    file_kemasan: it.file_kemasan,
    kemasan: it.kemasan,
    kelompok_koding: it.kelompok_koding,
    diserahkan_ke_koding: it.diserahkan_ke_koding,
    tgl_serah_ke_koding: it.tanggal_diserahkan_koding,
    koding_kemasan: it.koding_kemasan,
    tgl_terima_dari_koding: it.tanggal_terima_koding,
    diserahkan_ke_produksi: it.diserahkan_ke_produksi,
    tgl_serah_ke_produksi: it.tanggal_diserahkan,
    status_sampel: it.status_sampel,
    sampel_pertinggal: it.sampel_pertinggal ?? null,
    tgl_terima_dari_produksi: it.tanggal_terima_produksi,
    selesai: it.selesai,
    catatan: it.catatan,
    catatan_sampel: it.catatan_sampel,
    diubah_oleh: it.updated_by,
    diubah_pada: it.updated_at,
  };
}

function stepCounts(items: Row[]): Record<string, number> {
  const c: Record<string, number> = Object.fromEntries(STEP_ORDER.map((s) => [s, 0]));
  for (const it of items) c[langkahBerikutnya(it)]++;
  return c;
}

function projectSummary(p: Row, items: Row[]): Json {
  const total = items.length;
  const steps = stepCounts(items);
  return {
    id: p.id,
    brand: p.brand,
    nama: p.nama,
    label: projectLabel(p),
    total_item: total,
    persen_selesai: total ? Math.round((steps[STEP.SELESAI] / total) * 100) : 0,
    per_langkah: steps,
    full_cetak: p.full_cetak,
    project_selesai: p.project_selesai,
    link_folder_desain: p.link_folder_desain,
  };
}

function rekapKebutuhan(items: Row[]): Json {
  const blank = () => ({ jumlah: 0, selesai: 0, belum: 0 });
  const out: Record<string, Record<string, ReturnType<typeof blank>>> = {};
  for (const k of [...REKAP_KEBUTUHAN, "TOTAL"]) out[k] = { EPI: blank(), AZH: blank(), total: blank() };
  for (const it of items) {
    const k = kebutuhanKategori(it);
    out[k] ??= { EPI: blank(), AZH: blank(), total: blank() };
    for (const row of [out[k], out.TOTAL]) {
      for (const col of [it.brand, "total"]) {
        const cell = row[col] ?? (row[col] = blank());
        cell.jumlah++;
        isSudah(it.selesai) ? cell.selesai++ : cell.belum++;
      }
    }
  }
  return out;
}

/** Brand sebuah kelompok: 'EPI', 'AZH', atau 'CAMPURAN' (kelompok lama yang belum dirapikan). */
function groupBrand(rows: Row[]): string {
  const brands = [...new Set(rows.map((r) => r.brand))];
  return brands.length === 1 ? brands[0] : "CAMPURAN";
}

function groupByKelompok(items: Row[]): [string, Row[]][] {
  const groups = new Map<string, Row[]>();
  for (const it of items) {
    const l = norm(it.kelompok_koding);
    if (l) groups.set(l, [...(groups.get(l) ?? []), it]);
  }
  return [...groups.entries()].sort(([x], [y]) => compareKelompok(x, y));
}

// ------------------------------------------------------------ operasi baca

export async function listProjects(db: SupabaseClient, opts: { sembunyikan_selesai?: boolean; brand?: unknown } = {}): Promise<Json[]> {
  const brand = optionalBrand(opts.brand);
  const [projects, items] = await Promise.all([fetchProjects(db), fetchAllItems(db)]);
  const byProject = new Map<string, Row[]>();
  for (const it of items) byProject.set(it.project_id, [...(byProject.get(it.project_id) ?? []), it]);
  return projects
    .filter((p) => !opts.sembunyikan_selesai || norm(p.project_selesai) !== "SUDAH")
    .filter((p) => !brand || p.brand === brand)
    .map((p) => projectSummary(p, byProject.get(p.id) ?? []));
}

export async function getProject(db: SupabaseClient, ref: unknown, brand?: unknown): Promise<Json> {
  const p = await resolveProject(db, ref, brand);
  const items = await fetchAllItems(db, p.id);
  return {
    project: projectSummary(p, items),
    rekap_monitoring: rekapKebutuhan(items),
    kelompok_koding: groupByKelompok(items).map(([label, list]) => ({
      kelompok: label,
      brand: groupBrand(list),
      jumlah_item: list.length,
      sudah_diserahkan: list.every((i) => isSudah(i.diserahkan_ke_koding)),
      nama_tidak_baku: kelompokNumber(label) === null,
    })),
    item_tanpa_link_file: items.filter(noLink).length,
  };
}

export interface ItemFilters {
  project?: unknown;
  query?: string;
  /** filter brand item; juga membedakan project bernama sama */
  brand?: string;
  langkah_berikutnya?: string;
  kebutuhan?: string;
  kelompok_koding?: string;
  /** potongan nama PIC; '-' = item tanpa PIC */
  pic?: string;
  /** BELUM DICEK / ADA / TIDAK ADA / TIDAK BERLAKU */
  sampel_pertinggal?: string;
  selesai?: boolean;
  tanpa_link_file?: boolean;
  limit?: number;
  offset?: number;
}

export async function searchItems(db: SupabaseClient, f: ItemFilters, maxLimit = 300): Promise<Json> {
  const brand = optionalBrand(f.brand);
  const pertinggal = optionalPertinggal(f.sampel_pertinggal);
  if (f.langkah_berikutnya && !(STEP_ORDER as string[]).includes(f.langkah_berikutnya)) {
    throw new InputError(`langkah_berikutnya harus salah satu dari: ${STEP_ORDER.join(", ")}.`);
  }
  const project = f.project ? await resolveProject(db, f.project, brand) : null;
  const projects = project ? [project] : await fetchProjects(db);
  const names = new Map(projects.map((p) => [p.id, projectLabel(p)]));
  let items = await fetchAllItems(db, project?.id);
  const q = norm(f.query);
  if (q) items = items.filter((i) => `${norm(i.nama_produk)} ${norm(i.no_batch)}`.includes(q));
  if (brand) items = items.filter((i) => i.brand === brand);
  if (pertinggal) items = items.filter((i) => norm(i.sampel_pertinggal) === pertinggal);
  if (f.langkah_berikutnya) items = items.filter((i) => langkahBerikutnya(i) === f.langkah_berikutnya);
  if (f.kebutuhan) items = items.filter((i) => kebutuhanKategori(i) === norm(f.kebutuhan));
  if (f.kelompok_koding) {
    const k = norm(f.kelompok_koding);
    items = items.filter((i) => (k === "-" ? !norm(i.kelompok_koding) : norm(i.kelompok_koding) === k));
  }
  if (f.pic) {
    const pic = norm(f.pic);
    items = items.filter((i) => (pic === "-" ? !norm(i.pic) : norm(i.pic).includes(pic)));
  }
  if (typeof f.selesai === "boolean") items = items.filter((i) => isSudah(i.selesai) === f.selesai);
  if (f.tanpa_link_file) items = items.filter(noLink);

  const limit = Math.min(Math.max(Math.trunc(Number(f.limit)) || 100, 1), maxLimit);
  const offset = Math.max(Math.trunc(Number(f.offset)) || 0, 0);
  const sorted = sortItems(items);
  const page = sorted.slice(offset, offset + limit);
  return {
    total_cocok: sorted.length,
    offset,
    limit,
    ditampilkan: page.length,
    items: page.map((i) => itemView(i, names.get(i.project_id))),
  };
}

export async function getKodingGroups(db: SupabaseClient, ref: unknown, sertakanSudahDiserahkan = true, brand?: unknown): Promise<Json> {
  const p = await resolveProject(db, ref, brand);
  const items = await fetchAllItems(db, p.id);
  const brief = (i: Row) => ({
    id: i.id,
    brand: i.brand,
    nama_produk: i.nama_produk,
    gramasi: i.gramasi,
    no_batch: i.no_batch,
    tanggal_cpb: i.tanggal_cpb ?? null,
    sediaan: i.sediaan,
    pic: i.pic,
    sampel_pertinggal: i.sampel_pertinggal ?? null,
    file_kemasan: i.file_kemasan,
    diserahkan_ke_koding: i.diserahkan_ke_koding,
    tgl_serah_ke_koding: i.tanggal_diserahkan_koding,
    koding_kemasan: i.koding_kemasan,
    tgl_terima_dari_koding: i.tanggal_terima_koding,
    catatan: i.catatan,
    catatan_sampel: i.catatan_sampel,
  });
  const kelompok = groupByKelompok(items)
    .map(([label, rows]) => ({
      kelompok: label,
      brand: groupBrand(rows),
      nama_tidak_baku: kelompokNumber(label) === null,
      jumlah_item: rows.length,
      sudah_diserahkan: rows.every((i) => isSudah(i.diserahkan_ke_koding)),
      tanpa_link_file: rows.filter(noLink).length,
      items: sortItems(rows).map(brief),
    }))
    .filter((g) => sertakanSudahDiserahkan || !g.sudah_diserahkan);
  const belum = sortItems(items.filter((i) => langkahBerikutnya(i) === STEP.SERAHKAN_KODING && !norm(i.kelompok_koding)));
  return { project: projectLabel(p), brand: p.brand, kelompok, belum_berkelompok: belum.map(brief) };
}

// ------------------------------------------------------------ sampel belum ada (tampilan item)

/** Pesan untuk tool/endpoint lama tabel sample_missing yang tidak dipakai lagi. */
export const PESAN_SAMPEL_LAMA =
  "Daftar 'Sampel Belum Ada' terpisah (tabel sample_missing) tidak dipakai lagi. 'Sampel Belum Ada' kini tampilan dari item project: " +
  "item dengan sampel_pertinggal 'TIDAK ADA' atau 'BELUM DICEK'. Untuk mencatat sampel, pakai add_items (item baru) atau update_items " +
  "(item yang sudah ada, cari id-nya lewat search_items / global_search) dengan sampel_pertinggal: 'TIDAK ADA', 'BELUM DICEK', 'ADA', atau 'TIDAK BERLAKU'. " +
  "Untuk melihat daftarnya pakai list_missing_samples (REST: GET /samples).";

export const STATUS_SAMPEL_BELUM_ADA = ["TIDAK ADA", "BELUM DICEK"] as const;

export interface MissingSampleFilters {
  /** 'TIDAK ADA' (bawaan), 'BELUM DICEK', atau 'semua' (keduanya) */
  status?: unknown;
  brand?: unknown;
  project?: unknown;
  query?: unknown;
  limit?: number;
  offset?: number;
}

/**
 * "Sampel Belum Ada" = item (satu sumber data) yang sampel pertinggalnya TIDAK ADA
 * atau BELUM DICEK. Bawaan hanya TIDAK ADA.
 */
function missingStatus(v: unknown): readonly string[] {
  const raw = norm(v == null ? "" : String(v).replace(/_/g, " "));
  if (!raw) return ["TIDAK ADA"];
  if (raw === "SEMUA") return STATUS_SAMPEL_BELUM_ADA;
  if ((STATUS_SAMPEL_BELUM_ADA as readonly string[]).includes(raw)) return [raw];
  throw new InputError("'status' harus 'TIDAK ADA' (bawaan), 'BELUM DICEK', atau 'semua' (keduanya).");
}

export async function listMissingSamples(db: SupabaseClient, f: MissingSampleFilters = {}, maxLimit = 300): Promise<Json> {
  const status = missingStatus(f.status);
  const brand = optionalBrand(f.brand);
  const hasProject = f.project !== undefined && f.project !== null && String(f.project).trim() !== "";
  const project = hasProject ? await resolveProject(db, f.project, brand) : null;
  const projects = project ? [project] : await fetchProjects(db);
  const names = new Map(projects.map((p) => [p.id, projectLabel(p)]));

  let items = (await fetchAllItems(db, project?.id)).filter((i) => (STATUS_SAMPEL_BELUM_ADA as readonly string[]).includes(norm(i.sampel_pertinggal)));
  if (brand) items = items.filter((i) => i.brand === brand);
  const q = norm(f.query == null ? "" : String(f.query));
  if (q) items = items.filter((i) => `${norm(i.nama_produk)} ${norm(i.no_batch)} ${norm(i.gramasi)} ${norm(i.pic)}`.includes(q));
  const jumlah = {
    tidak_ada: items.filter((i) => norm(i.sampel_pertinggal) === "TIDAK ADA").length,
    belum_dicek: items.filter((i) => norm(i.sampel_pertinggal) === "BELUM DICEK").length,
  };
  items = items.filter((i) => status.includes(norm(i.sampel_pertinggal)));

  const limit = Math.min(Math.max(Math.trunc(Number(f.limit)) || maxLimit, 1), maxLimit);
  const offset = Math.max(Math.trunc(Number(f.offset)) || 0, 0);
  const sorted = sortItems(items);
  const page = sorted.slice(offset, offset + limit);
  return {
    filter_status: status.length > 1 ? "semua (TIDAK ADA + BELUM DICEK)" : status[0],
    ...(project ? { filter_project: projectLabel(project) } : {}),
    jumlah,
    total_cocok: sorted.length,
    offset,
    limit,
    ditampilkan: page.length,
    items: page.map((i) => itemView(i, names.get(i.project_id))),
  };
}

// ------------------------------------------------------------ master produk

export const PRODUCT_COLS = "id,brand,nama,kode,sediaan,gramasi,kemasan,alias,catatan,aktif,updated_by,updated_at";

export async function fetchProducts(db: SupabaseClient, brand?: string): Promise<Row[]> {
  let q = db.from("products").select(PRODUCT_COLS).order("brand").order("nama");
  if (brand) q = q.eq("brand", brand);
  return check(await q) as Row[];
}

/**
 * Cocokkan nama produk dengan master produk satu brand, lewat nama resmi atau alias
 * (huruf besar/kecil & spasi diabaikan). Sama dengan src/lib/products.ts.
 */
export function findProduct(products: Row[], brand: string, nama: unknown): { product: Row; lewatAlias: boolean } | null {
  const key = norm(nama == null ? "" : String(nama));
  if (!key) return null;
  const list = products.filter((p) => p.brand === brand);
  const byName = list.find((p) => norm(p.nama) === key);
  if (byName) return { product: byName, lewatAlias: false };
  const byAlias = list.find((p) => (Array.isArray(p.alias) ? p.alias : []).some((a: unknown) => norm(String(a ?? "")) === key));
  return byAlias ? { product: byAlias, lewatAlias: true } : null;
}

/** Gramasi dibandingkan tanpa beda spasi/huruf: "180 g" = "180G". */
export const sameGramasi = (a: unknown, b: unknown) =>
  norm(a == null ? "" : String(a)).replace(/\s+/g, "") === norm(b == null ? "" : String(b)).replace(/\s+/g, "");

export const productView = (p: Row): Json => ({
  id: p.id,
  brand: p.brand,
  nama: p.nama,
  kode: p.kode ?? null,
  sediaan: p.sediaan ?? null,
  gramasi: p.gramasi ?? null,
  kemasan: p.kemasan ?? null,
  alias: Array.isArray(p.alias) ? p.alias : [],
  catatan: p.catatan ?? null,
  aktif: p.aktif !== false,
  diubah_oleh: p.updated_by ?? null,
  diubah_pada: p.updated_at ?? null,
});

/** Daftar master produk. aktif: true (bawaan) = hanya aktif, false = hanya nonaktif, 'semua' = keduanya. */
export async function listProducts(db: SupabaseClient, f: { brand?: unknown; query?: unknown; aktif?: unknown } = {}): Promise<Json> {
  const brand = optionalBrand(f.brand);
  const a = f.aktif;
  let aktif: boolean | "semua";
  if (a === undefined || a === null || a === "") aktif = true;
  else if (typeof a === "boolean") aktif = a;
  else if (norm(String(a)) === "SEMUA") aktif = "semua";
  else throw new InputError("'aktif' harus true (bawaan), false, atau 'semua'.");
  let rows = await fetchProducts(db, brand);
  if (aktif !== "semua") rows = rows.filter((p) => (p.aktif !== false) === aktif);
  const q = norm(f.query == null ? "" : String(f.query));
  if (q) {
    rows = rows.filter((p) => [p.nama, p.kode, ...(Array.isArray(p.alias) ? p.alias : [])].some((v) => norm(v == null ? "" : String(v)).includes(q)));
  }
  return { total: rows.length, filter_aktif: aktif, produk: rows.map(productView) };
}

// ------------------------------------------------------------ riwayat perubahan

const AUDIT_COLS = "id,table_name,record_id,project_id,action,changes,changed_by,source,at";
const AKSI: Record<string, string> = { INSERT: "TAMBAH", UPDATE: "UBAH", DELETE: "HAPUS" };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "2026-12-08T01:34:00Z" → "08/12/2026 08:34" (WIB). */
export function formatWib(ts: unknown): string | null {
  const d = new Date(String(ts ?? ""));
  if (isNaN(d.getTime())) return null;
  const w = new Date(d.getTime() + 7 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(w.getUTCDate())}/${p(w.getUTCMonth() + 1)}/${w.getUTCFullYear()} ${p(w.getUTCHours())}:${p(w.getUTCMinutes())}`;
}

/** Nilai riwayat agar mudah dibaca: kosong, daftar dipisah koma, ya/tidak. */
function readableValue(v: unknown): string {
  if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) return "kosong";
  if (Array.isArray(v)) return v.length ? v.map((x) => readableValue(x)).join(", ") : "kosong";
  if (typeof v === "boolean") return v ? "ya" : "tidak";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Satu baris audit_log → bentuk yang mudah dibaca (perubahan per kolom lama → baru). */
export function formatHistoryEntry(e: Row, recordLabel?: string | null): Json {
  const changes: Record<string, unknown> = e.changes && typeof e.changes === "object" && !Array.isArray(e.changes) ? e.changes : {};
  const perubahan = Object.entries(changes).map(([kolom, pair]) => {
    const [lama, baru] = Array.isArray(pair) ? pair : [null, pair];
    return { kolom, lama: lama ?? null, baru: baru ?? null };
  });
  const ringkasan = e.action === "DELETE"
    ? "Dihapus (salinan ada di arsip; bisa dipulihkan dari menu Arsip di aplikasi)."
    : e.action === "INSERT"
      ? `Dibuat: ${perubahan.map((p) => `${p.kolom}: ${readableValue(p.baru)}`).join("; ")}`
      : perubahan.map((p) => `${p.kolom}: ${readableValue(p.lama)} → ${readableValue(p.baru)}`).join("; ");
  return {
    id: e.id,
    waktu: e.at,
    waktu_wib: formatWib(e.at),
    aksi: AKSI[e.action] ?? e.action,
    tabel: e.table_name,
    record_id: e.record_id ?? null,
    ...(recordLabel ? { record: recordLabel } : {}),
    oleh: e.changed_by ?? null,
    sumber: e.source ?? null,
    perubahan,
    ringkasan,
  };
}

const recordLabelOf = (table: string, d: Row | undefined): string | null => {
  if (!d) return null;
  if (table === "items") return [d.nama_produk, d.no_batch].filter(Boolean).join(" · ") || null;
  if (table === "projects") return projectLabel(d);
  if (table === "products") return d.brand ? `${d.brand} — ${d.nama}` : d.nama ?? null;
  return null;
};

/** Label item (aktif atau dari arsip) untuk daftar riwayat satu project. */
async function itemLabels(db: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const live = check(await db.from("items").select("id,nama_produk,no_batch").in("id", chunk)) as Row[];
    for (const r of live) out.set(r.id, recordLabelOf("items", r)!);
    const missing = chunk.filter((id) => !out.has(id));
    if (missing.length) {
      const gone = check(await db.from("deleted_records").select("record_id,data").eq("table_name", "items").in("record_id", missing)) as Row[];
      for (const r of gone) if (!out.has(r.record_id)) out.set(r.record_id, `${recordLabelOf("items", r.data) ?? "item"} (terhapus)`);
    }
  }
  return out;
}

/**
 * Riwayat perubahan (tabel audit_log, diisi trigger database): satu item (item_id)
 * atau satu project beserta itemnya (project). Terbaru dulu.
 */
export async function getRecordHistory(
  db: SupabaseClient,
  f: { item_id?: unknown; project?: unknown; brand?: unknown; limit?: unknown },
  maxLimit = 300,
): Promise<Json> {
  const itemId = String(f.item_id ?? "").trim();
  const projectRef = String(f.project ?? "").trim();
  if (!itemId === !projectRef) throw new InputError("Isi salah satu: 'item_id' (riwayat satu item) atau 'project' (riwayat project beserta itemnya).");
  const limit = Math.min(Math.max(Math.trunc(Number(f.limit)) || 50, 1), maxLimit);
  const q = db.from("audit_log").select(AUDIT_COLS).order("at", { ascending: false }).order("id", { ascending: false }).limit(limit);

  if (itemId) {
    if (!UUID_RE.test(itemId)) throw new InputError(`'item_id' = '${itemId}' bukan id yang valid. Cari id item lewat search_items / global_search.`);
    const entries = check(await q.eq("record_id", itemId)) as Row[];
    const item = check(await db.from("items").select("id,project_id,brand,nama_produk,no_batch").eq("id", itemId).maybeSingle()) as Row | null;
    let label = recordLabelOf("items", item ?? undefined);
    let projectText: string | null = null;
    if (item) {
      const p = check(await db.from("projects").select("id,brand,nama").eq("id", item.project_id).maybeSingle()) as Row | null;
      projectText = p ? projectLabel(p) : null;
    } else {
      const gone = check(await db.from("deleted_records").select("data,project_nama").eq("record_id", itemId).limit(1)) as Row[];
      if (gone[0]) {
        label = `${recordLabelOf("items", gone[0].data) ?? "item"} (terhapus)`;
        projectText = gone[0].project_nama ?? null;
      }
    }
    if (!item && entries.length === 0 && !label) throw new InputError(`Item dengan id '${itemId}' tidak ditemukan dan tidak punya riwayat.`, 404);
    return {
      item: { id: itemId, label, project: projectText, masih_ada: !!item },
      limit,
      ditampilkan: entries.length,
      riwayat: entries.map((e) => formatHistoryEntry(e, label)),
    };
  }

  let projectId: string;
  let projectText: string;
  try {
    const p = await resolveProject(db, projectRef, f.brand);
    projectId = p.id;
    projectText = projectLabel(p);
  } catch (e) {
    // project yang sudah dihapus masih bisa dilihat riwayatnya lewat id
    if (!(e instanceof InputError) || !UUID_RE.test(projectRef)) throw e;
    projectId = projectRef;
    projectText = `${projectRef} (tidak ada lagi)`;
  }
  const entries = check(await q.eq("project_id", projectId)) as Row[];
  const ids = [...new Set(entries.filter((e) => e.table_name === "items" && e.record_id).map((e) => String(e.record_id)))];
  const labels = await itemLabels(db, ids);
  return {
    project: projectText,
    project_id: projectId,
    limit,
    ditampilkan: entries.length,
    riwayat: entries.map((e) => formatHistoryEntry(e, e.table_name === "items" ? labels.get(e.record_id) ?? null : e.table_name === "projects" ? projectText : null)),
  };
}

// ------------------------------------------------------------ pencarian global

export interface GlobalSearchOptions {
  query?: unknown;
  brand?: unknown;
  project?: unknown;
  sampel_pertinggal?: unknown;
  /** true = hanya yang selesai (item: kolom Selesai; project: Project Selesai); false = yang belum */
  selesai?: boolean;
  /** bawaan true: ikut cari di arsip data terhapus (deleted_records) */
  sertakan_terhapus?: boolean;
  limit?: number;
}

/** Kolom item yang ikut dicari (urutan = urutan di 'cocok_di'). */
const SEARCH_FIELDS = [
  "nama_produk",
  "no_batch",
  "gramasi",
  "pic",
  "kelompok_koding",
  "catatan",
  "catatan_sampel",
  "sediaan",
  "kebutuhan",
  "status_sampel",
  "sampel_pertinggal",
  "tanggal_cpb",
] as const;

/** "2026-10-02" → "2026-10-02 02/10/2026" agar bisa dicari dalam dua bentuk. */
function dateForms(v: unknown): string {
  const s = String(v ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[3]}/${m[2]}/${m[1]}` : s;
}

/** Kata kunci ternormalisasi; tanggal D/M/YYYY dirapikan jadi DD/MM/YYYY. */
export function searchTerms(query: unknown): { phrase: string; words: string[] } {
  const fixDate = (w: string) => {
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(w);
    return m ? `${m[1].padStart(2, "0")}/${m[2].padStart(2, "0")}/${m[3]}` : w;
  };
  const words = norm(query == null ? "" : String(query)).split(" ").filter(Boolean).map(fixDate);
  return { phrase: words.join(" "), words: [...new Set(words)] };
}

/**
 * Cocokkan kata kunci dengan kolom-kolom sebuah record. Cocok bila seluruh frasa ada di
 * salah satu kolom (potongan teks di mana saja), atau, untuk beberapa kata, setiap kata
 * menjadi awal sebuah kata di salah satu kolom (mis. "gifix 13" cocok dengan GIFIX di
 * "AZH — SISIPAN 13", tetapi "12" tidak cocok dengan batch "010126").
 * Hasil: daftar kolom yang cocok, atau null bila tidak cocok.
 */
export function matchFields(fields: Record<string, unknown>, terms: { phrase: string; words: string[] }): string[] | null {
  const vals = Object.entries(fields).map(([k, v]) => [k, norm(k === "tanggal_cpb" ? dateForms(v) : v == null ? "" : String(v))] as const);
  const phraseHits = vals.filter(([, v]) => v.includes(terms.phrase)).map(([k]) => k);
  if (phraseHits.length) return phraseHits;
  if (terms.words.length < 2) return null;
  const tokens = vals.map(([k, v]) => [k, v.split(/[\s—–,;:()]+/).filter(Boolean)] as const);
  const hit = (toks: readonly string[], w: string) => toks.some((t) => t.startsWith(w));
  if (!terms.words.every((w) => tokens.some(([, toks]) => hit(toks, w)))) return null;
  return tokens.filter(([, toks]) => terms.words.some((w) => hit(toks, w))).map(([k]) => k);
}

async function fetchDeletedRecords(db: SupabaseClient): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const rows = check(
      await db
        .from("deleted_records")
        .select("id,table_name,record_id,project_nama,data,deleted_by,deleted_via,deleted_at")
        .order("deleted_at", { ascending: false })
        .range(from, from + 999),
    ) as Row[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

const TYPE_ORDER: Record<string, number> = { project: 0, item: 1, terhapus: 2 };

/**
 * Pencarian global (baca-saja): item semua project (aktif & selesai), project itu sendiri,
 * dan arsip data terhapus. Setiap hasil menyebut lokasi datanya.
 */
export async function globalSearch(db: SupabaseClient, o: GlobalSearchOptions, maxLimit = 200): Promise<Json> {
  const terms = searchTerms(o.query);
  if (terms.phrase.length < 2) throw new InputError("Parameter 'query' wajib diisi, minimal 2 karakter.");
  const brand = optionalBrand(o.brand);
  const pertinggal = optionalPertinggal(o.sampel_pertinggal);
  const sertakanTerhapus = o.sertakan_terhapus !== false;
  const limit = Math.min(Math.max(Math.trunc(Number(o.limit)) || 50, 1), maxLimit);

  const [projects, items, deleted] = await Promise.all([
    fetchProjects(db),
    fetchAllItems(db),
    sertakanTerhapus ? fetchDeletedRecords(db) : Promise.resolve([] as Row[]),
  ]);
  return runGlobalSearch({ projects, items, deleted }, { terms, brand, pertinggal, project: o.project, selesai: o.selesai, limit });
}

/** Bagian murni dari globalSearch (tanpa database) agar mudah diuji. */
export function runGlobalSearch(
  data: { projects: Row[]; items: Row[]; deleted: Row[] },
  f: { terms: { phrase: string; words: string[] }; brand?: string; pertinggal?: string; project?: unknown; selesai?: boolean; limit: number },
): Json {
  const { projects, items, deleted } = data;
  const project = f.project !== undefined && f.project !== null && String(f.project).trim() ? pickProject(projects, f.project, f.brand) : null;
  const byId = new Map(projects.map((p) => [p.id, p]));
  // project terbaru lebih dulu
  const rank = new Map([...projects].sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""))).map((p, i) => [p.id, i]));
  const okSelesai = (v: unknown) => typeof f.selesai !== "boolean" || isSudah(v) === f.selesai;
  const blank = { nama_produk: null, no_batch: null, gramasi: null, pic: null, tanggal_cpb: null, sampel_pertinggal: null, langkah_berikutnya: null };

  // ---- project
  const projectHits: Json[] = [];
  if (!f.pertinggal) {
    for (const p of projects) {
      if (f.brand && p.brand !== f.brand) continue;
      if (project && p.id !== project.id) continue;
      if (!okSelesai(p.project_selesai)) continue;
      const cocok = matchFields({ nama: p.nama, label: projectLabel(p), brand: p.brand }, f.terms);
      if (!cocok) continue;
      projectHits.push({
        tipe: "project",
        id: p.id,
        brand: p.brand,
        project: projectLabel(p),
        project_id: p.id,
        ...blank,
        project_selesai: p.project_selesai,
        jumlah_item: items.filter((i) => i.project_id === p.id).length,
        cocok_di: cocok,
      });
    }
  }

  // ---- item
  const itemMatches: { it: Row; p?: Row; cocok: string[] }[] = [];
  for (const it of items) {
    const p = byId.get(it.project_id);
    if (f.brand && it.brand !== f.brand) continue;
    if (project && it.project_id !== project.id) continue;
    if (f.pertinggal && norm(it.sampel_pertinggal) !== f.pertinggal) continue;
    if (!okSelesai(it.selesai)) continue;
    const fields: Record<string, unknown> = Object.fromEntries(SEARCH_FIELDS.map((k) => [k, it[k]]));
    fields.brand = it.brand;
    fields.project = p ? projectLabel(p) : "";
    const cocok = matchFields(fields, f.terms);
    if (cocok) itemMatches.push({ it, p, cocok });
  }
  const sortedItems = sortItems(itemMatches.map((m) => m.it));
  const order = new Map(sortedItems.map((it, i) => [it.id, i]));
  itemMatches.sort((a, b) => (rank.get(a.it.project_id) ?? 1e9) - (rank.get(b.it.project_id) ?? 1e9) || order.get(a.it.id)! - order.get(b.it.id)!);
  const itemHits: Json[] = itemMatches.map(({ it, p, cocok }) => ({
    tipe: "item",
    id: it.id,
    brand: it.brand,
    project: p ? projectLabel(p) : null,
    project_id: it.project_id,
    nama_produk: it.nama_produk,
    no_batch: it.no_batch,
    gramasi: it.gramasi,
    pic: it.pic,
    tanggal_cpb: it.tanggal_cpb ?? null,
    sampel_pertinggal: it.sampel_pertinggal ?? null,
    langkah_berikutnya: langkahBerikutnya(it),
    status_sampel: it.status_sampel,
    selesai: it.selesai,
    cocok_di: cocok,
  }));

  // ---- arsip terhapus
  const deletedHits: Json[] = [];
  for (const r of deleted) {
    const d: Row = r.data && typeof r.data === "object" ? r.data : {};
    const isProject = r.table_name === "projects";
    const b = d.brand ?? null;
    if (f.brand && b !== f.brand) continue;
    if (project && d.project_id !== project.id && r.record_id !== project.id) continue;
    if (f.pertinggal && norm(d.sampel_pertinggal) !== f.pertinggal) continue;
    if (!okSelesai(isProject ? d.project_selesai : d.selesai)) continue;
    const namaProject = isProject ? d.nama : r.project_nama;
    const label = namaProject ? projectLabel({ brand: b, nama: namaProject }) : null;
    const fields: Record<string, unknown> = isProject
      ? { nama: d.nama, label, brand: b }
      : { ...Object.fromEntries(SEARCH_FIELDS.map((k) => [k, d[k]])), brand: b, project: label };
    const cocok = matchFields(fields, f.terms);
    if (!cocok) continue;
    deletedHits.push({
      tipe: "terhapus",
      id: r.record_id,
      arsip_id: r.id,
      tabel_asal: r.table_name,
      brand: b,
      project: label,
      project_id: isProject ? r.record_id : d.project_id ?? null,
      nama_produk: d.nama_produk ?? null,
      no_batch: d.no_batch ?? null,
      gramasi: d.gramasi ?? null,
      pic: d.pic ?? null,
      tanggal_cpb: d.tanggal_cpb ?? null,
      sampel_pertinggal: d.sampel_pertinggal ?? null,
      langkah_berikutnya: null,
      dihapus_oleh: r.deleted_by,
      dihapus_lewat: r.deleted_via,
      dihapus_pada: r.deleted_at,
      cocok_di: cocok,
    });
  }

  const all = [...projectHits, ...itemHits, ...deletedHits].sort((a, b) => TYPE_ORDER[a.tipe as string] - TYPE_ORDER[b.tipe as string]);
  const page = all.slice(0, f.limit);
  return {
    query: f.terms.phrase,
    ...(project ? { filter_project: projectLabel(project) } : {}),
    jumlah: { project: projectHits.length, item: itemHits.length, terhapus: deletedHits.length, total: all.length },
    limit: f.limit,
    ditampilkan: page.length,
    ...(all.length > page.length ? { pesan: `Hanya ${page.length} dari ${all.length} hasil ditampilkan. Persempit kata kunci/filter atau naikkan limit.` } : {}),
    hasil: page,
  };
}
