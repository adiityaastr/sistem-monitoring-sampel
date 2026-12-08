import { describe, expect, it } from 'vitest';
import { buildNotifications, countUnread, displayName, isUnread, relativeTime, visibleNotifications, type AppNotification, type NotifInput, type NotifKind } from './notifications';
import type { AuditEntry, Item, Project, Transaction } from './types';

const NOW = new Date(2026, 11, 8, 10, 0, 0);
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const ME = 'saya@x.com';

function project(p: Partial<Project> & Pick<Project, 'id' | 'brand' | 'nama'>): Project {
  return { link_folder_desain: null, full_cetak: '', project_selesai: 'BELUM', tenggat: null, ...p };
}

/** Item tenang: tidak memicu notifikasi apa pun. */
function item(p: Partial<Item> & { id: string; created_at?: string }): Item {
  return {
    project_id: 'p14',
    brand: 'AZH',
    nama_produk: 'GIFIX',
    gramasi: '180 g',
    no_batch: `B ${p.id}`,
    sediaan: null,
    kebutuhan: 'TIDAK PERLU',
    cek_kemasan: null,
    status_desain_manual: null,
    file_kemasan: null,
    kemasan: null,
    kelompok_koding: null,
    diserahkan_ke_koding: null,
    koding_kemasan: null,
    diserahkan_ke_produksi: null,
    tanggal_diserahkan: null,
    tanggal_diserahkan_koding: null,
    tanggal_terima_koding: null,
    tanggal_terima_produksi: null,
    status_sampel: null,
    tanggal_cpb: '2026-11-01',
    sampel_pertinggal: 'ADA',
    selesai: null,
    catatan: null,
    catatan_sampel: null,
    pic: 'Dian',
    created_at: ago(5),
    updated_at: ago(1),
    ...p,
  } as Item;
}

const projects = [project({ id: 'p14', brand: 'AZH', nama: 'SISIPAN 14' }), project({ id: 'p13', brand: 'EPI', nama: 'SISIPAN 13' })];

let auditId = 0;
function audit(p: Partial<AuditEntry>): AuditEntry {
  return { id: ++auditId, table_name: 'items', record_id: `r${auditId}`, project_id: 'p14', action: 'UPDATE', changes: {}, changed_by: 'dian@x.com', source: 'WEB', at: ago(1), ...p };
}

function tx(p: Partial<Transaction> & { id: string }): Transaction {
  return {
    jenis: 'IMPOR',
    label: 'Impor Excel',
    brand: 'AZH',
    project_id: 'p14',
    source: 'WEB',
    created_by: 'a@x.com',
    created_at: ago(3),
    jumlah: 12,
    status: 'DIBATALKAN',
    rollback_of: null,
    rolled_back_at: ago(2),
    rolled_back_by: 'rina@x.com',
    rolled_back_tx: null,
    ...p,
  };
}

function build(p: Partial<NotifInput>): AppNotification[] {
  return buildNotifications({ projects, items: [], transactions: [], recentChanges: [], me: ME, now: NOW, ...p });
}
const ofKind = (list: AppNotification[], kind: NotifKind) => list.filter((n) => n.kind === kind);

describe('buildNotifications', () => {
  it('data tenang: tidak ada notifikasi', () => {
    expect(build({ items: [item({ id: '1' }), item({ id: '2' })] })).toEqual([]);
  });

  it('sampel pertinggal TIDAK ADA dihitung per project (project selesai diabaikan)', () => {
    const ps = [...projects, project({ id: 'p10', brand: 'AZH', nama: 'SISIPAN 10', project_selesai: 'SUDAH' })];
    const list = build({
      projects: ps,
      items: [
        item({ id: '1', sampel_pertinggal: 'TIDAK ADA', updated_at: ago(2) }),
        item({ id: '2', sampel_pertinggal: 'TIDAK ADA', nama_produk: 'DUMA', updated_at: ago(1) }),
        item({ id: '3', sampel_pertinggal: 'TIDAK ADA', project_id: 'p10' }),
      ],
    });
    const n = ofKind(list, 'pertinggal_tidak_ada');
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ key: 'pertinggal_tidak_ada:p14', title: '2 sampel pertinggal tidak ada', detail: 'AZH — SISIPAN 14: GIFIX, DUMA', href: '/project/p14', severity: 'merah', at: ago(1) });
  });

  it('sampel pertinggal BELUM DICEK > 30 hari, waktu = saat melewati batas', () => {
    const list = build({ items: [item({ id: '1', sampel_pertinggal: 'BELUM DICEK', created_at: ago(40) }), item({ id: '2', sampel_pertinggal: 'BELUM DICEK', created_at: ago(10) })] });
    const n = ofKind(list, 'pertinggal_belum_dicek');
    expect(n).toHaveLength(1);
    expect(n[0].title).toBe('1 sampel pertinggal belum dicek > 30 hari');
    expect(n[0].at).toBe(ago(10)); // 40 hari lalu + 30 hari
  });

  it('batch duplikat per brand + batch', () => {
    const list = build({ items: [item({ id: '1', no_batch: 'GFX 281026' }), item({ id: '2', no_batch: 'gfx 281026', project_id: 'p13' })] });
    const n = ofKind(list, 'duplikat');
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ key: 'duplikat:AZH:GFX 281026', severity: 'merah', href: '/project/p14?cari=GFX%20281026' });
    expect(n[0].detail).toBe('2 item: GIFIX di AZH — SISIPAN 14, EPI — SISIPAN 13');
  });

  it('batch baru masuk dari orang lain (INSERT 3 hari terakhir), milik sendiri diabaikan', () => {
    const list = build({
      recentChanges: [
        audit({ action: 'INSERT', changes: { nama_produk: [null, 'GIFIX'], no_batch: [null, 'G 1'] }, at: ago(1) }),
        audit({ action: 'INSERT', changes: { nama_produk: [null, 'DUMA'], no_batch: [null, 'D 2'] }, at: ago(0.5) }),
        audit({ action: 'INSERT', changed_by: 'SAYA@x.com', at: ago(0.2) }),
        audit({ action: 'INSERT', at: ago(5) }),
      ],
      names: { 'dian@x.com': 'Dian' },
    });
    const n = ofKind(list, 'batch_baru');
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ title: '2 batch baru masuk', detail: 'Dian menambah 2 batch di AZH — SISIPAN 14: GIFIX G 1, DUMA D 2', href: '/project/p14', at: ago(0.5), severity: 'biru' });
  });

  it('pengguna lain mengubah data: dikelompokkan per project dan orang', () => {
    const list = build({
      recentChanges: [
        audit({ record_id: 'a' }),
        audit({ record_id: 'a', at: ago(0.1) }),
        audit({ record_id: 'b' }),
        audit({ record_id: 'c', action: 'DELETE' }),
        audit({ record_id: 'd', changed_by: 'rina@x.com', project_id: 'p13' }),
        audit({ record_id: 'e', changed_by: ME }),
        audit({ record_id: 'f', table_name: 'products' }),
      ],
    });
    const n = ofKind(list, 'perubahan_lain');
    expect(n.map((x) => x.detail)).toEqual(['Dian mengubah 2 item dan menghapus 1 item di AZH — SISIPAN 14', 'Rina mengubah 1 item di EPI — SISIPAN 13']);
    expect(n[0].at).toBe(ago(0.1));
  });

  it('status terlalu lama tidak berubah (> 14 hari, belum selesai)', () => {
    const list = build({ items: [item({ id: '1', updated_at: ago(20) }), item({ id: '2', updated_at: ago(30), selesai: 'SUDAH' }), item({ id: '3', updated_at: ago(5) })] });
    const n = ofKind(list, 'status_lama');
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ title: '1 item tidak berubah > 14 hari', at: ago(6) });
  });

  it('kelompok koding siap diserahkan hanya bila semua item masih SERAHKAN KE KODING', () => {
    const list = build({
      items: [
        item({ id: '1', kelompok_koding: 'KODING 1' }),
        item({ id: '2', kelompok_koding: 'koding 1', nama_produk: 'DUMA' }),
        item({ id: '3', kelompok_koding: 'KODING 2' }),
        item({ id: '4', kelompok_koding: 'KODING 2', diserahkan_ke_koding: 'SUDAH' }),
      ],
    });
    const n = ofKind(list, 'koding_siap');
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ title: 'KODING 1 siap diserahkan ke koding', detail: 'AZH — SISIPAN 14: 2 item (GIFIX, DUMA)', href: '/project/p14?cari=KODING%201' });
  });

  it('produksi belum selesai > 14 hari setelah diserahkan', () => {
    const base = { diserahkan_ke_produksi: 'SUDAH', koding_kemasan: 'SUDAH' };
    const list = build({
      items: [
        item({ id: '1', ...base, tanggal_diserahkan: '2026-11-20', status_sampel: 'PROSES PRODUKSI' }),
        item({ id: '2', ...base, tanggal_diserahkan: '2026-11-20', status_sampel: 'SAMPEL JADI' }),
        item({ id: '3', ...base, tanggal_diserahkan: '2026-12-01' }),
      ],
    });
    const n = ofKind(list, 'produksi_lama');
    expect(n).toHaveLength(1);
    expect(n[0].title).toBe('1 sampel belum jadi > 14 hari di produksi');
    expect(n[0].at).toBe(new Date(2026, 11, 4).toISOString());
  });

  it('transaksi di-rollback 7 hari terakhir', () => {
    const list = build({ transactions: [tx({ id: 't1' }), tx({ id: 't2', rolled_back_at: ago(10) }), tx({ id: 't3', status: 'BERHASIL', rolled_back_at: null })] });
    const n = ofKind(list, 'rollback');
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ key: 'rollback:t1', title: 'Impor dibatalkan (rollback)', detail: 'Impor Excel · 12 baris · AZH — SISIPAN 14 oleh Rina', href: '/transaksi', at: ago(2) });
  });

  it('project mendekati dan lewat tenggat', () => {
    const ps = [
      project({ id: 'a', brand: 'AZH', nama: 'SISIPAN 20', tenggat: '2026-12-11' }),
      project({ id: 'b', brand: 'EPI', nama: 'SISIPAN 21', tenggat: '2026-12-06' }),
      project({ id: 'c', brand: 'EPI', nama: 'SISIPAN 22', tenggat: '2026-12-25' }),
      project({ id: 'd', brand: 'EPI', nama: 'SISIPAN 23', tenggat: '2026-12-01', project_selesai: 'SUDAH' }),
    ];
    const list = build({ projects: ps, items: [item({ id: '1', project_id: 'b', status_sampel: 'SAMPEL JADI' }), item({ id: '2', project_id: 'b' })] });
    const n = ofKind(list, 'tenggat');
    expect(n.map((x) => [x.key, x.title, x.severity])).toEqual([
      ['tenggat:b:2026-12-06:lewat', 'Lewat tenggat 2 hari', 'merah'],
      ['tenggat:a:2026-12-11:dekat', 'Tenggat 3 hari lagi', 'kuning'],
    ]);
    expect(n[0].detail).toBe('EPI — SISIPAN 21 · progres 1/2 item selesai');
    expect(n[1].at).toBe(new Date(2026, 11, 4).toISOString());
  });

  it('urutan: severity dulu, lalu terbaru; waktu tidak pernah di masa depan', () => {
    const list = build({
      items: [item({ id: '1', sampel_pertinggal: 'TIDAK ADA', updated_at: ago(3) }), item({ id: '2', updated_at: ago(20) })],
      recentChanges: [audit({ at: ago(0.5) })],
      transactions: [tx({ id: 't', rolled_back_at: ago(1) })],
    });
    expect(list.map((n) => n.kind)).toEqual(['pertinggal_tidak_ada', 'rollback', 'status_lama', 'perubahan_lain']);
    for (const n of list) expect(Date.parse(n.at)).toBeLessThanOrEqual(NOW.getTime());
  });
});

describe('pendukung notifikasi', () => {
  const n = (kind: NotifKind, at: string): AppNotification => ({ key: kind, kind, title: '', detail: '', href: '/', at, severity: 'biru' });

  it('dibaca/belum dibaca berdasarkan notif_seen_at', () => {
    const list = [n('rollback', ago(1)), n('tenggat', ago(3))];
    expect(countUnread(list, ago(2))).toBe(1);
    expect(countUnread(list, null)).toBe(2);
    expect(isUnread(list[1], ago(4))).toBe(true);
  });

  it('jenis yang dibisukan disembunyikan', () => {
    expect(visibleNotifications([n('rollback', ago(1)), n('tenggat', ago(1))], ['tenggat']).map((x) => x.kind)).toEqual(['rollback']);
  });

  it('nama tampilan dan waktu relatif', () => {
    expect(displayName('dian.putri@x.com')).toBe('Dian.putri');
    expect(displayName('Dian@X.com', { 'dian@x.com': 'Dian P' })).toBe('Dian P');
    expect(displayName(null)).toBe('Seseorang');
    expect(relativeTime(NOW.toISOString(), NOW)).toBe('baru saja');
    expect(relativeTime(new Date(NOW.getTime() - 5 * 60_000).toISOString(), NOW)).toBe('5 menit lalu');
    expect(relativeTime(ago(0.25), NOW)).toBe('6 jam lalu');
    expect(relativeTime(ago(2), NOW)).toBe('2 hari lalu');
    expect(relativeTime(new Date(2026, 0, 5).toISOString(), NOW)).toBe('05/01/2026');
  });
});
