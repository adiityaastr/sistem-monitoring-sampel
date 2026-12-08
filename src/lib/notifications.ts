/**
 * Notifikasi dalam aplikasi (rencana §21). Dihitung di browser dari data yang
 * sudah bisa dibaca anggota (RLS membatasi brand), tidak disimpan di database.
 * Hanya waktu terakhir membaca (member_prefs.notif_seen_at) yang disimpan.
 *
 * Setiap notifikasi punya `key` tetap dan `at` = kapan kondisi itu muncul,
 * sehingga "baru sejak terakhir dibaca" bisa dihitung tanpa tabel tambahan.
 */
import { duplicateBatchGroups, itemCreatedAt, itemHref, daysUntil, TENGGAT_HARI, PERTINGGAL_LAMA_HARI } from './quality';
import { batchKey, projectLabel } from './project';
import { langkahBerikutnya, norm, STEP } from './rules';
import type { AuditEntry, Item, Project, Transaction } from './types';

export type NotifKind =
  | 'pertinggal_tidak_ada'
  | 'pertinggal_belum_dicek'
  | 'duplikat'
  | 'batch_baru'
  | 'perubahan_lain'
  | 'status_lama'
  | 'koding_siap'
  | 'produksi_lama'
  | 'rollback'
  | 'tenggat';

export type NotifSeverity = 'merah' | 'kuning' | 'biru' | 'abu';

export interface AppNotification {
  /** id tetap (sama selama kondisinya sama) */
  key: string;
  kind: NotifKind;
  title: string;
  detail: string;
  href: string;
  /** ISO: kapan kondisi ini muncul (untuk "baru sejak terakhir dibaca") */
  at: string;
  severity: NotifSeverity;
}

/** Nama jenis notifikasi (untuk pengaturan bisukan). Urutan = urutan tampilan pengaturan. */
export const NOTIF_KIND_LABEL: Record<NotifKind, string> = {
  pertinggal_tidak_ada: 'Sampel pertinggal tidak ada',
  pertinggal_belum_dicek: 'Sampel pertinggal belum dicek',
  duplikat: 'Batch duplikat',
  batch_baru: 'Batch baru masuk',
  perubahan_lain: 'Perubahan oleh pengguna lain',
  status_lama: 'Status lama tidak berubah',
  koding_siap: 'Kelompok koding siap diserahkan',
  produksi_lama: 'Produksi belum selesai',
  rollback: 'Transaksi di-rollback',
  tenggat: 'Tenggat project',
};

export const NOTIF_SEVERITY_LABEL: Record<NotifSeverity, string> = {
  merah: 'Penting',
  kuning: 'Perlu tindakan',
  biru: 'Info',
  abu: 'Catatan',
};

const SEVERITY_RANK: Record<NotifSeverity, number> = { merah: 0, kuning: 1, biru: 2, abu: 3 };

const DAY = 86_400_000;
export const BARU_HARI = 3;
export const STATUS_LAMA_HARI = 14;
export const PRODUKSI_LAMA_HARI = 14;
export const ROLLBACK_HARI = 7;

export interface NotifInput {
  projects: Project[];
  items: Item[];
  transactions: Transaction[];
  /** audit_log beberapa hari terakhir (terbaru dulu atau acak) */
  recentChanges: AuditEntry[];
  /** email pengguna yang login */
  me: string;
  now: Date;
  /** email (huruf kecil) → nama tampilan; bila kosong dipakai bagian depan email */
  names?: Record<string, string>;
}

const isSudah = (v: string | null | undefined) => norm(v) === 'SUDAH';

function parseTime(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** Tanggal YYYY-MM-DD → awal hari lokal (ms). */
function parseDate(d: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null;
}

/** "dian.putri@x.com" → "Dian.putri" bila nama tidak diketahui. */
export function displayName(email: string | null | undefined, names?: Record<string, string>): string {
  const e = (email ?? '').trim();
  if (!e) return 'Seseorang';
  const n = names?.[e.toLowerCase()];
  if (n) return n;
  const local = e.split('@')[0];
  return local.charAt(0).toUpperCase() + local.slice(1);
}

function groupBy<T>(list: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const t of list) {
    const k = key(t);
    const g = m.get(k);
    if (g) g.push(t);
    else m.set(k, [t]);
  }
  return m;
}

const maxOf = (nums: (number | null)[]): number => nums.reduce<number>((a, b) => (b !== null && b > a ? b : a), 0);
const iso = (ms: number) => new Date(ms).toISOString();
const sampleNames = (items: Item[], max = 3) => {
  const names = [...new Set(items.map((i) => i.nama_produk))];
  return names.slice(0, max).join(', ') + (names.length > max ? `, +${names.length - max} lainnya` : '');
};

export function buildNotifications(input: NotifInput): AppNotification[] {
  const { now, names } = input;
  const nowMs = now.getTime();
  const me = input.me.trim().toLowerCase();
  const byId = new Map(input.projects.map((p) => [p.id, p]));
  const out: AppNotification[] = [];
  const label = (pid: string | null | undefined) => {
    const p = pid ? byId.get(pid) : undefined;
    return p ? projectLabel(p) : 'project lain';
  };
  const projHref = (pid: string | null | undefined) => (pid && byId.has(pid) ? `/project/${pid}` : '/');
  const updated = (i: Item) => parseTime(i.updated_at) ?? parseTime(itemCreatedAt(i));

  // item di project yang masih berjalan (project selesai tidak perlu diingatkan)
  const active = input.items.filter((i) => {
    const p = byId.get(i.project_id);
    return p && !isSudah(p.project_selesai);
  });
  const perProject = (list: Item[]) => groupBy(list, (i) => i.project_id);

  // 1. sampel pertinggal TIDAK ADA (per project)
  for (const [pid, list] of perProject(active.filter((i) => i.sampel_pertinggal === 'TIDAK ADA'))) {
    out.push({
      key: `pertinggal_tidak_ada:${pid}`,
      kind: 'pertinggal_tidak_ada',
      title: `${list.length} sampel pertinggal tidak ada`,
      detail: `${label(pid)}: ${sampleNames(list)}`,
      href: `/project/${pid}`,
      at: iso(maxOf(list.map(updated)) || nowMs),
      severity: 'merah',
    });
  }

  // 2. sampel pertinggal BELUM DICEK > 30 hari (per project)
  const lamaMs = PERTINGGAL_LAMA_HARI * DAY;
  const belumLama = active.filter((i) => {
    if (i.sampel_pertinggal !== 'BELUM DICEK') return false;
    const t = parseTime(itemCreatedAt(i));
    return t !== null && nowMs - t > lamaMs;
  });
  for (const [pid, list] of perProject(belumLama)) {
    out.push({
      key: `pertinggal_belum_dicek:${pid}`,
      kind: 'pertinggal_belum_dicek',
      title: `${list.length} sampel pertinggal belum dicek > ${PERTINGGAL_LAMA_HARI} hari`,
      detail: `${label(pid)}: ${sampleNames(list)}`,
      href: `/project/${pid}`,
      // muncul saat item terakhir melewati batas 30 hari
      at: iso(maxOf(list.map((i) => parseTime(itemCreatedAt(i)))) + lamaMs),
      severity: 'kuning',
    });
  }

  // 3. batch duplikat (per kelompok brand + batch)
  for (const g of duplicateBatchGroups(input.items)) {
    const k = batchKey(g[0].no_batch);
    const lokasi = [...new Set(g.map((i) => label(i.project_id)))];
    out.push({
      key: `duplikat:${g[0].brand}:${k}`,
      kind: 'duplikat',
      title: `Batch duplikat ${g[0].brand} ${k}`,
      detail: `${g.length} item: ${sampleNames(g)} di ${lokasi.join(', ')}`,
      href: itemHref(g[0]),
      at: iso(maxOf(g.map((i) => parseTime(itemCreatedAt(i)) ?? updated(i))) || nowMs),
      severity: 'merah',
    });
  }

  // 4–5. perubahan oleh pengguna lain (3 hari terakhir), per project + orang
  const batasBaru = nowMs - BARU_HARI * DAY;
  const others = input.recentChanges.filter(
    (c) => c.table_name === 'items' && (c.changed_by ?? '').trim().toLowerCase() !== me && (parseTime(c.at) ?? 0) >= batasBaru,
  );
  const newVal = (c: AuditEntry, col: string) => {
    const v = c.changes?.[col];
    return Array.isArray(v) ? v[1] : undefined;
  };

  const inserts = others.filter((c) => c.action === 'INSERT');
  for (const [k, list] of groupBy(inserts, (c) => `${c.project_id ?? ''}|${(c.changed_by ?? '').toLowerCase()}`)) {
    const pid = list[0].project_id;
    const who = displayName(list[0].changed_by, names);
    const contoh = list
      .slice(0, 3)
      .map((c) => [newVal(c, 'nama_produk'), newVal(c, 'no_batch')].filter(Boolean).join(' '))
      .filter(Boolean);
    out.push({
      key: `batch_baru:${k}`,
      kind: 'batch_baru',
      title: `${list.length} batch baru masuk`,
      detail: `${who} menambah ${list.length} batch di ${label(pid)}${contoh.length ? `: ${contoh.join(', ')}${list.length > contoh.length ? ', …' : ''}` : ''}`,
      href: projHref(pid),
      at: iso(maxOf(list.map((c) => parseTime(c.at)))),
      severity: 'biru',
    });
  }

  const edits = others.filter((c) => c.action === 'UPDATE' || c.action === 'DELETE');
  for (const [k, list] of groupBy(edits, (c) => `${c.project_id ?? ''}|${(c.changed_by ?? '').toLowerCase()}`)) {
    const pid = list[0].project_id;
    const who = displayName(list[0].changed_by, names);
    const diubah = new Set(list.filter((c) => c.action === 'UPDATE').map((c) => c.record_id ?? String(c.id))).size;
    const dihapus = new Set(list.filter((c) => c.action === 'DELETE').map((c) => c.record_id ?? String(c.id))).size;
    const parts = [diubah ? `mengubah ${diubah} item` : '', dihapus ? `menghapus ${dihapus} item` : ''].filter(Boolean).join(' dan ');
    const last = maxOf(list.map((c) => parseTime(c.at)));
    out.push({
      key: `perubahan_lain:${k}`,
      kind: 'perubahan_lain',
      title: 'Pengguna lain mengubah data',
      detail: `${who} ${parts} di ${label(pid)}`,
      href: projHref(pid),
      at: iso(last),
      severity: 'biru',
    });
  }

  // 6. status terlalu lama tidak berubah (per project)
  const statusLamaMs = STATUS_LAMA_HARI * DAY;
  const stale = active.filter((i) => {
    if (langkahBerikutnya(i) === STEP.SELESAI || isSudah(i.selesai)) return false;
    const t = parseTime(i.updated_at);
    return t !== null && nowMs - t > statusLamaMs;
  });
  for (const [pid, list] of perProject(stale)) {
    out.push({
      key: `status_lama:${pid}`,
      kind: 'status_lama',
      title: `${list.length} item tidak berubah > ${STATUS_LAMA_HARI} hari`,
      detail: `${label(pid)}: ${sampleNames(list)}`,
      href: `/project/${pid}`,
      at: iso(maxOf(list.map((i) => parseTime(i.updated_at))) + statusLamaMs),
      severity: 'kuning',
    });
  }

  // 7. kelompok koding siap diserahkan (semua item di kelompok masih SERAHKAN KE KODING)
  const grouped = active.filter((i) => (i.kelompok_koding ?? '').trim());
  for (const [k, list] of groupBy(grouped, (i) => `${i.project_id}|${i.brand}|${norm(i.kelompok_koding)}`)) {
    if (!list.every((i) => langkahBerikutnya(i) === STEP.SERAHKAN_KODING)) continue;
    const pid = list[0].project_id;
    out.push({
      key: `koding_siap:${k}`,
      kind: 'koding_siap',
      title: `${norm(list[0].kelompok_koding)} siap diserahkan ke koding`,
      detail: `${label(pid)}: ${list.length} item (${sampleNames(list)})`,
      href: `/project/${pid}?cari=${encodeURIComponent(norm(list[0].kelompok_koding))}`,
      at: iso(maxOf(list.map(updated)) || nowMs),
      severity: 'biru',
    });
  }

  // 8. produksi belum selesai > 14 hari setelah diserahkan (per project)
  const prodMs = PRODUKSI_LAMA_HARI * DAY;
  const prod = active.filter((i) => {
    if (!isSudah(i.diserahkan_ke_produksi) || norm(i.status_sampel) === 'SAMPEL JADI') return false;
    const t = parseDate(i.tanggal_diserahkan);
    return t !== null && nowMs - t > prodMs;
  });
  for (const [pid, list] of perProject(prod)) {
    out.push({
      key: `produksi_lama:${pid}`,
      kind: 'produksi_lama',
      title: `${list.length} sampel belum jadi > ${PRODUKSI_LAMA_HARI} hari di produksi`,
      detail: `${label(pid)}: ${sampleNames(list)}`,
      href: `/project/${pid}`,
      at: iso(maxOf(list.map((i) => parseDate(i.tanggal_diserahkan))) + prodMs),
      severity: 'kuning',
    });
  }

  // 9. transaksi di-rollback 7 hari terakhir
  const batasRb = nowMs - ROLLBACK_HARI * DAY;
  for (const t of input.transactions) {
    if (t.status !== 'DIBATALKAN') continue;
    const when = parseTime(t.rolled_back_at ?? t.created_at);
    if (when === null || when < batasRb) continue;
    const by = t.rolled_back_by ? ` oleh ${displayName(t.rolled_back_by, names)}` : '';
    out.push({
      key: `rollback:${t.id}`,
      kind: 'rollback',
      title: `${t.jenis === 'IMPOR' ? 'Impor' : 'Transaksi'} dibatalkan (rollback)`,
      detail: `${t.label || t.jenis} · ${t.jumlah} baris${t.project_id ? ` · ${label(t.project_id)}` : ''}${by}`,
      href: '/transaksi',
      at: iso(when),
      severity: 'kuning',
    });
  }

  // 10. project mendekati / lewat tenggat
  for (const p of input.projects) {
    if (isSudah(p.project_selesai)) continue;
    const hari = daysUntil(p.tenggat, now);
    const tgl = parseDate(p.tenggat);
    if (hari === null || tgl === null || hari > TENGGAT_HARI) continue;
    const lewat = hari < 0;
    const list = input.items.filter((i) => i.project_id === p.id);
    const done = list.filter((i) => isSudah(i.selesai) || langkahBerikutnya(i) === STEP.SELESAI).length;
    out.push({
      key: `tenggat:${p.id}:${p.tenggat}:${lewat ? 'lewat' : 'dekat'}`,
      kind: 'tenggat',
      title: lewat ? `Lewat tenggat ${-hari} hari` : hari === 0 ? 'Tenggat hari ini' : `Tenggat ${hari} hari lagi`,
      detail: `${projectLabel(p)} · progres ${done}/${list.length} item selesai`,
      href: `/project/${p.id}`,
      at: iso(lewat ? tgl + DAY : tgl - TENGGAT_HARI * DAY),
      severity: lewat ? 'merah' : 'kuning',
    });
  }

  // waktu kondisi tidak boleh di masa depan
  for (const n of out) if (Date.parse(n.at) > nowMs) n.at = iso(nowMs);

  return out.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || Date.parse(b.at) - Date.parse(a.at) || a.key.localeCompare(b.key));
}

/** Notifikasi yang tidak dibisukan. */
export function visibleNotifications(list: AppNotification[], muted: readonly string[]): AppNotification[] {
  const m = new Set(muted);
  return list.filter((n) => !m.has(n.kind));
}

/** Apakah notifikasi muncul setelah terakhir dibaca (belum pernah dibaca = baru). */
export function isUnread(n: AppNotification, seenAt: string | null | undefined): boolean {
  const seen = parseTime(seenAt);
  return seen === null || Date.parse(n.at) > seen;
}

export function countUnread(list: AppNotification[], seenAt: string | null | undefined): number {
  return list.filter((n) => isUnread(n, seenAt)).length;
}

/** "baru saja", "5 menit lalu", "3 jam lalu", "2 hari lalu", lalu tanggal. */
export function relativeTime(atIso: string, now: Date): string {
  const diff = Math.max(0, now.getTime() - Date.parse(atIso));
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'baru saja';
  if (min < 60) return `${min} menit lalu`;
  const jam = Math.floor(min / 60);
  if (jam < 24) return `${jam} jam lalu`;
  const hari = Math.floor(jam / 24);
  if (hari < 30) return `${hari} hari lalu`;
  const d = new Date(atIso);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}
