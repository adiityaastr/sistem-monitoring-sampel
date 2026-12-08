import { supabase } from './supabase';
import type { AuditEntry, Item, ItemInput, MasterOption, McpToken, MemberPrefs, Product, Project, RollbackResult, SampleMissing, TeamMember, Transaction } from './types';
import type { DeletedRecord } from './globalSearch';

function check<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

// ------------------------------------------------------------- projects
export async function fetchProjects(): Promise<Project[]> {
  return check(await supabase.from('projects').select('*').order('created_at', { ascending: false }));
}

export async function fetchProject(id: string): Promise<Project> {
  return check(await supabase.from('projects').select('*').eq('id', id).single());
}

export async function createProject(p: Partial<Project> & Pick<Project, 'nama' | 'brand'>): Promise<Project> {
  return check(await supabase.from('projects').insert(p).select().single());
}

export async function updateProject(id: string, patch: Partial<Project>): Promise<Project> {
  return check(await supabase.from('projects').update(patch).eq('id', id).select().single());
}

export async function deleteProject(id: string, alasan: string): Promise<void> {
  await deleteRows('projects', [id], alasan);
}

// ---------------------------------------------------------------- items
const PAGE = 1000;

/** Ambil semua item (dipaginasi, karena Supabase membatasi 1000 baris). */
export async function fetchItems(projectId?: string): Promise<Item[]> {
  const all: Item[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from('items').select('*').order('id').range(from, from + PAGE - 1);
    if (projectId) q = q.eq('project_id', projectId);
    const rows = check(await q) as Item[];
    all.push(...rows);
    if (rows.length < PAGE) break;
  }
  return all;
}

/** Ringkas: identitas semua item (untuk cek duplikat lintas project). */
export async function fetchBatchIndex(): Promise<Pick<Item, 'id' | 'project_id' | 'brand' | 'nama_produk' | 'no_batch'>[]> {
  const all: Pick<Item, 'id' | 'project_id' | 'brand' | 'nama_produk' | 'no_batch'>[] = [];
  for (let from = 0; ; from += PAGE) {
    const rows = check(await supabase.from('items').select('id, project_id, brand, nama_produk, no_batch').order('id').range(from, from + PAGE - 1)) as typeof all;
    all.push(...rows);
    if (rows.length < PAGE) break;
  }
  return all;
}

export async function updateItem(id: string, patch: Partial<Item>): Promise<Item> {
  return check(await supabase.from('items').update(patch).eq('id', id).select().single());
}

/**
 * Ubah banyak item dalam SATU transaksi tercatat (bisa di-rollback dari menu Transaksi).
 * `changes`: per item kolom yang diubah.
 */
export async function applyItemChanges(
  changes: { id: string; changes: Partial<Item> }[],
  opts: { jenis?: string; label?: string } = {},
): Promise<{ diubah: number; transaction_id: string | null }> {
  if (changes.length === 0) return { diubah: 0, transaction_id: null };
  return check(await supabase.rpc('apply_item_changes', { p_changes: changes, p_jenis: opts.jenis ?? 'UBAH_MASSAL', p_label: opts.label ?? null, p_via: 'WEB' }));
}

/** Ubah massal (nilai sama untuk semua item) lewat transaksi, lalu kembalikan baris terbaru. */
export async function updateItems(ids: string[], patch: Partial<Item>, label?: string): Promise<Item[]> {
  if (ids.length === 0) return [];
  await applyItemChanges(
    ids.map((id) => ({ id, changes: patch })),
    { label },
  );
  const rows: Item[] = [];
  for (let i = 0; i < ids.length; i += 200) rows.push(...(check(await supabase.from('items').select('*').in('id', ids.slice(i, i + 200))) as Item[]));
  return rows;
}

export async function insertItems(rows: ItemInput[]): Promise<Item[]> {
  const out: Item[] = [];
  for (let i = 0; i < rows.length; i += 500) {
    out.push(...(check(await supabase.from('items').insert(rows.slice(i, i + 500)).select()) as Item[]));
  }
  return out;
}

/**
 * Hapus dengan alasan (soft delete): baris diarsipkan otomatis ke deleted_records
 * oleh trigger database dan bisa dipulihkan dari menu Arsip.
 */
export async function deleteRows(table: 'items' | 'projects' | 'products', ids: string[], alasan: string): Promise<number> {
  if (ids.length === 0) return 0;
  return check(await supabase.rpc('delete_rows', { p_table: table, p_ids: ids, p_alasan: alasan, p_via: 'WEB' })) as number;
}

export async function deleteItems(ids: string[], alasan: string): Promise<void> {
  await deleteRows('items', ids, alasan);
}

/** Simpan kelompok koding untuk banyak item dalam satu transaksi tercatat. */
export async function assignKelompok(assignments: Map<string, string | null>, label?: string): Promise<void> {
  await applyItemChanges(
    [...assignments].map(([id, k]) => ({ id, changes: { kelompok_koding: k } })),
    { jenis: 'KELOMPOK_KODING', label: label ?? `Kelompokkan otomatis ${assignments.size} item` },
  );
}

// ------------------------------------------------------ arsip terhapus
/** Arsip semua data yang dihapus (web, MCP, API), terbaru dulu. */
export async function fetchDeletedRecords(limit = 2000): Promise<DeletedRecord[]> {
  return check(
    await supabase
      .from('deleted_records')
      .select('id, table_name, record_id, project_id, project_nama, data, deleted_by, deleted_via, deleted_at, alasan, restored_at, restored_by')
      .order('deleted_at', { ascending: false })
      .limit(limit),
  );
}

/** Pulihkan satu arsip; project ikut memulihkan item-nya yang terhapus bersamanya. */
export async function restoreDeleted(id: string, withItems = true): Promise<{ tabel: string; record_id: string; item_ikut_dipulihkan: number }> {
  return check(await supabase.rpc('restore_deleted', { p_id: id, p_with_items: withItems }));
}

// ------------------------------------------------------ riwayat perubahan
/** Riwayat satu record, atau semua perubahan dalam satu project (terbaru dulu). */
export async function fetchHistory(filter: { recordId?: string; projectId?: string }, limit = 300): Promise<AuditEntry[]> {
  let q = supabase.from('audit_log').select('*').order('at', { ascending: false }).limit(limit);
  if (filter.recordId) q = q.eq('record_id', filter.recordId);
  if (filter.projectId) q = q.eq('project_id', filter.projectId);
  return check(await q);
}

// --------------------------------------------------------- transaksi
export async function fetchTransactions(filter: { projectId?: string } = {}, limit = 300): Promise<Transaction[]> {
  let q = supabase.from('transactions').select('*').order('created_at', { ascending: false }).limit(limit);
  if (filter.projectId) q = q.eq('project_id', filter.projectId);
  return check(await q);
}

/** Semua perubahan dalam satu transaksi (urutan kejadian). */
export async function fetchTransactionChanges(txId: string): Promise<AuditEntry[]> {
  return check(await supabase.from('audit_log').select('*').eq('transaction_id', txId).order('id'));
}

/** Rollback transaksi. simpan=false → pratinjau saja (tidak ada yang berubah). */
export async function rollbackTransaction(txId: string, simpan: boolean): Promise<RollbackResult> {
  return check(await supabase.rpc('rollback_transaction', { p_tx: txId, p_simpan: simpan }));
}

/** Perubahan oleh siapa pun sejak waktu tertentu (untuk notifikasi), terbaru dulu. */
export async function fetchRecentChanges(sinceIso: string, limit = 300): Promise<AuditEntry[]> {
  return check(await supabase.from('audit_log').select('*').gte('at', sinceIso).order('at', { ascending: false }).limit(limit));
}

// ------------------------------------------------------- preferensi anggota
export async function fetchMyPrefs(email: string): Promise<MemberPrefs | null> {
  const rows = check(await supabase.from('member_prefs').select('email, notif_seen_at, notif_muted').ilike('email', email.replace(/[%_\\]/g, '\\$&'))) as MemberPrefs[];
  return rows[0] ?? null;
}

export async function saveMyPrefs(email: string, p: Partial<Omit<MemberPrefs, 'email'>>): Promise<void> {
  check(await supabase.from('member_prefs').upsert({ email: email.toLowerCase(), ...p, updated_at: new Date().toISOString() }));
}

// --------------------------------------------------------- master produk
export async function fetchProducts(): Promise<Product[]> {
  return check(await supabase.from('products').select('*').order('brand').order('nama'));
}

export async function upsertProduct(p: Partial<Product> & Pick<Product, 'brand' | 'nama'>): Promise<Product> {
  return check(await supabase.from('products').upsert(p).select().single());
}

// ---------------------------------------------------------- impor
/** Simpan hasil impor dalam SATU transaksi (semua berhasil atau semua dibatalkan). */
export async function importItems(
  projectId: string,
  inserts: Partial<Item>[],
  updates: { id: string; changes: Partial<Item> }[],
): Promise<{ ditambahkan: number; diperbarui: number }> {
  return check(await supabase.rpc('import_items', { p_project: projectId, p_inserts: inserts, p_updates: updates }));
}

// ------------------------------------------------------- sample_missing
export async function fetchSamples(): Promise<SampleMissing[]> {
  return check(await supabase.from('sample_missing').select('*').order('nama_produk'));
}

export async function insertSamples(rows: Omit<SampleMissing, 'id'>[]): Promise<SampleMissing[]> {
  if (rows.length === 0) return [];
  return check(await supabase.from('sample_missing').insert(rows).select());
}

export async function updateSample(id: string, patch: Partial<SampleMissing>): Promise<SampleMissing> {
  return check(await supabase.from('sample_missing').update(patch).eq('id', id).select().single());
}

export async function deleteSample(id: string): Promise<void> {
  check(await supabase.from('sample_missing').delete().eq('id', id));
}

// ------------------------------------------------------- master_options
export async function fetchOptions(): Promise<MasterOption[]> {
  return check(await supabase.from('master_options').select('*').order('kategori').order('urutan'));
}

export async function upsertOption(o: Partial<MasterOption>): Promise<MasterOption> {
  return check(await supabase.from('master_options').upsert(o).select().single());
}

export async function deleteOption(id: string): Promise<void> {
  check(await supabase.from('master_options').delete().eq('id', id));
}

// --------------------------------------------------------- team_members
export async function fetchMembers(): Promise<TeamMember[]> {
  return check(await supabase.from('team_members').select('*').order('email'));
}

export async function fetchMyMembership(email: string): Promise<TeamMember | null> {
  const rows = check(await supabase.from('team_members').select('*').ilike('email', email.replace(/[%_\\]/g, '\\$&'))) as TeamMember[];
  return rows[0] ?? null;
}

export async function upsertMember(m: Partial<TeamMember>): Promise<TeamMember> {
  return check(await supabase.from('team_members').upsert(m).select().single());
}

// ------------------------------------------------- akun login (khusus admin)
// Dijalankan lewat Edge Function "admin-users" karena membuat akun butuh
// kunci service role yang tidak boleh ada di aplikasi web.

async function callAdminUsers(body: Record<string, unknown>): Promise<{ ok: boolean; created: boolean }> {
  const { data, error } = await supabase.functions.invoke('admin-users', { body });
  if (error) {
    let msg = error.message;
    try {
      const j = await (error as { context?: Response }).context?.json();
      if (j?.error) msg = j.error;
    } catch {
      /* respons bukan JSON */
    }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

/** Buat akun login (langsung aktif) dan daftarkan sebagai anggota tim. */
export function createMemberAccount(p: { email: string; password: string; nama: string | null; role: TeamMember['role'] }) {
  return callAdminUsers({ action: 'create', ...p });
}

/** Ganti kata sandi anggota; akun dibuat bila anggota belum punya. */
export function setMemberPassword(email: string, password: string) {
  return callAdminUsers({ action: 'set_password', email, password });
}

export async function deleteMember(id: string): Promise<void> {
  check(await supabase.from('team_members').delete().eq('id', id));
}

// ------------------------------------------------------------ token MCP
// Token dibuat di browser (acak 32 byte), yang disimpan hanya hash SHA-256.
// Token asli ditampilkan sekali ke pengguna lalu dilupakan aplikasi.

const FUNCTIONS_URL = `${(import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, '') ?? ''}/functions/v1`;
export const MCP_URL = `${FUNCTIONS_URL}/mcp`;
export const API_URL = `${FUNCTIONS_URL}/api`;

export async function fetchMcpTokens(): Promise<McpToken[]> {
  return check(await supabase.from('mcp_tokens').select('id, member_email, label, token_prefix, created_at, last_used_at, can_write, can_delete').order('created_at', { ascending: false }));
}

function toBase64Url(bytes: Uint8Array): string {
  let s = '';
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Buat token baru atas nama pengguna yang login. Mengembalikan token asli (hanya sekali). */
export async function createMcpToken(ownerEmail: string, label: string | null, canWrite = false, canDelete = false): Promise<string> {
  const token = `msm_${toBase64Url(crypto.getRandomValues(new Uint8Array(32)))}`;
  check(
    await supabase.from('mcp_tokens').insert({
      member_email: ownerEmail.toLowerCase(),
      label,
      token_hash: await sha256Hex(token),
      token_prefix: token.slice(0, 12),
      can_write: canWrite,
      can_delete: canDelete,
    }),
  );
  return token;
}

export async function deleteMcpToken(id: string): Promise<void> {
  check(await supabase.from('mcp_tokens').delete().eq('id', id));
}
