import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchDeletedRecords, restoreDeleted } from '../lib/data';
import { formatIsoDate } from '../lib/columns';
import type { DeletedRecord } from '../lib/globalSearch';
import { norm } from '../lib/rules';
import { BRANDS } from '../lib/types';
import { PageHeader } from '../components/Layout';
import { Badge, Button, EmptyState, ErrorBox, inputCls, Modal, Spinner, errMsg, useToast } from '../components/ui';
import { IconSearch } from '../components/icons';
import { useAuth } from '../components/AuthProvider';

const TABLE_LABEL: Record<string, string> = { items: 'Item', projects: 'Project', products: 'Master produk', sample_missing: 'Sampel (lama)' };

function title(d: DeletedRecord): string {
  const x = d.data ?? {};
  return String(x.nama_produk ?? x.nama ?? '(tanpa nama)');
}

function when(iso: string): string {
  const dt = new Date(iso);
  return `${formatIsoDate(iso)} ${dt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`;
}

/** Arsip data terhapus (soft delete, rencana §17): lihat alasan, siapa, kapan, lalu pulihkan. */
export function ArchivePage() {
  const toast = useToast();
  const { can } = useAuth();
  const [rows, setRows] = useState<DeletedRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [table, setTable] = useState('');
  const [brand, setBrand] = useState('');
  const [showRestored, setShowRestored] = useState(false);
  const [target, setTarget] = useState<DeletedRecord | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    setError(null);
    fetchDeletedRecords().then(setRows, (e) => setError(errMsg(e)));
  };
  useEffect(load, []);

  const shown = useMemo(() => {
    const key = norm(q);
    return (rows ?? []).filter((d) => {
      if (!showRestored && d.restored_at) return false;
      if (table && d.table_name !== table) return false;
      if (brand && d.data?.brand !== brand) return false;
      if (!key) return true;
      const x = d.data ?? {};
      return norm([title(d), x.no_batch, x.gramasi, d.project_nama, d.alasan, d.deleted_by].filter(Boolean).join(' ')).includes(key);
    });
  }, [rows, q, table, brand, showRestored]);

  // item yang ikut terhapus bersama project (dipulihkan sekaligus)
  const childCount = (d: DeletedRecord) =>
    d.table_name === 'projects' ? (rows ?? []).filter((r) => r.table_name === 'items' && !r.restored_at && r.data?.project_id === d.record_id).length : 0;

  const restore = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const res = await restoreDeleted(target.id, true);
      toast(`${title(target)} dipulihkan${res.item_ikut_dipulihkan ? ` beserta ${res.item_ikut_dipulihkan} item` : ''}`);
      setTarget(null);
      load();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const selectCls = `${inputCls} !h-9 !w-auto !text-[13px]`;

  return (
    <>
      <PageHeader title="Arsip terhapus" subtitle="Semua data yang dihapus (dari web, MCP, atau API) disimpan di sini beserta alasannya dan bisa dipulihkan." />

      <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px]">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input type="search" className={`${inputCls} !h-9 pl-9`} placeholder="Cari nama, batch, alasan…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Cari di arsip" />
        </div>
        <select aria-label="Jenis data" className={selectCls} value={table} onChange={(e) => setTable(e.target.value)}>
          <option value="">Semua jenis</option>
          {Object.entries(TABLE_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select aria-label="Brand" className={selectCls} value={brand} onChange={(e) => setBrand(e.target.value)}>
          <option value="">Semua brand</option>
          {BRANDS.map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
        <label className="flex h-9 cursor-pointer items-center gap-2 px-1 text-slate-700">
          <input type="checkbox" className="h-4 w-4 cursor-pointer rounded border-slate-400" checked={showRestored} onChange={(e) => setShowRestored(e.target.checked)} />
          Tampilkan yang sudah dipulihkan
        </label>
      </div>

      {error ? (
        <ErrorBox message={error} onRetry={load} />
      ) : !rows ? (
        <Spinner />
      ) : shown.length === 0 ? (
        <EmptyState title="Arsip kosong">Tidak ada data terhapus yang cocok.</EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {shown.map((d) => {
            const x = d.data ?? {};
            return (
              <li key={d.id} className={`flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${d.restored_at ? 'opacity-60' : ''}`}>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge value={TABLE_LABEL[d.table_name] ?? d.table_name} tone="gray" />
                    {typeof x.brand === 'string' && <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[11px] font-bold text-white">{x.brand}</span>}
                    <span className="font-semibold text-slate-900">{title(d)}</span>
                    {typeof x.no_batch === 'string' && <span className="tabular-nums text-slate-700">{x.no_batch}</span>}
                  </div>
                  <div className="mt-0.5 text-[13px] text-slate-600">
                    {d.project_nama && d.table_name !== 'projects' && <>{d.project_nama} · </>}
                    Dihapus {when(d.deleted_at)} oleh {d.deleted_by} via {d.deleted_via}
                  </div>
                  <div className="mt-0.5 text-[13px] text-slate-800">
                    Alasan: {d.alasan ? <span className="font-medium">{d.alasan}</span> : <span className="text-slate-400">tidak dicatat</span>}
                  </div>
                  {d.restored_at && (
                    <div className="mt-0.5 text-xs text-emerald-700">
                      Dipulihkan {when(d.restored_at)} oleh {d.restored_by}
                    </div>
                  )}
                </div>
                {!d.restored_at && can('pulihkan') && (
                  <Button size="sm" className="shrink-0" onClick={() => setTarget(d)}>
                    Pulihkan…
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {target && (
        <Modal
          open
          title={`Pulihkan ${TABLE_LABEL[target.table_name]?.toLowerCase() ?? 'data'}?`}
          onClose={() => setTarget(null)}
          footer={
            <>
              <Button onClick={() => setTarget(null)}>Batal</Button>
              <Button variant="primary" disabled={busy} onClick={restore}>
                {busy ? 'Memulihkan…' : 'Ya, pulihkan'}
              </Button>
            </>
          }
        >
          <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-500">Data</dt>
            <dd className="font-semibold">{title(target)}</dd>
            {typeof target.data?.no_batch === 'string' && (
              <>
                <dt className="text-slate-500">No batch</dt>
                <dd>{String(target.data.no_batch)}</dd>
              </>
            )}
            {target.project_nama && (
              <>
                <dt className="text-slate-500">Project</dt>
                <dd>{target.project_nama}</dd>
              </>
            )}
            <dt className="text-slate-500">Dihapus</dt>
            <dd>
              {when(target.deleted_at)} oleh {target.deleted_by}
            </dd>
            <dt className="text-slate-500">Alasan</dt>
            <dd>{target.alasan || '—'}</dd>
          </dl>
          {childCount(target) > 0 && (
            <p className="mt-3 rounded-lg bg-sky-50 p-2.5 text-sm text-sky-900">{childCount(target)} item yang ikut terhapus bersama project ini juga akan dipulihkan.</p>
          )}
          {target.table_name === 'items' && (
            <p className="mt-3 text-xs text-slate-500">
              Item kembali ke project asalnya. Bila project-nya juga terhapus, pulihkan project dulu. Data dengan no batch yang sudah dipakai lagi tidak bisa dipulihkan.
            </p>
          )}
          {target.table_name === 'items' && typeof target.data?.project_id === 'string' && (
            <p className="mt-1 text-xs">
              <Link className="font-semibold text-sky-700 hover:underline" to={`/project/${target.data.project_id}`}>
                Buka project asal
              </Link>
            </p>
          )}
        </Modal>
      )}
    </>
  );
}
