import { useEffect, useMemo, useState } from 'react';
import { deleteRows, fetchProducts, upsertProduct } from '../lib/data';
import { norm } from '../lib/rules';
import { BRANDS, type Brand, type Product } from '../lib/types';
import { useAuth } from './AuthProvider';
import { useOptions } from './OptionsProvider';
import { Badge, Button, ErrorBox, Field, inputCls, Modal, Spinner, errMsg, useToast } from './ui';
import { IconPencil, IconPlus, IconSearch } from './icons';

type Draft = { id?: string; brand: Brand; nama: string; kode: string; sediaan: string; gramasi: string; kemasan: string; alias: string; catatan: string; aktif: boolean };

const emptyDraft = (brand: Brand): Draft => ({ brand, nama: '', kode: '', sediaan: '', gramasi: '', kemasan: '', alias: '', catatan: '', aktif: true });

/**
 * Master produk per brand (rencana §11): nama resmi, sediaan/gramasi/kemasan
 * standar, dan alias ejaan lain. Dipakai untuk isi otomatis & peringatan gramasi.
 */
export function ProductsSection() {
  const { isAdmin } = useAuth();
  const toast = useToast();
  const [rows, setRows] = useState<Product[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [brand, setBrand] = useState<Brand>('AZH');
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);

  const load = () => fetchProducts().then(setRows, (e) => setError(errMsg(e)));
  useEffect(() => {
    load();
  }, []);

  const shown = useMemo(() => {
    const key = norm(q);
    return (rows ?? []).filter(
      (p) => p.brand === brand && (showInactive || p.aktif) && (!key || norm([p.nama, p.kode, ...p.alias].filter(Boolean).join(' ')).includes(key)),
    );
  }, [rows, brand, q, showInactive]);

  const edit = (p: Product) =>
    setDraft({
      id: p.id, brand: p.brand, nama: p.nama, kode: p.kode ?? '', sediaan: p.sediaan ?? '', gramasi: p.gramasi ?? '',
      kemasan: p.kemasan ?? '', alias: p.alias.join(', '), catatan: p.catatan ?? '', aktif: p.aktif,
    });

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Master produk</h2>
          <p className="text-[13px] text-slate-600">Nama resmi, standar, dan alias per brand. Saat menambah item, sediaan & gramasi terisi otomatis dan gramasi yang berbeda diberi peringatan.</p>
        </div>
        <Button size="sm" variant="primary" onClick={() => setDraft(emptyDraft(brand))}>
          <IconPlus className="h-3.5 w-3.5" />
          Produk {brand}
        </Button>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px]">
        <div className="flex rounded-lg bg-slate-100 p-1 font-semibold" role="group" aria-label="Brand">
          {BRANDS.map((b) => (
            <button key={b} aria-pressed={brand === b} onClick={() => setBrand(b)} className={`h-8 rounded-md px-3 ${brand === b ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'}`}>
              {b}
            </button>
          ))}
        </div>
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input type="search" aria-label="Cari produk" className={`${inputCls} !h-9 pl-9`} placeholder="Cari nama, kode, alias…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-slate-700">
          <input type="checkbox" className="h-4 w-4 rounded border-slate-400" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          Tampilkan nonaktif
        </label>
      </div>

      {error ? (
        <ErrorBox message={error} onRetry={load} />
      ) : !rows ? (
        <Spinner />
      ) : (
        <div className="max-h-[480px] overflow-auto rounded-lg border border-slate-200">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <thead className="sticky top-0 bg-slate-50 text-xs font-semibold text-slate-700">
              <tr>
                {['Nama resmi', 'Kode', 'Sediaan', 'Gramasi', 'Kemasan', 'Alias', ''].map((h) => (
                  <th key={h} className="px-3 py-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                    Belum ada produk {brand} yang cocok.
                  </td>
                </tr>
              )}
              {shown.map((p) => (
                <tr key={p.id} className={`border-t border-slate-100 ${p.aktif ? '' : 'text-slate-400'}`}>
                  <td className="px-3 py-1.5 font-semibold">
                    {p.nama} {!p.aktif && <Badge value="NONAKTIF" tone="gray" />}
                  </td>
                  <td className="px-3 py-1.5">{p.kode ?? '—'}</td>
                  <td className="px-3 py-1.5">{p.sediaan ?? '—'}</td>
                  <td className="px-3 py-1.5">{p.gramasi ?? '—'}</td>
                  <td className="px-3 py-1.5">{p.kemasan ?? '—'}</td>
                  <td className="px-3 py-1.5 text-slate-600">{p.alias.length ? p.alias.join(', ') : '—'}</td>
                  <td className="px-2 py-1 text-right">
                    <button onClick={() => edit(p)} className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900" aria-label={`Ubah ${p.nama}`}>
                      <IconPencil className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ProductModal
        draft={draft}
        isAdmin={isAdmin}
        onClose={() => setDraft(null)}
        onSaved={(msg) => {
          toast(msg);
          setDraft(null);
          load();
        }}
      />
    </section>
  );
}

function ProductModal({ draft, isAdmin, onClose, onSaved }: { draft: Draft | null; isAdmin: boolean; onClose: () => void; onSaved: (msg: string) => void }) {
  const toast = useToast();
  const { options } = useOptions();
  const [d, setD] = useState<Draft | null>(draft);
  const [busy, setBusy] = useState(false);
  useEffect(() => setD(draft), [draft]);
  if (!d) return null;
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setD({ ...d, [k]: e.target.value });

  const save = async () => {
    if (!d.nama.trim()) return;
    setBusy(true);
    try {
      await upsertProduct({
        ...(d.id ? { id: d.id } : {}),
        brand: d.brand,
        nama: norm(d.nama),
        kode: d.kode.trim() || null,
        sediaan: d.sediaan || null,
        gramasi: d.gramasi.trim() || null,
        kemasan: d.kemasan || null,
        alias: [...new Set(d.alias.split(',').map((a) => norm(a)).filter(Boolean))],
        catatan: d.catatan.trim() || null,
        aktif: d.aktif,
      });
      onSaved(d.id ? 'Produk diperbarui' : 'Produk ditambahkan');
    } catch (e) {
      toast(errMsg(e).includes('duplicate') ? `Produk ${norm(d.nama)} sudah ada untuk ${d.brand}` : errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!d.id) return;
    const alasan = prompt(`Hapus ${d.nama} dari master produk? Item yang sudah ada tidak berubah.\n\nTulis alasan penghapusan:`);
    if (!alasan?.trim()) return;
    try {
      await deleteRows('products', [d.id], alasan.trim());
      onSaved('Produk dihapus (bisa dipulihkan dari Arsip)');
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };

  return (
    <Modal
      open
      title={d.id ? `Ubah produk ${d.brand}` : `Produk baru ${d.brand}`}
      onClose={onClose}
      footer={
        <>
          {d.id && isAdmin && (
            <Button variant="danger" className="mr-auto" onClick={remove}>
              Hapus
            </Button>
          )}
          <Button onClick={onClose}>Batal</Button>
          <Button variant="primary" disabled={busy || !d.nama.trim()} onClick={save}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-4">
        <div className="col-span-2">
          <Field label="Nama resmi">
            <input className={inputCls} value={d.nama} onChange={set('nama')} />
          </Field>
        </div>
        <Field label="Kode produk">
          <input className={inputCls} value={d.kode} onChange={set('kode')} placeholder="Mis. GFX" />
        </Field>
        <Field label="Gramasi standar">
          <input className={inputCls} value={d.gramasi} onChange={set('gramasi')} placeholder="180 g" />
        </Field>
        <Field label="Sediaan">
          <select className={inputCls} value={d.sediaan} onChange={set('sediaan')}>
            <option value="">—</option>
            {options.sediaan.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </Field>
        <Field label="Kemasan standar">
          <select className={inputCls} value={d.kemasan} onChange={set('kemasan')}>
            <option value="">—</option>
            {options.kemasan.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </Field>
        <div className="col-span-2">
          <Field label="Alias / ejaan lain" hint="Pisahkan dengan koma. Nama yang ditulis seperti alias otomatis diganti ke nama resmi.">
            <input className={inputCls} value={d.alias} onChange={set('alias')} placeholder="GIFIX SIRUP, GI-FIX" />
          </Field>
        </div>
        <div className="col-span-2">
          <Field label="Catatan khusus">
            <input className={inputCls} value={d.catatan} onChange={set('catatan')} />
          </Field>
        </div>
        <label className="col-span-2 flex cursor-pointer items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="h-4 w-4 rounded border-slate-400" checked={d.aktif} onChange={(e) => setD({ ...d, aktif: e.target.checked })} />
          Aktif (muncul sebagai saran saat menambah item)
        </label>
      </div>
    </Modal>
  );
}
