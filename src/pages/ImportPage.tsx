import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { createProject, fetchItems, fetchProjects, importItems, updateItems } from '../lib/data';
import { useAuth } from '../components/AuthProvider';
import { itemKey, readWorkbookFile, type ItemRow, type ParsedWorkbook } from '../lib/excelImport';
import { SAMPLE_MATCH_INFO, matchMissingSamples, sampleMarkPlan, type SampleCandidate, type SampleMatch } from '../lib/pasteImport';
import { batchDateLabel, langkahBerikutnya, norm } from '../lib/rules';
import { batchKey, projectLabel } from '../lib/project';
import type { Brand, Project } from '../lib/types';
import { PageHeader } from '../components/Layout';
import { PasteImport } from '../components/PasteImport';
import { Badge, Button, EmptyState, ErrorBox, Spinner, errMsg, useToast } from '../components/ui';

type Mode = 'csv' | 'excel';

const MODES: { key: Mode; label: string; subtitle: string }[] = [
  { key: 'csv', label: 'CSV / tempel data', subtitle: 'Unggah .csv atau tempel dari spreadsheet ke satu project. Data dinormalkan dan dicek ke seluruh database sebelum disimpan dalam satu transaksi.' },
  { key: 'excel', label: 'Excel lama', subtitle: 'Unggah file .xlsx dari Google Sheet lama. Data diperiksa dulu sebelum disimpan.' },
];

export function ImportPage() {
  const [mode, setMode] = useState<Mode>('csv');
  const { can } = useAuth();
  if (!can('impor'))
    return (
      <>
        <PageHeader title="Impor data" />
        <EmptyState title="Tidak ada izin impor">Akun Anda belum diberi izin impor. Minta admin mengaktifkannya di Pengaturan → Anggota tim.</EmptyState>
      </>
    );
  return (
    <>
      <PageHeader title="Impor data" subtitle={MODES.find((m) => m.key === mode)?.subtitle} />
      <div role="tablist" aria-label="Jenis impor" className="mb-5 inline-flex rounded-lg bg-slate-100 p-1">
        {MODES.map((m) => (
          <button
            key={m.key}
            type="button"
            role="tab"
            aria-selected={mode === m.key}
            onClick={() => setMode(m.key)}
            className={`h-9 rounded-md px-4 text-sm font-semibold transition-colors ${mode === m.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
          >
            {m.label}
          </button>
        ))}
      </div>
      {/* keduanya tetap terpasang agar isian tidak hilang saat berpindah tab */}
      <div hidden={mode !== 'csv'}>
        <PasteImport />
      </div>
      <div hidden={mode !== 'excel'}>
        <ExcelImport />
      </div>
    </>
  );
}

// ============================================================ Excel lama

type RowStatus = 'baru' | 'ada-di-db' | 'ada-di-proyek-lain' | 'ganda-di-file';

interface PreviewProject {
  key: string;
  brand: Brand;
  nama: string;
  sheet: string;
  existing: Project | null;
  meta: { link_folder_desain: string | null; full_cetak: string | null; project_selesai: string | null };
  rows: { row: ItemRow; status: RowStatus; note?: string }[];
  warnings: string[];
}

interface Preview {
  projects: PreviewProject[];
  /** baris sheet SAMPLE_YANG_BELUM_ADA dicocokkan ke item (tidak disimpan ke tabel lama) */
  samples: SampleMatch[];
  sampleWarnings: string[];
  ignoredSheets: string[];
}

const STATUS_LABEL: Record<RowStatus, { text: string; tone: 'green' | 'gray' | 'yellow' }> = {
  baru: { text: 'BARU', tone: 'green' },
  'ada-di-db': { text: 'SUDAH ADA — DILEWATI', tone: 'gray' },
  'ada-di-proyek-lain': { text: 'ADA DI PROJECT LAIN — DILEWATI', tone: 'yellow' },
  'ganda-di-file': { text: 'GANDA DI FILE — DILEWATI', tone: 'yellow' },
};

const SAMPLES_KEY = '__samples';

async function buildPreview(parsed: ParsedWorkbook): Promise<Preview> {
  const [projects, items] = await Promise.all([fetchProjects(), fetchItems()]);
  const projById = new Map(projects.map((p) => [p.id, p]));
  // nama project unik per brand
  const projKey = (brand: string, nama: string) => `${brand}|${norm(nama)}`;
  const projByKey = new Map(projects.map((p) => [projKey(p.brand, p.nama), p]));
  const dbKeys = new Set(items.map((i) => itemKey(projKey(i.brand, projById.get(i.project_id)?.nama ?? i.project_id), i.brand, i.no_batch, i.nama_produk)));
  // brand + no batch di SELURUH project → lokasinya (cek duplikat lintas project, rencana §6)
  const batchIndex = new Map<string, string>();
  for (const i of items) {
    const b = batchKey(i.no_batch);
    if (b) batchIndex.set(`${i.brand}|${b}`, `${i.nama_produk} di ${projectLabel(projById.get(i.project_id))}`);
  }

  const seen = new Set<string>();
  const outProjects: PreviewProject[] = parsed.projects.map((p) => {
    const existing = projByKey.get(projKey(p.brand, p.nama)) ?? null;
    return {
      key: p.key,
      brand: p.brand,
      nama: p.nama,
      sheet: p.sheet,
      existing,
      meta: { link_folder_desain: p.link_folder_desain, full_cetak: p.full_cetak, project_selesai: p.project_selesai },
      warnings: p.warnings,
      rows: p.items.map((row) => {
        const key = itemKey(projKey(p.brand, p.nama), row.brand, row.no_batch, row.nama_produk);
        const b = batchKey(row.no_batch);
        const elsewhere = b ? batchIndex.get(`${row.brand}|${b}`) : undefined;
        let status: RowStatus = 'baru';
        let note: string | undefined;
        if (dbKeys.has(key)) status = 'ada-di-db';
        else if (elsewhere) {
          status = 'ada-di-proyek-lain';
          note = `Sudah ada: ${elsewhere}`;
        } else if (seen.has(key) || (b && seen.has(`batch|${row.brand}|${b}`))) status = 'ganda-di-file';
        seen.add(key);
        if (b) seen.add(`batch|${row.brand}|${b}`);
        return { row, status, note };
      }),
    };
  });

  // "Sampel Belum Ada" kini = item dengan sampel pertinggal TIDAK ADA / BELUM DICEK:
  // cocokkan baris sheet ke item database + item baru dari file ini (brand + no batch).
  const candidates: SampleCandidate[] = [
    ...items.map((i) => ({ id: i.id, brand: i.brand, nama_produk: i.nama_produk, no_batch: i.no_batch, location: projectLabel(projById.get(i.project_id)) || 'project lain', sampel_pertinggal: i.sampel_pertinggal })),
    ...outProjects.flatMap((p) =>
      p.rows
        .filter((r) => r.status === 'baru')
        .map((r) => ({ id: null, brand: r.row.brand, nama_produk: r.row.nama_produk, no_batch: r.row.no_batch, location: `${projectLabel(p)} (baru dari file ini)`, sampel_pertinggal: r.row.sampel_pertinggal })),
    ),
  ];

  return { projects: outProjects, samples: matchMissingSamples(parsed.samples, candidates), sampleWarnings: parsed.sampleWarnings, ignoredSheets: parsed.ignoredSheets };
}

const freshKey = (r: ItemRow) => `${r.brand}|${batchKey(r.no_batch)}`;

function ExcelImport() {
  const toast = useToast();
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<string | null>(null);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    setPreview(null);
    setResult(null);
    setError(null);
    setSkip(new Set());
    setLoading(true);
    try {
      const p = await buildPreview(await readWorkbookFile(file));
      setPreview(p);
      setMarked(new Set(p.samples.filter((s) => s.status === 'tandai').map((s) => s.key)));
    } catch (e) {
      setError(`File tidak bisa dibaca: ${errMsg(e)}`);
    } finally {
      setLoading(false);
    }
  };

  const plan = preview && !skip.has(SAMPLES_KEY) ? sampleMarkPlan(preview.samples, marked) : { updateIds: [], newKeys: new Set<string>() };
  const includedFresh = preview?.projects.filter((p) => !skip.has(p.key)).flatMap((p) => p.rows.filter((r) => r.status === 'baru').map((r) => r.row)) ?? [];
  const newItems = includedFresh.length;
  const marks = plan.updateIds.length + includedFresh.filter((r) => plan.newKeys.has(freshKey(r))).length;

  const save = async () => {
    if (!preview) return;
    setSaving(true);
    let projCount = 0;
    let itemCount = 0;
    let markCount = 0;
    try {
      for (const p of preview.projects) {
        if (skip.has(p.key)) continue;
        const fresh = p.rows
          .filter((r) => r.status === 'baru')
          .map((r) => {
            if (!plan.newKeys.has(freshKey(r.row))) return r.row;
            markCount++;
            return { ...r.row, sampel_pertinggal: 'TIDAK ADA' as const };
          });
        if (!fresh.length && p.existing) continue;
        let project = p.existing;
        if (!project) {
          project = await createProject({
            brand: p.brand,
            nama: p.nama,
            link_folder_desain: p.meta.link_folder_desain,
            full_cetak: p.meta.full_cetak || 'BELUM',
            project_selesai: p.meta.project_selesai || 'BELUM',
          });
          projCount++;
        }
        const pid = project.id;
        // satu transaksi tercatat per project (bisa di-rollback dari menu Transaksi)
        itemCount += (await importItems(pid, fresh, [])).ditambahkan;
      }
      // satu perintah UPDATE untuk semua item yang ditandai
      markCount += (await updateItems(plan.updateIds, { sampel_pertinggal: 'TIDAK ADA' }, 'Impor Excel lama: tandai sampel pertinggal TIDAK ADA')).length;
      const msg = `Tersimpan: ${projCount} project baru, ${itemCount} item, ${markCount} item ditandai sampel pertinggal TIDAK ADA.`;
      setResult(msg);
      setPreview(null);
      toast(msg);
    } catch (e) {
      setError(`Gagal menyimpan: ${errMsg(e)}. Data yang sudah tersimpan tidak dibatalkan; impor ulang file yang sama aman karena duplikat dilewati.`);
    } finally {
      setSaving(false);
    }
  };

  const toggle = (setter: typeof setSkip, key: string) =>
    setter((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  return (
    <>
      <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-white px-6 py-10 text-center transition hover:border-sky-400 hover:bg-sky-50/40">
        <span className="text-sm font-semibold text-slate-800">{fileName || 'Pilih file .xlsx'}</span>
        <span className="mt-1 max-w-lg text-xs text-slate-500">
          Sheet <b>PROJECT_SISIPAN_x</b> menjadi project per brand (blok EPI → <b>EPI — SISIPAN x</b>, blok AZH → <b>AZH — SISIPAN x</b>). Sheet <b>SAMPLE_YANG_BELUM_ADA</b> dipakai
          untuk menandai sampel pertinggal <b>TIDAK ADA</b> pada item dengan brand + no batch yang sama. Batch yang sudah ada (brand + no batch, di project mana pun) otomatis
          dilewati.
        </span>
        <input type="file" accept=".xlsx,.xls" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
      </label>

      <div className="mt-6 space-y-6">
        {loading && <Spinner label="Membaca file…" />}
        {error && <ErrorBox message={error} />}
        {result && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
            {result}{' '}
            <Link to="/" className="font-semibold underline">
              Lihat project
            </Link>
          </div>
        )}

        {preview && (
          <>
            {preview.projects.length === 0 && preview.samples.length === 0 && (
              <EmptyState title="Tidak ada data yang dikenali">Pastikan nama sheet dan baris header (NAMA PRODUK, NO BATCH) sesuai format lama.</EmptyState>
            )}
            {preview.ignoredSheets.length > 0 && <p className="text-xs text-slate-500">Sheet diabaikan: {preview.ignoredSheets.join(', ')}</p>}

            {preview.projects.map((p) => {
              const counts = countStatus(p.rows);
              return (
                <PreviewSection
                  key={p.key}
                  title={projectLabel(p)}
                  subtitle={
                    <>
                      Sheet {p.sheet} · {p.existing ? 'project sudah ada, item baru akan ditambahkan' : 'project baru'}
                      {p.meta.link_folder_desain && ` · folder: ${p.meta.link_folder_desain}`}
                    </>
                  }
                  included={!skip.has(p.key)}
                  onToggle={() => toggle(setSkip, p.key)}
                  warnings={p.warnings}
                  badges={
                    <>
                      <Badge value={`${counts.baru} baru`} tone="green" />
                      {counts.db > 0 && <Badge value={`${counts.db} sudah ada`} tone="gray" />}
                      {counts.lain > 0 && <Badge value={`${counts.lain} ada di project lain`} tone="yellow" />}
                      {counts.file > 0 && <Badge value={`${counts.file} ganda`} tone="yellow" />}
                    </>
                  }
                >
                  <table className="w-full min-w-[820px] text-xs">
                    <thead className="bg-slate-50 text-left text-[11px] text-slate-600">
                      <tr>
                        {['Status', 'Brand', 'Nama Produk', 'Gramasi', 'No Batch', 'Tgl Batch', 'Tgl CPB', 'Sediaan', 'Kebutuhan', 'Langkah'].map((h) => (
                          <th key={h} className="px-2 py-1.5 font-semibold">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {p.rows.map(({ row, status, note }, i) => (
                        <tr key={i} className={`border-t border-slate-100 ${status !== 'baru' ? 'text-slate-400' : ''}`}>
                          <td className="px-2 py-1">
                            <Badge value={STATUS_LABEL[status].text} tone={STATUS_LABEL[status].tone} />
                            {note && <div className="mt-0.5 text-[11px] text-amber-800">{note}</div>}
                          </td>
                          <td className="px-2 py-1 font-bold">{row.brand}</td>
                          <td className="px-2 py-1 font-semibold">{row.nama_produk}</td>
                          <td className="px-2 py-1">{row.gramasi}</td>
                          <td className="px-2 py-1">{row.no_batch}</td>
                          <td className="px-2 py-1 tabular-nums">{batchDateLabel(row.no_batch) || <span className="text-rose-500">?</span>}</td>
                          <td className="px-2 py-1 tabular-nums">{row.tanggal_cpb ? row.tanggal_cpb.split('-').reverse().join('/') : ''}</td>
                          <td className="px-2 py-1">{row.sediaan}</td>
                          <td className="px-2 py-1">{row.kebutuhan}</td>
                          <td className="px-2 py-1">
                            <Badge value={langkahBerikutnya(row)} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </PreviewSection>
              );
            })}

            {preview.samples.length > 0 && (
              <PreviewSection
                title="Sampel yang belum ada → tandai di item"
                subtitle="Sheet SAMPLE_YANG_BELUM_ADA · tidak lagi disimpan sebagai daftar terpisah; item yang cocok ditandai sampel pertinggal TIDAK ADA"
                included={!skip.has(SAMPLES_KEY)}
                onToggle={() => toggle(setSkip, SAMPLES_KEY)}
                warnings={preview.sampleWarnings}
                badges={(Object.keys(SAMPLE_MATCH_INFO) as SampleMatch['status'][]).map((st) => {
                  const n = preview.samples.filter((s) => s.status === st).length;
                  return n > 0 ? <Badge key={st} value={`${n} ${SAMPLE_MATCH_INFO[st].label.toLowerCase()}`} tone={SAMPLE_MATCH_INFO[st].tone} /> : null;
                })}
              >
                <table className="w-full min-w-[720px] text-xs">
                  <thead className="bg-slate-50 text-left text-[11px] text-slate-600">
                    <tr>
                      {['Tandai', 'Status', 'Brand', 'Nama Produk', 'No Batch', 'Item yang cocok'].map((h) => (
                        <th key={h} className="px-2 py-1.5 font-semibold">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.samples.map((s) => (
                      <tr key={s.key} className={`border-t border-slate-100 align-top ${s.status !== 'tandai' ? 'text-slate-400' : ''}`}>
                        <td className="px-2 py-1">
                          {s.status === 'tandai' && (
                            <input
                              type="checkbox"
                              aria-label={`Tandai TIDAK ADA: ${s.nama_produk} ${s.no_batch ?? ''}`}
                              className="h-4 w-4 rounded border-slate-300"
                              checked={marked.has(s.key)}
                              onChange={() => toggle(setMarked, s.key)}
                            />
                          )}
                        </td>
                        <td className="px-2 py-1">
                          <Badge value={SAMPLE_MATCH_INFO[s.status].label} tone={SAMPLE_MATCH_INFO[s.status].tone} />
                        </td>
                        <td className="px-2 py-1 font-bold">{s.brand}</td>
                        <td className="px-2 py-1 font-semibold">{s.nama_produk}</td>
                        <td className="px-2 py-1">{s.no_batch}</td>
                        <td className="px-2 py-1">
                          {s.matches.length === 0
                            ? '—'
                            : s.matches.map((m, i) => (
                                <div key={i}>
                                  {m.nama_produk} di {m.location} <span className="text-slate-500">({m.sampel_pertinggal ?? 'kosong'})</span>
                                </div>
                              ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </PreviewSection>
            )}

            {(preview.projects.length > 0 || preview.samples.length > 0) && (
              <div className="sticky bottom-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-900 px-4 py-3 text-sm text-white shadow-2xl">
                <span>
                  Akan disimpan: <b>{newItems}</b> item baru, <b>{marks}</b> item ditandai sampel pertinggal TIDAK ADA.
                </span>
                <div className="flex gap-2">
                  <Button variant="ghost" className="!text-slate-300 hover:!bg-slate-800" onClick={() => setPreview(null)}>
                    Batal
                  </Button>
                  <Button variant="primary" className="!bg-sky-500 hover:!bg-sky-400" disabled={saving || newItems + marks === 0} onClick={save}>
                    {saving ? 'Menyimpan…' : 'Simpan ke database'}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

function countStatus(rows: { status: RowStatus }[]) {
  return {
    baru: rows.filter((r) => r.status === 'baru').length,
    db: rows.filter((r) => r.status === 'ada-di-db').length,
    lain: rows.filter((r) => r.status === 'ada-di-proyek-lain').length,
    file: rows.filter((r) => r.status === 'ganda-di-file').length,
  };
}

function PreviewSection({
  title,
  subtitle,
  included,
  onToggle,
  warnings,
  badges,
  children,
}: {
  title: string;
  subtitle: ReactNode;
  included: boolean;
  onToggle: () => void;
  warnings: string[];
  badges: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className={`rounded-xl border bg-white ${included ? 'border-slate-200' : 'border-slate-200 opacity-60'}`}>
      <header className="flex flex-wrap items-center gap-3 px-4 py-3">
        <input type="checkbox" aria-label={`Sertakan ${title}`} className="h-4 w-4 rounded border-slate-300" checked={included} onChange={onToggle} />
        <div className="min-w-0 flex-1">
          <h2 className="font-bold text-slate-900">{title}</h2>
          <p className="truncate text-xs text-slate-500">{subtitle}</p>
        </div>
        <div className="flex flex-wrap gap-1.5">{badges}</div>
        <Button size="sm" variant="ghost" onClick={() => setOpen((v) => !v)}>
          {open ? 'Tutup' : 'Lihat baris'}
        </Button>
      </header>
      {warnings.length > 0 && (
        <ul className="mx-4 mb-3 list-disc rounded-lg bg-amber-50 py-2 pl-8 pr-3 text-xs text-amber-800">
          {warnings.slice(0, 10).map((w, i) => (
            <li key={i}>{w}</li>
          ))}
          {warnings.length > 10 && <li>…dan {warnings.length - 10} peringatan lain</li>}
        </ul>
      )}
      {open && <div className="max-h-[480px] overflow-auto border-t border-slate-100">{children}</div>}
    </section>
  );
}
