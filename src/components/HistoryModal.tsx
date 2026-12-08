import { useEffect, useState } from 'react';
import { fetchHistory } from '../lib/data';
import { ITEM_COLUMNS, formatIsoDate } from '../lib/columns';
import type { AuditEntry } from '../lib/types';
import { Badge, ErrorBox, Modal, Spinner, errMsg } from './ui';

/** Nama kolom yang mudah dibaca untuk riwayat. */
const FIELD_LABEL: Record<string, string> = {
  ...Object.fromEntries(ITEM_COLUMNS.filter((c) => c.field).map((c) => [c.field as string, c.label])),
  status_desain_manual: 'Status Desain (manual)',
  project_id: 'Project',
  brand: 'Brand',
  nama: 'Nama',
  link_folder_desain: 'Link folder desain',
  full_cetak: 'Full cetak',
  project_selesai: 'Project selesai',
  alias: 'Alias',
  kode: 'Kode',
  aktif: 'Aktif',
};

const ACTION: Record<AuditEntry['action'], { text: string; tone: 'green' | 'blue' | 'red' }> = {
  INSERT: { text: 'DIBUAT', tone: 'green' },
  UPDATE: { text: 'DIUBAH', tone: 'blue' },
  DELETE: { text: 'DIHAPUS', tone: 'red' },
};

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return 'kosong';
  if (Array.isArray(v)) return v.length ? v.join(', ') : 'kosong';
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? formatIsoDate(s) : s;
}

function when(iso: string): string {
  const d = new Date(iso);
  return `${formatIsoDate(iso)} ${d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`;
}

/** Riwayat perubahan (rencana §16): satu item, atau semua perubahan dalam satu project. */
export function HistoryModal({ open, title, recordId, projectId, onClose }: { open: boolean; title: string; recordId?: string; projectId?: string; onClose: () => void }) {
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRows(null);
    setError(null);
    fetchHistory({ recordId, projectId }).then(setRows, (e) => setError(errMsg(e)));
  }, [open, recordId, projectId]);

  return (
    <Modal open={open} wide title={title} onClose={onClose}>
      {error ? (
        <ErrorBox message={error} />
      ) : !rows ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-600">Belum ada riwayat. Perubahan tercatat otomatis sejak fitur riwayat diaktifkan.</p>
      ) : (
        <ol className="max-h-[60vh] space-y-3 overflow-auto">
          {rows.map((r) => {
            const entries = Object.entries(r.changes ?? {});
            return (
              <li key={r.id} className="rounded-lg border border-slate-200 p-3">
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span className="font-semibold tabular-nums text-slate-900">{when(r.at)}</span>
                  <Badge value={ACTION[r.action].text} tone={ACTION[r.action].tone} />
                  <span className="text-slate-600">
                    oleh <b className="font-medium text-slate-800">{r.changed_by ?? 'sistem'}</b>
                    {r.source && <> via {r.source}</>}
                  </span>
                  {projectId && r.table_name !== 'projects' && <span className="text-xs text-slate-500">({r.table_name === 'items' ? 'item' : r.table_name})</span>}
                </div>
                {r.action === 'UPDATE' && entries.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5 text-[13px]">
                    {entries.map(([k, [a, b]]) => (
                      <li key={k}>
                        <span className="text-slate-600">{FIELD_LABEL[k] ?? k}:</span> <span className="text-slate-500 line-through decoration-slate-400">{show(a)}</span> →{' '}
                        <b className="text-slate-900">{show(b)}</b>
                      </li>
                    ))}
                  </ul>
                )}
                {r.action === 'INSERT' && (
                  <p className="mt-1 text-[13px] text-slate-600">
                    {show((r.changes?.nama_produk ?? r.changes?.nama)?.[1])}
                    {r.changes?.no_batch && <> · {show(r.changes.no_batch[1])}</>}
                  </p>
                )}
                {r.action === 'DELETE' && <p className="mt-1 text-[13px] text-slate-600">Datanya tersimpan di menu Arsip dan bisa dipulihkan.</p>}
              </li>
            );
          })}
        </ol>
      )}
    </Modal>
  );
}
