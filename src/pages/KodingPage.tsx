import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { assignKelompok, fetchProjects } from '../lib/data';
import { autoGroupKoding, compareKelompok, kelompokNumber, kelompokOptions, MAX_PER_KELOMPOK, type KelompokOptions } from '../lib/koding';
import { exportKodingXlsx } from '../lib/excelExport';
import { exportKodingPdf, printKodingPdf, type KodingPdfGroup } from '../lib/kodingPdf';
import { IconDownload, IconPrinter } from '../components/icons';
import { KelompokSelect, TextCell } from '../components/cells';
import { langkahBerikutnya, norm, STEP } from '../lib/rules';
import { useItems } from '../lib/useItems';
import { BRANDS, type Brand, type Item, type Project } from '../lib/types';
import { PageHeader } from '../components/Layout';
import { Badge, Button, EmptyState, ErrorBox, inputCls, Modal, Spinner, errMsg, useToast } from '../components/ui';
import { projectLabel } from '../lib/project';

type Section = Brand | 'CAMPURAN';
const SECTIONS: Section[] = ['EPI', 'AZH', 'CAMPURAN'];
const SECTION_TITLE: Record<Section, string> = { EPI: 'EPI', AZH: 'AZH', CAMPURAN: 'Kelompok campuran EPI & AZH' };

const byNameBatch = (a: Item, b: Item) => norm(a.nama_produk).localeCompare(norm(b.nama_produk)) || norm(a.no_batch).localeCompare(norm(b.no_batch));

export function KodingPage() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projError, setProjError] = useState<string | null>(null);
  const [showSubmitted, setShowSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState<string | null>(null);

  useEffect(() => {
    fetchProjects().then(setProjects, (e) => setProjError(errMsg(e)));
  }, []);

  const projectId = params.get('project') ?? projects?.find((p) => norm(p.project_selesai) !== 'SUDAH')?.id ?? projects?.[0]?.id;
  const project = projects?.find((p) => p.id === projectId);
  const { items, setItems, loading, error, reload, patch, bulk } = useItems(projectId);

  const pendingUngrouped = useMemo(
    () => items.filter((i) => langkahBerikutnya(i) === STEP.SERAHKAN_KODING && !(i.kelompok_koding ?? '').trim()).sort(byNameBatch),
    [items],
  );

  const groups = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const it of items) {
      const label = norm(it.kelompok_koding);
      if (!label) continue;
      m.set(label, [...(m.get(label) ?? []), it]);
    }
    return [...m.entries()]
      .sort(([a], [b]) => compareKelompok(a, b))
      .map(([label, list]) => {
        const brands = [...new Set(list.map((i) => i.brand))];
        return {
          label,
          // satu kelompok seharusnya satu brand; lebih dari satu = kelompok lama yang campuran
          section: (brands.length === 1 ? brands[0] : 'CAMPURAN') as Section,
          brands,
          items: list.sort(byNameBatch),
          submitted: list.every((i) => norm(i.diserahkan_ke_koding) === 'SUDAH'),
          missingLink: list.filter((i) => !(i.file_kemasan ?? '').trim()).length,
        };
      })
      .sort((a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section) || compareKelompok(a.label, b.label));
  }, [items]);

  // urutan tampil & cetak "semua": EPI, lalu AZH, lalu kelompok campuran
  const shownGroups = groups.filter((g) => showSubmitted || !g.submitted);
  const kelByBrand = useMemo(() => Object.fromEntries(BRANDS.map((b) => [b, kelompokOptions(items, b)])) as Record<Brand, KelompokOptions>, [items]);

  // pengelompokan otomatis: tampilkan rencana lengkap dulu, simpan setelah dikonfirmasi (rencana §8)
  const [autoPlan, setAutoPlan] = useState<ReturnType<typeof autoGroupKoding> | null>(null);

  const runAutoGroup = () => {
    const plan = autoGroupKoding(items);
    if (plan.assignments.size === 0) {
      toast('Tidak ada item “SERAHKAN KE KODING” yang belum berkelompok.');
      return;
    }
    setAutoPlan(plan);
  };

  const saveAutoGroup = async () => {
    if (!autoPlan) return;
    const { assignments } = autoPlan;
    const newLabels = [...new Set(assignments.values())].sort(compareKelompok);
    setBusy(true);
    try {
      await assignKelompok(assignments);
      setItems((prev) => prev.map((i) => (assignments.has(i.id) ? { ...i, kelompok_koding: assignments.get(i.id)! } : i)));
      toast(`Dikelompokkan ke ${newLabels.join(', ')}`);
      setAutoPlan(null);
    } catch (e) {
      toast(`Gagal: ${errMsg(e)}`, 'error');
      reload();
    } finally {
      setBusy(false);
    }
  };

  /** kind 'pdf' = unduh file, 'print' = buka dialog cetak. Tata letak keduanya sama. */
  const runPdf = async (kind: 'pdf' | 'print', key: string, list: KodingPdfGroup[]) => {
    if (list.length === 0) {
      toast('Tidak ada kelompok untuk dicetak atau diekspor.');
      return;
    }
    setPdfBusy(`${kind}:${key}`);
    try {
      await (kind === 'pdf' ? exportKodingPdf : printKodingPdf)(project ? projectLabel(project) : 'PROJECT', list);
    } catch (e) {
      toast(`${kind === 'pdf' ? 'Gagal membuat PDF' : 'Gagal mencetak'}: ${errMsg(e)}`, 'error');
    } finally {
      setPdfBusy(null);
    }
  };

  const markSubmitted = async (g: (typeof groups)[number]) => {
    const warn = g.missingLink ? `\n\n${g.missingLink} item belum punya link file kemasan.` : '';
    if (!confirm(`Tandai ${g.items.length} item di ${g.label} sudah diserahkan ke koding?${warn}`)) return;
    await bulk(
      g.items.map((i) => i.id),
      { diserahkan_ke_koding: 'SUDAH' },
    ).catch(() => {});
  };

  if (projError) return <ErrorBox message={projError} />;
  if (!projects) return <Spinner />;
  if (projects.length === 0) return <EmptyState title="Belum ada project" />;

  return (
    <>
      <PageHeader
        title={
          <>
            List Koding <span className="hidden text-slate-400 print:inline">— {projectLabel(project)}</span>
          </>
        }
        subtitle="Kelompok item yang diserahkan ke tim koding, maksimal 10 item per kelompok."
        actions={
          <>
            <select aria-label="Pilih project" className={`${inputCls} !w-auto`} value={projectId} onChange={(e) => setParams({ project: e.target.value })}>
              {BRANDS.map((b) => (
                <optgroup key={b} label={`Brand ${b}`}>
                  {projects
                    .filter((p) => p.brand === b)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {projectLabel(p)}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            <Button disabled={pdfBusy !== null || shownGroups.length === 0} onClick={() => runPdf('print', '__all__', shownGroups)} title="Cetak semua kelompok yang tampil, tiap kelompok di halaman sendiri">
              <IconPrinter />
              {pdfBusy === 'print:__all__' ? 'Menyiapkan…' : 'Cetak semua'}
            </Button>
            <Button disabled={pdfBusy !== null || shownGroups.length === 0} onClick={() => runPdf('pdf', '__all__', shownGroups)} title="Satu file PDF, tiap kelompok di halaman sendiri">
              <IconDownload />
              {pdfBusy === 'pdf:__all__' ? 'Membuat PDF…' : 'PDF semua kelompok'}
            </Button>
            <Button
              onClick={() =>
                exportKodingXlsx(
                  project ? projectLabel(project) : 'project',
                  shownGroups.flatMap((g) => g.items),
                ).catch((e) => toast(errMsg(e), 'error'))
              }
            >
              Ekspor Excel
            </Button>
          </>
        }
      />

      {loading ? (
        <Spinner />
      ) : error ? (
        <ErrorBox message={error} onRetry={reload} />
      ) : (
        <div className="space-y-6">
          {/* item siap tapi belum berkelompok */}
          <section className="rounded-xl border border-sky-200 bg-sky-50/60 p-4 print:hidden">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-bold text-slate-900">Belum berkelompok · {pendingUngrouped.length} item</h2>
                <p className="text-xs text-slate-600">
                  Item dengan langkah <b>SERAHKAN KE KODING</b> tanpa kelompok. EPI dan AZH selalu dibuatkan kelompok terpisah, dan semua batch dari
                  produk yang sama selalu masuk ke kelompok yang sama.
                </p>
              </div>
              <Button variant="primary" disabled={busy || pendingUngrouped.length === 0} onClick={runAutoGroup}>
                {busy ? 'Memproses…' : 'Kelompokkan otomatis'}
              </Button>
            </div>
            {pendingUngrouped.length > 0 && (
              <ul className="mt-3 grid gap-1 text-xs sm:grid-cols-2 lg:grid-cols-3">
                {pendingUngrouped.map((it) => (
                  <li key={it.id} className="flex items-center gap-2 rounded-lg bg-white px-2 py-1.5 ring-1 ring-sky-100">
                    <span className="font-bold text-slate-400">{it.brand}</span>
                    <span className="min-w-0 flex-1 truncate font-semibold text-slate-800">{it.nama_produk}</span>
                    <span className="tabular-nums text-slate-500">{it.no_batch}</span>
                    <KelompokSelect value={it.kelompok_koding} labels={kelByBrand[it.brand].labels} next={kelByBrand[it.brand].next} label={`Kelompok ${it.nama_produk} ${it.no_batch ?? ''}`} onSave={(v) => patch(it.id, { kelompok_koding: v })} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="flex items-center gap-3 print:hidden">
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" className="h-4 w-4 rounded border-slate-300" checked={showSubmitted} onChange={(e) => setShowSubmitted(e.target.checked)} />
              Tampilkan kelompok yang sudah diserahkan
            </label>
            <span className="text-xs text-slate-400">
              {shownGroups.length} dari {groups.length} kelompok
            </span>
          </div>

          {shownGroups.length === 0 && <EmptyState title="Belum ada kelompok koding">Klik “Kelompokkan otomatis” untuk membuat kelompok.</EmptyState>}

          {SECTIONS.map((sec) => {
            const list = shownGroups.filter((g) => g.section === sec);
            if (list.length === 0) return null;
            return (
              <div key={sec} className="space-y-4">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b-2 border-slate-300 pb-1.5">
                  <h2 className={`text-xl font-bold ${sec === 'CAMPURAN' ? 'text-rose-700' : 'text-slate-900'}`}>{SECTION_TITLE[sec]}</h2>
                  <span className="text-sm text-slate-500">
                    {list.length} kelompok · {list.reduce((n, g) => n + g.items.length, 0)} item
                  </span>
                </div>
                {sec === 'CAMPURAN' && (
                  <p className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800 ring-1 ring-rose-200 print:hidden">
                    Kelompok di bawah ini berisi item EPI dan AZH sekaligus (dibuat sebelum aturan per brand). Pindahkan item-itemnya ke kelompok yang sesuai
                    brand-nya lewat kolom Kelompok.
                  </p>
                )}
                {list.map((g) => (
                  <section key={g.label} className="print-avoid-break overflow-hidden rounded-xl border border-slate-200 bg-white print:rounded-none print:border-slate-400">
                    <header className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3 print:border-slate-400">
                      <h2 className="text-base font-bold text-slate-900">{g.label}</h2>
                      <Badge value={g.brands.join(' + ')} tone={g.section === 'CAMPURAN' ? 'red' : 'gray'} />
                      <span className={`text-xs font-semibold ${g.items.length > MAX_PER_KELOMPOK ? 'text-rose-600' : 'text-slate-500'}`}>{g.items.length} item</span>
                      {g.submitted ? <Badge value="SUDAH DISERAHKAN" tone="green" /> : <Badge value="BELUM DISERAHKAN" tone="blue" />}
                      {g.missingLink > 0 && <Badge value={`⚠ ${g.missingLink} tanpa link file`} tone="red" />}
                      {kelompokNumber(g.label) === null && (
                        <span className="text-xs font-semibold text-rose-700 print:hidden" title="Pilih kelompok yang benar di kolom Kelompok tiap item">
                          ⚠ Nama kelompok tidak baku. Pindahkan itemnya ke kelompok yang benar.
                        </span>
                      )}
                      <div className="ml-auto flex flex-wrap gap-2 print:hidden">
                        <Button size="sm" disabled={pdfBusy !== null} onClick={() => runPdf('print', g.label, [g])} aria-label={`Cetak ${g.label}`}>
                          <IconPrinter className="h-3.5 w-3.5" />
                          {pdfBusy === `print:${g.label}` ? 'Menyiapkan…' : 'Cetak'}
                        </Button>
                        <Button size="sm" disabled={pdfBusy !== null} onClick={() => runPdf('pdf', g.label, [g])} aria-label={`Ekspor PDF ${g.label}`}>
                          <IconDownload className="h-3.5 w-3.5" />
                          {pdfBusy === `pdf:${g.label}` ? 'Membuat PDF…' : 'Ekspor PDF'}
                        </Button>
                        {!g.submitted && (
                          <Button size="sm" variant="primary" onClick={() => markSubmitted(g)}>
                            Tandai sudah diserahkan
                          </Button>
                        )}
                      </div>
                    </header>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[720px] text-xs">
                        <thead className="bg-slate-50 text-left text-[11px] text-slate-600 print:bg-white">
                          <tr>
                            <th className="w-28 px-3 py-2 font-semibold">Kelompok</th>
                            <th className="min-w-[200px] px-3 py-2 font-semibold">Nama Produk</th>
                            <th className="whitespace-nowrap px-3 py-2 font-semibold">Gramasi</th>
                            <th className="whitespace-nowrap px-3 py-2 font-semibold">No Batch</th>
                            <th className="px-3 py-2 font-semibold">Sediaan</th>
                            <th className="min-w-[200px] px-3 py-2 font-semibold">Catatan</th>
                            <th className="min-w-[200px] px-3 py-2 font-semibold">Catatan Sampel</th>
                          </tr>
                        </thead>
                        <tbody>
                          {g.items.map((it) => {
                            return (
                              <tr key={it.id} className="border-t border-slate-100">
                                <td className="px-3 py-1.5">
                                  <span className="hidden print:inline">{g.label}</span>
                                  <span className="print:hidden">
                                    <KelompokSelect value={it.kelompok_koding} labels={kelByBrand[it.brand].labels} next={kelByBrand[it.brand].next} label={`Kelompok ${it.nama_produk} ${it.no_batch ?? ''}`} onSave={(v) => patch(it.id, { kelompok_koding: v })} />
                                  </span>
                                </td>
                                <td className="px-3 py-1.5 font-semibold text-slate-800">
                                  <span className="mr-1.5 text-[10px] font-bold text-slate-400">{it.brand}</span>
                                  {it.nama_produk}
                                </td>
                                <td className="whitespace-nowrap px-3 py-1.5">{it.gramasi}</td>
                                <td className="whitespace-nowrap px-3 py-1.5 tabular-nums">{it.no_batch}</td>
                                <td className="whitespace-nowrap px-3 py-1.5">{it.sediaan}</td>
                                <td className="max-w-[320px] px-1.5 py-1">
                                  <TextCell value={it.catatan} multiline label={`Catatan ${it.nama_produk} ${it.no_batch ?? ''}`} onSave={(v) => patch(it.id, { catatan: v })} />
                                </td>
                                <td className="max-w-[320px] px-1.5 py-1">
                                  <TextCell value={it.catatan_sampel} multiline label={`Catatan sampel ${it.nama_produk} ${it.no_batch ?? ''}`} onSave={(v) => patch(it.id, { catatan_sampel: v })} />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                ))}
              </div>
            );
          })}
        </div>
      )}
      {autoPlan && (
        <Modal
          open
          wide
          title="Pratinjau kelompok otomatis"
          onClose={() => setAutoPlan(null)}
          footer={
            <>
              <Button onClick={() => setAutoPlan(null)}>Batal</Button>
              <Button variant="primary" disabled={busy} onClick={saveAutoGroup}>
                {busy ? 'Menyimpan…' : `Simpan ${autoPlan.assignments.size} item`}
              </Button>
            </>
          }
        >
          <p className="mb-3 text-sm text-slate-700">
            <b>{autoPlan.assignments.size}</b> item akan dimasukkan ke kelompok berikut. Belum ada yang tersimpan.
          </p>
          {autoPlan.oversized.length > 0 && (
            <p role="alert" className="mb-3 rounded-lg bg-amber-50 p-2.5 text-sm text-amber-900">
              {autoPlan.oversized.join(', ')} berisi lebih dari {MAX_PER_KELOMPOK} item karena satu produk punya banyak batch.
            </p>
          )}
          <div className="max-h-[55vh] space-y-3 overflow-auto">
            {[...new Set(autoPlan.assignments.values())].sort(compareKelompok).map((label) => {
              const list = items.filter((i) => autoPlan.assignments.get(i.id) === label).sort(byNameBatch);
              const existing = items.filter((i) => norm(i.kelompok_koding) === label).length;
              return (
                <div key={label} className="rounded-lg border border-slate-200">
                  <div className="flex items-center justify-between bg-slate-50 px-3 py-1.5 text-sm font-semibold text-slate-800">
                    <span>{label}</span>
                    <span className="text-xs font-medium text-slate-500">
                      +{list.length} item{existing ? ` (sudah berisi ${existing})` : ' · kelompok baru'}
                    </span>
                  </div>
                  <ul className="divide-y divide-slate-100 text-[13px]">
                    {list.map((i) => (
                      <li key={i.id} className="flex justify-between gap-3 px-3 py-1">
                        <span className="font-medium">{i.nama_produk}</span>
                        <span className="tabular-nums text-slate-600">{i.no_batch ?? '—'}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </Modal>
      )}
    </>
  );
}
