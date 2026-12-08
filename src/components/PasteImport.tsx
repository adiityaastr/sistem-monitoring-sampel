import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { fetchItems, fetchProducts, fetchProjects, importItems } from '../lib/data';
import {
  ACTION_LABEL,
  IMPORT_FIELDS,
  STATUS_INFO,
  STATUS_ORDER,
  actionOf,
  autoMapColumns,
  buildImportPayload,
  buildReportCsv,
  classifyRows,
  fieldLabel,
  mappingProblems,
  normalizeRows,
  parsePastedText,
  setColumnField,
  summarize,
  summaryText,
  type ActionMap,
  type CellValue,
  type CheckStatus,
  type CheckedRow,
  type ColumnMap,
  type ImportField,
  type ParsedPaste,
  type RowAction,
} from '../lib/pasteImport';
import { formatIsoDate } from '../lib/columns';
import { DATE_FIELDS } from '../lib/excelImport';
import { projectLabel } from '../lib/project';
import { BRANDS, type Brand, type Product, type Project } from '../lib/types';
import { useOptions } from './OptionsProvider';
import { Badge, Button, ErrorBox, Field, Spinner, errMsg, inputCls, useToast } from './ui';

const DELIMITER_LABEL: Record<ParsedPaste['delimiter'], string> = { '\t': 'tab (tempel dari spreadsheet)', ';': 'titik koma', ',': 'koma' };

interface SaveResult {
  project: Project;
  ditambahkan: number;
  diperbarui: number;
  dilewati: number;
  tinjau: CheckedRow[];
}

const show = (field: ImportField, v: string | null | undefined) => (v ? (DATE_FIELDS.has(field) ? formatIsoDate(v) : v) : '');

export function PasteImport() {
  const toast = useToast();
  const { options, picOptions } = useOptions();

  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [brand, setBrand] = useState<Brand | ''>('');
  const [projectId, setProjectId] = useState('');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ParsedPaste | null>(null);
  const [maps, setMaps] = useState<ColumnMap[]>([]);
  const [rows, setRows] = useState<CheckedRow[] | null>(null);
  const [productNote, setProductNote] = useState<string | null>(null);
  const [actions, setActions] = useState<ActionMap>({});
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SaveResult | null>(null);

  const loadProjects = () => {
    setLoadError(null);
    fetchProjects()
      .then(setProjects)
      .catch((e) => setLoadError(`Daftar project gagal dimuat: ${errMsg(e)}`));
  };
  useEffect(loadProjects, []);

  const brandProjects = useMemo(() => (projects ?? []).filter((p) => p.brand === brand), [projects, brand]);
  const project = brandProjects.find((p) => p.id === projectId) ?? null;
  const problems = mappingProblems(maps);
  const mappedFields = maps.map((m) => m.field).filter((f): f is ImportField => f !== null);
  const ignored = maps.filter((m) => !m.field);

  /** Data/pemetaan/tujuan berubah → hasil pemeriksaan lama tidak berlaku. */
  const resetCheck = () => {
    setRows(null);
    setActions({});
    setResult(null);
    setError(null);
  };

  const readText = (value: string) => {
    resetCheck();
    const p = parsePastedText(value);
    if (!p.headers.length) {
      setParsed(null);
      setMaps([]);
      setError('Tidak ada data yang terbaca. Tempel tabel beserta baris judul kolomnya.');
      return;
    }
    setParsed(p);
    setMaps(autoMapColumns(p.headers));
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    try {
      const content = await file.text();
      setText(content);
      readText(content);
    } catch (e) {
      setError(`File tidak bisa dibaca: ${errMsg(e)}`);
    }
  };

  const runCheck = async () => {
    if (!parsed || !project) return;
    resetCheck();
    setProductNote(null);
    setChecking(true);
    try {
      const [allProjects, items, products] = await Promise.all([
        fetchProjects(),
        fetchItems(),
        fetchProducts().catch((e): Product[] => {
          setProductNote(`Master produk belum bisa dimuat (${errMsg(e)}); nama produk tidak disesuaikan ke master.`);
          return [];
        }),
      ]);
      const normalized = normalizeRows(parsed, maps, { brand: project.brand, products, options, picOptions });
      setRows(classifyRows(normalized, { project, projects: allProjects, items }));
    } catch (e) {
      setError(`Pemeriksaan gagal: ${errMsg(e)}`);
    } finally {
      setChecking(false);
    }
  };

  const payload = useMemo(() => (rows && project ? buildImportPayload(rows, actions, project) : null), [rows, actions, project]);
  const counts = rows ? summarize(rows) : null;

  const downloadReport = () => {
    if (!rows) return;
    const csv = buildReportCsv(rows, actions, mappedFields);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `hasil-cek-impor-${project ? projectLabel(project).replace(/[^A-Za-z0-9]+/g, '-') : 'data'}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const save = async () => {
    if (!rows || !project || !payload) return;
    setSaving(true);
    setError(null);
    try {
      const res = await importItems(project.id, payload.inserts, payload.updates);
      const r: SaveResult = {
        project,
        ditambahkan: res.ditambahkan,
        diperbarui: res.diperbarui,
        dilewati: rows.length - res.ditambahkan - res.diperbarui,
        tinjau: payload.review,
      };
      setResult(r);
      toast(`Impor selesai: ${r.ditambahkan} ditambahkan, ${r.diperbarui} diperbarui.`);
    } catch (e) {
      setError(`Gagal menyimpan: ${errMsg(e)}. Tidak ada data yang tersimpan — seluruh impor dibatalkan (transaksi di-rollback). Perbaiki lalu simpan lagi.`);
    } finally {
      setSaving(false);
    }
  };

  const startOver = () => {
    resetCheck();
    setText('');
    setFileName('');
    setParsed(null);
    setMaps([]);
  };

  return (
    <div className="space-y-5">
      {/* 1. tujuan */}
      <Step n={1} title="Pilih brand dan project tujuan">
        {loadError && <ErrorBox message={loadError} onRetry={loadProjects} />}
        <div className="grid gap-4 sm:grid-cols-[auto_1fr]">
          <div>
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Brand</span>
            <div className="inline-flex rounded-lg bg-slate-100 p-1" role="radiogroup" aria-label="Brand">
              {BRANDS.map((b) => (
                <button
                  key={b}
                  type="button"
                  role="radio"
                  aria-checked={brand === b}
                  onClick={() => {
                    setBrand(b);
                    setProjectId('');
                    resetCheck();
                  }}
                  className={`h-9 min-w-[72px] rounded-md px-4 text-sm font-bold transition-colors ${brand === b ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                >
                  {b}
                </button>
              ))}
            </div>
          </div>
          <Field label="Project" hint={brand && projects && !brandProjects.length ? `Belum ada project ${brand}. Buat dulu di halaman Project.` : undefined}>
            <select
              className={inputCls}
              value={projectId}
              disabled={!brand || !projects}
              onChange={(e) => {
                setProjectId(e.target.value);
                resetCheck();
              }}
            >
              <option value="">{!brand ? 'Pilih brand dulu' : projects ? '— pilih project —' : 'Memuat…'}</option>
              {brandProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </Step>

      {/* 2. data */}
      <Step n={2} title="Unggah file .csv atau tempel data">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex h-10 cursor-pointer items-center rounded-lg bg-white px-4 text-sm font-semibold text-slate-800 ring-1 ring-inset ring-slate-300 hover:bg-slate-50">
            Pilih file .csv
            <input
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/plain"
              className="sr-only"
              onChange={(e) => {
                onFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>
          <span className="truncate text-xs text-slate-500">{fileName || 'atau salin sel dari Google Sheet / Excel lalu tempel di bawah'}</span>
        </div>
        <textarea
          className={`${inputCls} mt-3 h-40 py-2 font-mono text-xs`}
          placeholder={'NAMA PRODUK\tNO BATCH\tGRAMASI\tTGL CPB\nGIFIX\tGFX 281026\t60 kapsul\t28/10/2026'}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setFileName('');
          }}
          aria-label="Data tempel"
        />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={!text.trim()} onClick={() => readText(text)}>
            Baca data
          </Button>
          {parsed && (
            <span className="text-xs text-slate-500">
              Pemisah: {DELIMITER_LABEL[parsed.delimiter]} · {parsed.rows.length} baris data
              {parsed.blankRows > 0 && ` · ${parsed.blankRows} baris kosong dilewati`}
            </span>
          )}
        </div>
        <p className="mt-2 text-xs text-slate-500">Baris pertama yang terisi dianggap judul kolom. Pemisah tab, koma, atau titik koma dikenali otomatis.</p>
      </Step>

      {/* 3. pemetaan */}
      {parsed && (
        <Step n={3} title="Periksa pemetaan kolom">
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {maps.map((m) => {
              const sample = parsed.rows.map((r) => (r.cells[m.index] ?? '').trim()).find(Boolean);
              return (
                <div key={m.index} className={`rounded-lg border p-3 ${m.field ? 'border-slate-200 bg-white' : 'border-dashed border-slate-300 bg-slate-50'}`}>
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 break-words text-sm font-semibold text-slate-900">{m.header || `Kolom ${m.index + 1}`}</p>
                    {m.auto && <Badge value="otomatis" tone="green" />}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-slate-500" title={sample}>
                    {sample ? `contoh: ${sample}` : 'tidak ada isi'}
                  </p>
                  <select
                    className={`${inputCls} mt-2 h-9`}
                    aria-label={`Tujuan kolom ${m.header || m.index + 1}`}
                    value={m.field ?? ''}
                    onChange={(e) => {
                      setMaps(setColumnField(maps, m.index, (e.target.value || null) as ImportField | null));
                      resetCheck();
                    }}
                  >
                    <option value="">— abaikan —</option>
                    {IMPORT_FIELDS.map((f) => (
                      <option key={f.field} value={f.field}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                  {!m.field && m.note && <p className="mt-1 text-[11px] text-slate-500">{m.note}</p>}
                </div>
              );
            })}
          </div>

          {ignored.length > 0 && (
            <p className="mt-3 text-xs text-slate-600">
              <b>Kolom tidak dikenali / diabaikan:</b> {ignored.map((m) => `${m.header || `Kolom ${m.index + 1}`} (${m.note ?? 'diabaikan'})`).join(', ')}
            </p>
          )}
          {problems.errors.map((e) => (
            <p key={e} className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
              {e}
            </p>
          ))}
          {problems.warnings.map((w) => (
            <p key={w} className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {w}
            </p>
          ))}

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button variant="primary" disabled={!project || problems.errors.length > 0 || checking || !parsed.rows.length} onClick={runCheck}>
              {checking ? 'Memeriksa…' : 'Periksa data'}
            </Button>
            {!project && <span className="text-xs text-slate-500">Pilih brand dan project tujuan dulu.</span>}
            {project && !parsed.rows.length && <span className="text-xs text-slate-500">Belum ada baris data di bawah judul kolom.</span>}
          </div>
        </Step>
      )}

      {checking && <Spinner label="Mencocokkan dengan seluruh database…" />}
      {error && <ErrorBox message={error} />}

      {/* 5. laporan */}
      {result && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <p className="font-bold">Impor ke {projectLabel(result.project)} selesai</p>
          <p className="mt-1">
            {result.ditambahkan} ditambahkan · {result.diperbarui} diperbarui · {result.dilewati} dilewati
          </p>
          {result.tinjau.length > 0 && (
            <div className="mt-2 text-xs">
              <b>Perlu ditinjau manual ({result.tinjau.length}):</b>{' '}
              {result.tinjau.map((r) => `baris ${r.line} ${r.values.nama_produk ?? ''} ${r.values.no_batch ?? ''}`.trim()).join('; ')}
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Link to={`/project/${result.project.id}`} className="inline-flex h-9 items-center rounded-lg bg-emerald-700 px-3 text-[13px] font-semibold text-white hover:bg-emerald-600">
              Buka project
            </Link>
            <Button size="sm" onClick={downloadReport}>
              Unduh hasil pemeriksaan
            </Button>
            <Button size="sm" variant="ghost" onClick={startOver}>
              Impor data lain
            </Button>
          </div>
        </div>
      )}

      {/* 4. pratinjau */}
      {rows && counts && !result && (
        <>
          <section className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-bold text-slate-900">Hasil pemeriksaan · {project && projectLabel(project)}</h2>
                <p className="mt-1 text-sm text-slate-600">{summaryText(counts)}</p>
              </div>
              <Button size="sm" onClick={downloadReport}>
                Unduh hasil (CSV)
              </Button>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {STATUS_ORDER.filter((s) => counts[s] > 0).map((s) => (
                <Badge key={s} value={`${counts[s]} ${STATUS_INFO[s].label.toLowerCase()}`} tone={STATUS_INFO[s].tone} />
              ))}
            </div>
            {productNote && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{productNote}</p>}
            <p className="mt-3 text-xs text-slate-500">Sel kiriman yang kosong tidak menghapus data web. Baris selain "baru" dan "perlu diperbarui" tidak disimpan.</p>
          </section>

          {rows.length === 0 && <p className="text-sm text-slate-500">Tidak ada baris data untuk diperiksa.</p>}

          {STATUS_ORDER.map((s) => {
            const list = rows.filter((r) => r.status === s);
            if (!list.length) return null;
            return (
              <StatusSection key={s} status={s} count={list.length} defaultOpen={s !== 'cocok'}>
                {s === 'perbarui' ? (
                  <div className="divide-y divide-slate-100">
                    {list.map((r) => (
                      <UpdateRow key={r.line} row={r} action={actionOf(actions, r.line)} onAction={(a) => setActions((m) => ({ ...m, [r.line]: a }))} />
                    ))}
                  </div>
                ) : (
                  <RowsTable rows={list} fields={mappedFields} />
                )}
              </StatusSection>
            );
          })}

          {payload && (
            <div className="sticky bottom-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-900 px-4 py-3 text-sm text-white shadow-2xl">
              <span>
                Akan disimpan ke <b>{project && projectLabel(project)}</b>: <b>{payload.inserts.length}</b> baru, <b>{payload.updates.length}</b> pembaruan, {payload.skipped} dilewati.
              </span>
              <div className="flex gap-2">
                <Button variant="ghost" className="!text-slate-300 hover:!bg-slate-800" onClick={resetCheck}>
                  Batal
                </Button>
                <Button variant="primary" className="!bg-sky-500 hover:!bg-sky-400" disabled={saving || payload.inserts.length + payload.updates.length === 0} onClick={save}>
                  {saving ? 'Menyimpan…' : `Simpan ${payload.inserts.length} baru & ${payload.updates.length} pembaruan`}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------- parts

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <h2 className="mb-3 flex items-center gap-2 font-bold text-slate-900">
        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs text-white">{n}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function StatusSection({ status, count, defaultOpen, children }: { status: CheckStatus; count: number; defaultOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const info = STATUS_INFO[status];
  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      <header className="flex flex-wrap items-center gap-3 px-4 py-3">
        <h3 className="min-w-0 flex-1 font-bold text-slate-900">{info.section}</h3>
        <Badge value={`${count} baris`} tone={info.tone} />
        <Button size="sm" variant="ghost" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? 'Tutup' : 'Lihat baris'}
        </Button>
      </header>
      {open && <div className="max-h-[560px] overflow-auto border-t border-slate-100">{children}</div>}
    </section>
  );
}

/** Nilai sel dengan isi asli bila berubah karena normalisasi. */
function CellView({ field, cell, value }: { field: ImportField; cell: CellValue | undefined; value: string | undefined }) {
  const shown = show(field, value ?? cell?.value);
  return (
    <>
      <span className={cell?.error ? 'text-rose-700' : undefined}>{shown || (cell?.error ? cell.original.trim() : '')}</span>
      {cell?.changed && cell.original.trim() && (
        <span className="block text-[11px] text-slate-400" title="Isi asli sebelum dinormalkan">
          asli: <span className="line-through">{cell.original.trim()}</span>
        </span>
      )}
    </>
  );
}

function RowNotes({ row }: { row: CheckedRow }) {
  return (
    <>
      <div className={`mt-0.5 text-[11px] ${row.status === 'tidak-valid' ? 'text-rose-700' : 'text-slate-600'}`}>{row.reason}</div>
      {row.warnings.map((w) => (
        <div key={w} className="mt-0.5 text-[11px] text-amber-800">
          Peringatan: {w}
        </div>
      ))}
      {row.notes.map((n) => (
        <div key={n} className="mt-0.5 text-[11px] text-sky-800">
          {n}
        </div>
      ))}
    </>
  );
}

function RowsTable({ rows, fields }: { rows: CheckedRow[]; fields: ImportField[] }) {
  return (
    <table className="w-full min-w-[720px] text-xs">
      <thead className="sticky top-0 bg-slate-50 text-left text-[11px] text-slate-600">
        <tr>
          <th className="px-2 py-1.5 font-semibold">Baris</th>
          <th className="min-w-[220px] px-2 py-1.5 font-semibold">Status &amp; keterangan</th>
          {fields.map((f) => (
            <th key={f} className="px-2 py-1.5 font-semibold">
              {fieldLabel(f)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.line} className="border-t border-slate-100 align-top">
            <td className="px-2 py-1.5 tabular-nums text-slate-500">{r.line}</td>
            <td className="px-2 py-1.5">
              <Badge value={STATUS_INFO[r.status].label} tone={STATUS_INFO[r.status].tone} />
              <RowNotes row={r} />
            </td>
            {fields.map((f) => (
              <td key={f} className={`px-2 py-1.5 ${f === 'nama_produk' ? 'font-semibold' : ''}`}>
                <CellView field={f} cell={r.cells[f]} value={r.values[f]} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function UpdateRow({ row, action, onAction }: { row: CheckedRow; action: RowAction; onAction: (a: RowAction) => void }) {
  return (
    <div className="px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900">
            <span className="mr-2 text-xs font-normal tabular-nums text-slate-500">Baris {row.line}</span>
            {row.values.nama_produk} {row.values.no_batch && <span className="font-normal text-slate-600">· {row.values.no_batch}</span>}
          </p>
          <RowNotes row={row} />
        </div>
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          Tindakan
          <select className={`${inputCls} h-9 w-auto`} value={action} onChange={(e) => onAction(e.target.value as RowAction)}>
            {(Object.keys(ACTION_LABEL) as RowAction[]).map((a) => (
              <option key={a} value={a}>
                {ACTION_LABEL[a]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[420px] text-xs">
          <thead className="bg-slate-50 text-left text-[11px] text-slate-600">
            <tr>
              <th className="px-2 py-1.5 font-semibold">Kolom</th>
              <th className="px-2 py-1.5 font-semibold">Data web</th>
              <th className="px-2 py-1.5 font-semibold">Data kiriman</th>
            </tr>
          </thead>
          <tbody>
            {row.diffs.map((d) => (
              <tr key={d.field} className="border-t border-slate-100 align-top">
                <td className="px-2 py-1.5 font-semibold text-slate-700">{d.label}</td>
                <td className={`px-2 py-1.5 ${action === 'kiriman' ? 'text-slate-400 line-through' : ''}`}>{show(d.field, d.web) || <span className="italic text-slate-400">kosong</span>}</td>
                <td className={`px-2 py-1.5 ${action === 'kiriman' ? 'font-semibold text-sky-800' : ''}`}>
                  <CellView field={d.field} cell={row.cells[d.field]} value={d.kiriman} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
