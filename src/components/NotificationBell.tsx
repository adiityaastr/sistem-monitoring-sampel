import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchItems, fetchMembers, fetchMyPrefs, fetchProjects, fetchRecentChanges, fetchTransactions, saveMyPrefs } from '../lib/data';
import { buildNotifications, isUnread, NOTIF_KIND_LABEL, NOTIF_SEVERITY_LABEL, relativeTime, visibleNotifications, BARU_HARI, type AppNotification, type NotifKind, type NotifSeverity } from '../lib/notifications';
import type { Tone } from '../lib/badge';
import { useAuth } from './AuthProvider';
import { Badge, errMsg } from './ui';

const REFRESH_MS = 5 * 60_000;
/** jeda minimum muat ulang saat tab kembali aktif */
const FOCUS_MIN_MS = 30_000;

const SEVERITY_TONE: Record<NotifSeverity, Tone> = { merah: 'red', kuning: 'yellow', biru: 'blue', abu: 'gray' };

interface Prefs {
  seenAt: string | null;
  muted: string[];
}

// ---- cadangan di browser bila tabel member_prefs belum tersedia
const lsKey = (email: string) => `notifPrefs:${email.toLowerCase()}`;
function readLocalPrefs(email: string): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(lsKey(email)) ?? 'null') as Partial<Prefs> | null;
    return { seenAt: v?.seenAt ?? null, muted: Array.isArray(v?.muted) ? v.muted : [] };
  } catch {
    return { seenAt: null, muted: [] };
  }
}
function writeLocalPrefs(email: string, p: Prefs) {
  try {
    localStorage.setItem(lsKey(email), JSON.stringify(p));
  } catch {
    /* penyimpanan diblokir: berlaku sampai halaman dimuat ulang */
  }
}

const IconBell = ({ className = 'h-5 w-5' }: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" className={`shrink-0 ${className}`}>
    <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
    <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
  </svg>
);

/** Lonceng notifikasi di header (rencana §21). */
export function NotificationBell() {
  const { member } = useAuth();
  const email = member.email;
  const [list, setList] = useState<AppNotification[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(() => readLocalPrefs(email));
  const [prefsInDb, setPrefsInDb] = useState(false);
  const [open, setOpen] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const lastLoad = useRef(0);
  const loading = useRef(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    lastLoad.current = Date.now();
    const t = new Date();
    try {
      const since = new Date(t.getTime() - BARU_HARI * 86_400_000).toISOString();
      // projects & items wajib; sisanya boleh gagal (mis. migrasi belum dijalankan)
      const [projects, items, txs, changes, members, dbPrefs] = await Promise.all([
        fetchProjects(),
        fetchItems(),
        fetchTransactions({}, 200).catch(() => []),
        fetchRecentChanges(since, 500).catch(() => []),
        fetchMembers().catch(() => []),
        fetchMyPrefs(email).then(
          (p) => ({ ok: true as const, p }),
          () => ({ ok: false as const, p: null }),
        ),
      ]);
      const names = Object.fromEntries(members.filter((m) => m.nama).map((m) => [m.email.toLowerCase(), m.nama as string]));
      setList(buildNotifications({ projects, items, transactions: txs, recentChanges: changes, me: email, now: t, names }));
      setPrefsInDb(dbPrefs.ok);
      if (dbPrefs.ok && dbPrefs.p) {
        const p: Prefs = { seenAt: dbPrefs.p.notif_seen_at, muted: dbPrefs.p.notif_muted ?? [] };
        setPrefs(p);
        writeLocalPrefs(email, p);
      }
      setNow(t);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      loading.current = false;
    }
  }, [email]);

  // muat saat mulai, tiap 5 menit, dan saat tab kembali aktif
  useEffect(() => {
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    const onFocus = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastLoad.current > FOCUS_MIN_MS) load();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [load]);

  // tutup dengan Esc atau klik di luar panel
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [open]);

  const savePrefs = async (next: Prefs) => {
    setPrefs(next);
    writeLocalPrefs(email, next);
    if (!prefsInDb) return;
    try {
      await saveMyPrefs(email, { notif_seen_at: next.seenAt, notif_muted: next.muted });
    } catch {
      // tabel belum tersedia: cukup tersimpan di browser ini
      setPrefsInDb(false);
    }
  };

  const visible = useMemo(() => visibleNotifications(list ?? [], prefs.muted), [list, prefs.muted]);
  const unread = visible.filter((n) => isUnread(n, prefs.seenAt)).length;
  const badge = unread > 99 ? '99+' : String(unread);

  const markAllRead = () => savePrefs({ ...prefs, seenAt: new Date().toISOString() });
  const toggleMute = (kind: NotifKind) =>
    savePrefs({ ...prefs, muted: prefs.muted.includes(kind) ? prefs.muted.filter((k) => k !== kind) : [...prefs.muted, kind] });

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setNow(new Date());
        }}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={unread ? `Notifikasi, ${unread} baru` : 'Notifikasi'}
        title="Notifikasi"
        className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-700 transition-colors hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
      >
        <IconBell />
        {unread > 0 && (
          <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-white">
            {badge}
          </span>
        )}
      </button>

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="Notifikasi"
          className="fixed inset-x-4 top-14 z-50 flex max-h-[min(75vh,560px)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[400px]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
            <h2 className="text-sm font-bold text-slate-900">
              Notifikasi{unread > 0 && <span className="ml-1.5 font-medium text-slate-500">· {unread} baru</span>}
            </h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={markAllRead}
                disabled={unread === 0}
                className="rounded-md px-2 py-1 text-xs font-semibold text-sky-700 hover:bg-sky-50 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent"
              >
                Tandai semua dibaca
              </button>
              <button
                type="button"
                onClick={() => setShowSettings((v) => !v)}
                aria-expanded={showSettings}
                className="rounded-md px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                Atur
              </button>
            </div>
          </div>

          {showSettings && (
            <fieldset className="border-b border-slate-100 bg-slate-50 px-4 py-3">
              <legend className="sr-only">Jenis notifikasi yang ditampilkan</legend>
              <p className="mb-2 text-xs text-slate-600">
                Hilangkan centang untuk membisukan jenis notifikasi.{!prefsInDb && ' Pengaturan tersimpan di browser ini saja.'}
              </p>
              <div className="grid gap-1 sm:grid-cols-2">
                {(Object.keys(NOTIF_KIND_LABEL) as NotifKind[]).map((k) => (
                  <label key={k} className="flex cursor-pointer items-center gap-2 py-0.5 text-[13px] text-slate-700">
                    <input type="checkbox" className="h-4 w-4 cursor-pointer rounded border-slate-400" checked={!prefs.muted.includes(k)} onChange={() => toggleMute(k)} />
                    {NOTIF_KIND_LABEL[k]}
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <div className="overflow-y-auto overscroll-contain">
            {error && !list ? (
              <p role="alert" className="px-4 py-6 text-sm text-rose-700">
                Gagal memuat notifikasi: {error}
              </p>
            ) : !list ? (
              <p role="status" className="px-4 py-6 text-center text-sm text-slate-500">
                Memuat…
              </p>
            ) : visible.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-slate-500">Tidak ada notifikasi.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {visible.map((n) => {
                  const baru = isUnread(n, prefs.seenAt);
                  return (
                    <li key={n.key}>
                      <Link
                        to={n.href}
                        onClick={() => setOpen(false)}
                        className={`block px-4 py-3 transition-colors hover:bg-sky-50 focus:outline-none focus-visible:bg-sky-50 ${baru ? 'bg-sky-50/40' : ''}`}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge value={NOTIF_SEVERITY_LABEL[n.severity]} tone={SEVERITY_TONE[n.severity]} />
                          {baru && <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">Baru</span>}
                          <span className="ml-auto text-[11px] text-slate-500">
                            <time dateTime={n.at}>{relativeTime(n.at, now)}</time>
                          </span>
                        </div>
                        <p className="mt-1 text-sm font-semibold text-slate-900">{n.title}</p>
                        <p className="mt-0.5 break-words text-[13px] text-slate-600">{n.detail}</p>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
            {error && list && <p className="border-t border-slate-100 px-4 py-2 text-xs text-rose-700">Gagal memperbarui: {error}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
