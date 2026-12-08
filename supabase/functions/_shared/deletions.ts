// =====================================================================
// Operasi HAPUS untuk MCP & REST API.
// - Hanya untuk API key dengan izin hapus (mcp_tokens.can_delete) DAN anggota
//   dengan izin 'Hapus data' (team_members.boleh_hapus), hanya untuk brand yang
//   boleh diakses anggota itu (service role melewati RLS, jadi dicek di sini).
// - Hapus project (beserta semua itemnya) hanya bila pemilik kunci admin.
// - Tanpa `konfirmasi: true` hanya mengembalikan PRATINJAU (tidak menghapus),
//   berapa pun jumlahnya; pratinjau menyebut lokasi setiap baris.
// - Hapus sungguhan wajib menyertakan ALASAN dan berjalan lewat fungsi database
//   delete_rows(). Trigger database mengarsipkan setiap baris yang terhapus
//   (termasuk item yang ikut terhapus bersama project) ke deleted_records
//   beserta siapa, lewat apa, dan alasannya, sehingga bisa dipulihkan dari
//   menu Arsip di aplikasi. Fungsi ini TIDAK menulis ke deleted_records sendiri.
// - Setiap penghapusan = satu transaksi tercatat (delete_rows memanggil begin_tx);
//   transaction_id dikembalikan agar bisa di-rollback.
// =====================================================================

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import {
  assertBrand,
  bolehBrand,
  check,
  InputError,
  ITEM_COLS,
  type Json,
  type KeyOwner,
  PESAN_SAMPEL_LAMA,
  projectLabel,
  requireIzin,
  resolveProject,
  type Row,
} from "./monitoring.ts";

export const MAX_DELETE = 200;
export type Via = "MCP" | "API";

const PESAN_ARSIP = "Data yang dihapus diarsipkan otomatis dan bisa dipulihkan dari menu Arsip di aplikasi (atau restore_record).";
const PESAN_ROLLBACK = "Seluruh penghapusan ini juga bisa dibatalkan sekaligus dengan rollback_transaction memakai transaction_id.";
const MINTA_ALASAN =
  "Tanyakan ALASAN penghapusan ke pengguna, lalu panggil lagi dengan konfirmasi=true dan alasan='<alasan dari pengguna>' HANYA setelah pengguna menyetujui.";

function idList(v: unknown, name: string): string[] {
  if (!Array.isArray(v) || v.length === 0) throw new InputError(`'${name}' harus berupa daftar id berisi minimal 1 id.`);
  if (v.length > MAX_DELETE) throw new InputError(`'${name}' maksimal ${MAX_DELETE} id per panggilan.`);
  return [...new Set(v.map(String))];
}

function requireDelete(who: KeyOwner) {
  if (!who.canDelete) {
    throw new InputError("API key ini tidak punya izin hapus. Buat API key dengan izin 'hapus data' di Pengaturan, bagian Akses AI & API.", 403);
  }
  requireIzin(who, "hapus");
}

/** Alasan penghapusan (wajib saat benar-benar menghapus). */
function requireAlasan(args: Json, via: Via): string {
  const alasan = typeof args.alasan === "string" ? args.alasan.trim() : "";
  if (!alasan) {
    throw new InputError(
      via === "API"
        ? "Parameter 'alasan' wajib diisi untuk menghapus, mis. ?alasan=salah%20input."
        : "'alasan' wajib diisi saat konfirmasi=true. Tanyakan alasan penghapusan ke pengguna, lalu panggil lagi dengan konfirmasi=true dan alasan.",
    );
  }
  if (alasan.length > 500) throw new InputError("'alasan' maksimal 500 karakter.");
  return alasan;
}

/** Hapus lewat fungsi database delete_rows (diarsipkan oleh trigger). Kembalikan jumlah baris terhapus. */
async function deleteRows(db: SupabaseClient, table: "items" | "projects", ids: string[], alasan: string, via: Via, who: KeyOwner): Promise<number> {
  const { data, error } = await db.rpc("delete_rows", { p_table: table, p_ids: ids, p_alasan: alasan, p_via: via, p_by: who.email });
  if (error) {
    if (/delete_rows/i.test(error.message) && /(could not find|does not exist|schema cache)/i.test(error.message)) {
      throw new Error("Fungsi database delete_rows belum tersedia. Jalankan migrasi Tahap 2 (20261208010000_tahap2_produk_audit_arsip_impor.sql) dulu.");
    }
    if (/izin|alasan/i.test(error.message)) throw new InputError(error.message, /izin/i.test(error.message) ? 403 : 400);
    throw new Error(error.message);
  }
  return Number(data ?? 0);
}

/** Id transaksi penghapusan (delete_rows tidak mengembalikannya): dari riwayat DELETE baris yang dihapus. */
async function deleteTransactionId(db: SupabaseClient, recordId: string): Promise<string | null> {
  const { data } = await db.from("audit_log").select("transaction_id").eq("record_id", recordId).eq("action", "DELETE").order("id", { ascending: false }).limit(1);
  return ((data as Row[] | null)?.[0]?.transaction_id as string | undefined) ?? null;
}

const briefItem = (r: Row, projectLabelText?: string) => ({
  id: r.id,
  project: projectLabelText ?? null,
  brand: r.brand,
  nama_produk: r.nama_produk,
  gramasi: r.gramasi,
  no_batch: r.no_batch,
  tanggal_cpb: r.tanggal_cpb ?? null,
  kelompok_koding: r.kelompok_koding,
  sampel_pertinggal: r.sampel_pertinggal ?? null,
  selesai: r.selesai,
});

// ------------------------------------------------------------ item

export async function deleteItems(db: SupabaseClient, who: KeyOwner, args: Json, via: Via): Promise<Json> {
  requireDelete(who);
  const ids = idList(args.item_ids, "item_ids");
  const alasan = args.konfirmasi === true ? requireAlasan(args, via) : null;
  const rows = check(await db.from("items").select(ITEM_COLS).in("id", ids)) as Row[];
  const bad = rows.find((r) => !bolehBrand(who, r.brand));
  if (bad) assertBrand(who, bad.brand);
  const found = new Set(rows.map((r) => r.id));
  const projects = check(await db.from("projects").select("id, brand, nama")) as Row[];
  const labels = new Map(projects.map((p) => [p.id, projectLabel(p)]));
  const preview = rows.map((r) => briefItem(r, labels.get(r.project_id)));
  const tidakDitemukan = ids.filter((id) => !found.has(id));

  if (alasan === null) {
    return {
      dihapus: false,
      pesan: `PRATINJAU: ${rows.length} item akan dihapus. Tampilkan daftar ini ke pengguna. ${MINTA_ALASAN} ${PESAN_ARSIP}`,
      akan_dihapus: preview,
      tidak_ditemukan: tidakDitemukan,
    };
  }
  if (rows.length === 0) return { dihapus: true, jumlah: 0, tidak_ditemukan: tidakDitemukan };

  const n = await deleteRows(db, "items", rows.map((r) => r.id), alasan, via, who);
  const tx = await deleteTransactionId(db, rows[0].id);
  return { dihapus: true, jumlah: n, alasan, transaction_id: tx, items: preview, tidak_ditemukan: tidakDitemukan, arsip: `${PESAN_ARSIP} ${PESAN_ROLLBACK}` };
}

// ------------------------------------------------------------ sampel belum ada (tidak dipakai lagi)

/** Tabel sample_missing tidak dipakai lagi; arahkan ke update_items / sampel_pertinggal. */
export function deleteSamples(_db: SupabaseClient, _who: KeyOwner, _args: Json, via: Via): Promise<Json> {
  return Promise.reject(
    new InputError(
      via === "API"
        ? `${PESAN_SAMPEL_LAMA} Untuk menghapus item pakai DELETE /items/{id}?alasan=…`
        : `${PESAN_SAMPEL_LAMA} Untuk menghapus item pakai delete_items.`,
      410,
    ),
  );
}

// ------------------------------------------------------------ project

export async function deleteProject(db: SupabaseClient, who: KeyOwner, args: Json, via: Via): Promise<Json> {
  requireDelete(who);
  if (!who.isAdmin) throw new InputError("Hapus project hanya boleh dilakukan admin.", 403);
  const alasan = args.konfirmasi === true ? requireAlasan(args, via) : null;
  const p = await resolveProject(db, who, args.project, args.brand);
  assertBrand(who, p.brand);
  const label = projectLabel(p);
  const items = check(await db.from("items").select("id").eq("project_id", p.id)) as Row[];

  if (alasan === null) {
    return {
      dihapus: false,
      pesan: `PRATINJAU: project '${label}' beserta ${items.length} item akan dihapus. ${MINTA_ALASAN} ${PESAN_ARSIP} Project bisa dipulihkan beserta item-nya.`,
      project: { id: p.id, brand: p.brand, nama: p.nama, label },
      jumlah_item: items.length,
    };
  }

  // item ikut terhapus lewat ON DELETE CASCADE dan ikut diarsipkan oleh trigger
  const n = await deleteRows(db, "projects", [p.id], alasan, via, who);
  if (n === 0) throw new InputError(`Project '${label}' tidak terhapus (mungkin sudah dihapus).`, 404);
  const tx = await deleteTransactionId(db, p.id);
  return { dihapus: true, project: label, jumlah_item: items.length, alasan, transaction_id: tx, arsip: `${PESAN_ARSIP} Project bisa dipulihkan beserta item-nya. ${PESAN_ROLLBACK}` };
}
