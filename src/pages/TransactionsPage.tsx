import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchDeletedRecords, fetchItems, fetchProjects, fetchTransactionChanges, fetchTransactions, rollbackTransaction } from '../lib/data';
import { formatIsoDate, ITEM_COLUMNS } from '../lib/columns';
import type { DeletedRecord } from '../lib/globalSearch';
import { projectLabel } from '../lib/project';
import { BRANDS, type AuditEntry, type Brand, type Item, type Project, type RollbackResult, type Transaction } from '../lib/types';
import { PageHeader } from '../components/Layout';
import { useAuth } from '../components/AuthProvider';
import { Badge, Button, EmptyState, ErrorBox, inputCls, Modal, Spinner, errMsg, useToast } from '../components/ui';
import { IconChevronDown } from '../components/icons';

const JENIS_LABEL: Record<string, string> = {
  IMPOR: 'Impor / tambah massal',
  UBAH_MASSAL: 'Ubah massal',
  HAPUS: 'Hapus',
  PULIHKAN: 'Pulihkan',
  KELOMPOK_KODING: 'Kelompok koding',
  ROLLBACK: 'Rollback',
};

const FIELD_LABEL: Record<string, string> = Object.fromEntries(ITEM_COLUMNS.filter((c) => c.field).map((c) => [c.field as string, c.label]));

function when(iso: string): string {
  const d = new Date(iso);
  return `${formatIsoDate(iso)} ${d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`;
}

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return 'kosong';
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? formatIsoDate(s) : s;
}

interface Names {
  of: (e: AuditEntry) => string;
}

/**
 * Transaksi (rencana §18): setiap operasi massal tercatat dengan daftar
 * perubahannya dan bisa di-rollback. Perubahan yang sudah diubah lagi
 * setelahnya dilaporkan sebagai konflik dan tidak ditimpa.
 */
export function TransactionsPage() {
  const { can } = useAuth();
  const [txs, setTxs] = useState<Transaction[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [deleted, setDeleted] = useState<DeletedRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [brand, setBrand] = useState<Brand | ''>('');
  const [jenis, setJenis] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [rollbackOf, setRollbackOf] = useState<Transaction | null>(null);

  const load = () => {
    setError(null);
    Promise.all([fetchTransactions(), fetchProjects(), fetchItems(), fetchDeletedRecords().catch(() => [] as DeletedRecord[])]).then(
      ([t, p, i, d]) => {
        setTxs(t);
        setProjects(p);
        setItems(i);
        setDeleted(d);
      },
      (e) => setError(errMsg(e)),
    );
  };
  useEffect(load, []);

  const projById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  // nama record untuk daftar perubahan: item yang ada, arsip, atau isi perubahan itu sendiri
  const names: Names = useMemo(() => {
    const itemById = new Map(items.map((i) => [i.id, `${i.nama_produk} ${i.no_batch ?? ''}`.trim()]));
    const archived = new Map(deleted.map((d) => [d.record_id ?? '', `${String(d.data?.nama_produk ?? d.data?.nama ?? '')} ${String(d.data?.no_batch ?? '')}`.trim()]));
    return {
      of: (e) =>
        (e.record_id && (itemById.get(e.record_id) || archived.get(e.record_id) || (projById.get(e.record_id) && projectLabel(projById.get(e.record_id))))) ||
        `${show(e.changes?.nama_produk?.[1] ?? e.changes?.nama?.[1])}`,
    };
  }, [items, deleted, projById]);

  const shown = (txs ?? []).filter((t) => (!brand || t.brand === brand) && (!jenis || t.jenis === jenis));
  const selectCls = `${inputCls} !h-9 !w-auto !text-[13px]`;

  return (
    <>
      <PageHeader
        title="Transaksi"
        subtitle="Setiap operasi massal (impor, ubah massal, hapus, pulihkan, kelompok koding) tercatat di sini dan bisa di-rollback sekaligus."
      />
      <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px]">
        <select aria-label="Brand" className={selectCls} value={brand} onChange={(e) => setBrand(e.target.value as Brand | '')}>
          <option value="">Semua brand</option>
          {BRANDS.map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
        <select aria-label="Jenis" className={selectCls} value={jenis} onChange={(e) => setJenis(e.target.value)}>
          <option value="">Semua jenis</option>
          {Object.entries(JENIS_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        {!can('rollback') && <span className="text-slate-500">Rollback hanya untuk anggota yang diberi izin rollback.</span>}
      </div>

      {error ? (
        <ErrorBox message={error} onRetry={load} />
      ) : !txs ? (
        <Spinner />
      ) : shown.length === 0 ? (
        <EmptyState title="Belum ada transaksi">Operasi massal akan tercatat di sini mulai sekarang.</EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {shown.map((t) => (
            <li key={t.id} className={t.status === 'DIBATALKAN' ? 'bg-slate-50' : ''}>
              <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-start gap-2 text-left"
                  aria-expanded={open === t.id}
                  onClick={() => setOpen((o) => (o === t.id ? null : t.id))}
                >
                  <IconChevronDown className={`mt-1 h-4 w-4 text-slate-500 transition-transform ${open === t.id ? '' : '-rotate-90'}`} />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge value={JENIS_LABEL[t.jenis] ?? t.jenis} tone={t.jenis === 'HAPUS' ? 'red' : t.jenis === 'ROLLBACK' ? 'violet' : 'blue'} />
                      {t.brand && <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[11px] font-bold text-white">{t.brand}</span>}
                      <span className="font-semibold text-slate-900">{t.label}</span>
                    </span>
                    <span className="mt-0.5 block text-[13px] text-slate-600">
                      {when(t.created_at)} · {t.created_by ?? 'sistem'} via {t.source ?? 'WEB'} · {t.jumlah} perubahan
                      {t.project_id && projById.get(t.project_id) && (
                        <>
                          {' · '}
                          <Link className="text-sky-700 hover:underline" to={`/project/${t.project_id}`} onClick={(e) => e.stopPropagation()}>
                            {projectLabel(projById.get(t.project_id))}
                          </Link>
                        </>
                      )}
                    </span>
                    {t.status === 'DIBATALKAN' && (
                      <span className="mt-0.5 block text-xs font-medium text-violet-800">
                        Di-rollback {t.rolled_back_at ? when(t.rolled_back_at) : ''} oleh {t.rolled_back_by}
                      </span>
                    )}
                  </span>
                </button>
                {can('rollback') && t.status === 'BERHASIL' && t.jenis !== 'ROLLBACK' && t.jumlah > 0 && (
                  <Button size="sm" className="shrink-0" onClick={() => setRollbackOf(t)}>
                    Rollback…
                  </Button>
                )}
              </div>
              {open === t.id && <TxChanges tx={t} names={names} />}
            </li>
          ))}
        </ul>
      )}

      {rollbackOf && <RollbackModal tx={rollbackOf} onClose={() => setRollbackOf(null)} onDone={() => (setRollbackOf(null), load())} />}
    </>
  );
}

function TxChanges({ tx, names }: { tx: Transaction; names: Names }) {
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchTransactionChanges(tx.id).then(setRows, (e) => setError(errMsg(e)));
  }, [tx.id]);
  if (error) return <div className="px-4 pb-3"><ErrorBox message={error} /></div>;
  if (!rows) return <div className="px-4 pb-3"><Spinner /></div>;
  if (rows.length === 0) return <p className="px-10 pb-3 text-[13px] text-slate-500">Tidak ada perubahan tercatat.</p>;
  return (
    <ul className="max-h-[360px] space-y-1 overflow-auto px-10 pb-3 text-[13px]">
      {rows.map((r) => (
        <li key={r.id}>
          <b className={r.action === 'DELETE' ? 'text-rose-700' : r.action === 'INSERT' ? 'text-emerald-700' : 'text-slate-800'}>
            {r.action === 'INSERT' ? 'Tambah' : r.action === 'DELETE' ? 'Hapus' : 'Ubah'}
          </b>{' '}
          {names.of(r)}
          {r.action === 'UPDATE' &&
            Object.entries(r.changes ?? {}).map(([k, [a, b]]) => (
              <span key={k} className="text-slate-600">
                {' · '}
                {FIELD_LABEL[k] ?? k}: <span className="line-through decoration-slate-400">{show(a)}</span> → <b className="text-slate-900">{show(b)}</b>
              </span>
            ))}
        </li>
      ))}
    </ul>
  );
}

function RollbackModal({ tx, onClose, onDone }: { tx: Transaction; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [plan, setPlan] = useState<RollbackResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    rollbackTransaction(tx.id, false).then(setPlan, (e) => setError(errMsg(e)));
  }, [tx.id]);

  const run = async () => {
    setBusy(true);
    try {
      const res = await rollbackTransaction(tx.id, true);
      toast(`Rollback selesai: ${res.rencana.length} langkah${res.konflik.length ? `, ${res.konflik.length} konflik dilewati` : ''}`);
      onDone();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const AKSI: Record<string, string> = { PULIHKAN: 'Pulihkan', KEMBALIKAN: 'Kembalikan', HAPUS: 'Hapus (masuk Arsip)' };

  return (
    <Modal
      open
      wide
      title="Pratinjau rollback"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Batal</Button>
          <Button variant="danger" disabled={busy || !plan || plan.rencana.length === 0} onClick={run}>
            {busy ? 'Memproses…' : `Rollback ${plan?.rencana.length ?? 0} perubahan`}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-slate-700">
        Transaksi: <b>{tx.label}</b> ({when(tx.created_at)}, {tx.created_by}). Belum ada yang diubah sampai Anda menekan tombol rollback.
      </p>
      {error ? (
        <ErrorBox message={error} />
      ) : !plan ? (
        <Spinner />
      ) : (
        <div className="max-h-[55vh] space-y-4 overflow-auto">
          <section>
            <h3 className="mb-1 text-sm font-bold text-slate-900">Akan dikembalikan · {plan.rencana.length}</h3>
            {plan.rencana.length === 0 ? (
              <p className="text-[13px] text-slate-500">Tidak ada yang bisa dikembalikan.</p>
            ) : (
              <ul className="space-y-1 text-[13px]">
                {plan.rencana.map((s, i) => (
                  <li key={i}>
                    <b>{AKSI[s.aksi] ?? s.aksi}</b> {s.nama}
                    {s.kolom &&
                      Object.entries(s.kolom).map(([k, v]) => (
                        <span key={k} className="text-slate-600">
                          {' · '}
                          {FIELD_LABEL[k] ?? k}: {show(v.sekarang)} → <b className="text-slate-900">{show(v.menjadi)}</b>
                        </span>
                      ))}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {plan.konflik.length > 0 && (
            <section role="alert" className="rounded-lg bg-amber-50 p-3">
              <h3 className="mb-1 text-sm font-bold text-amber-900">Konflik, dilewati · {plan.konflik.length}</h3>
              <ul className="space-y-1 text-[13px] text-amber-900">
                {plan.konflik.map((c, i) => (
                  <li key={i}>
                    {c.nama ?? c.record_id}
                    {c.kolom && (
                      <>
                        {' · '}
                        {FIELD_LABEL[c.kolom] ?? c.kolom}: sekarang {show(c.sekarang)}
                      </>
                    )}
                    {' — '}
                    {c.alasan}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </Modal>
  );
}
