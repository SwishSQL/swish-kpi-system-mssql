'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from './AppContext';
import { api, defaultMonthKey, fmt } from '@/lib/clientApi';

/* ------------------------------------------------------------------ types */

interface MonthCell {
  month: string;
  state: 'APPROVED' | 'PENDING' | 'NONE';
  score: number | null;
}
interface Member {
  profileId: string;
  employeeId: string;
  name: string;
  position: string | null;
  average: number | null;
  monthsCounted: number;
  monthsPending: number;
  monthly: MonthCell[];
}
interface Summary {
  average: number | null;
  employees: number;
  employeesCounted: number;
  bands: Record<string, number>;
  pendingEmployees: number;
  members: Member[];
}
interface Department extends Summary {
  id: string;
  name: string;
}

/* ----------------------------------------------------------------- scoring */

type Tone = 'dark' | 'light';

const BANDS = [
  { key: 'EXCELLENT', label: 'Excellent', min: 90, dark: '#34d399', light: '#059669' },
  { key: 'GOOD', label: 'Good', min: 80, dark: '#22d3ee', light: '#0e7490' },
  { key: 'NEEDS_IMPROVEMENT', label: 'Needs improvement', min: 60, dark: '#fbbf24', light: '#d97706' },
  { key: 'CRITICAL', label: 'Critical', min: 0, dark: '#f87171', light: '#dc2626' },
] as const;

function bandOf(score: number | null) {
  if (score === null) return null;
  return BANDS.find((b) => score >= b.min) ?? BANDS[3];
}
function colorOf(score: number | null, tone: Tone) {
  const b = bandOf(score);
  if (!b) return tone === 'dark' ? 'rgba(255,255,255,0.35)' : '#94a3b8';
  return b[tone];
}

/* ------------------------------------------------------------------- dates */

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthShort = (k: string) => MONTH_NAMES[Number(k.slice(5)) - 1];
const monthLong = (k: string) => `${monthShort(k)} ${k.slice(0, 4)}`;

function addMonths(key: string, delta: number): string {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function rangeLabel(from: string, to: string) {
  return from === to ? monthLong(from) : `${monthLong(from)} – ${monthLong(to)}`;
}
function monthCount(from: string, to: string) {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
}

/* ------------------------------------------------------------------- gauge */

const SWEEP = 240; // degrees of the open dial
const START = 150; // where the dial begins (lower left), clockwise from 3 o'clock
const R = 88;
const C = 2 * Math.PI * R;
const TRACK = (C * SWEEP) / 360;

/**
 * An open dial rather than a full ring: the gap at the bottom leaves room for
 * the band name, and the ticks at 60, 80 and 90 sit exactly where the bands
 * change, so the dial explains the colours without a legend.
 */
function Gauge({ score, tone, size, big = true }: { score: number | null; tone: Tone; size: number; big?: boolean }) {
  const fill = score === null ? 0 : Math.max(0, Math.min(100, score));
  const len = (TRACK * fill) / 100;
  const color = colorOf(score, tone);
  const band = bandOf(score);
  const track = tone === 'dark' ? 'rgba(255,255,255,0.10)' : '#e2e8f0';
  const tick = tone === 'dark' ? 'rgba(255,255,255,0.45)' : '#94a3b8';

  const polar = (v: number, radius: number) => {
    const a = ((START + (SWEEP * v) / 100) * Math.PI) / 180;
    return { x: 120 + radius * Math.cos(a), y: 120 + radius * Math.sin(a) };
  };
  const whole = score === null ? '—' : fmt(score, 1).split('.')[0];
  const decimals = score === null ? '' : fmt(score, 1).split('.')[1];

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg
        viewBox="0 0 240 240"
        overflow="visible"
        width={size}
        height={size}
        role="img"
        aria-label={score === null ? 'No score yet' : `Average score ${fmt(score)} percent, ${band?.label}`}
      >
        <g transform={`rotate(${START} 120 120)`} fill="none" strokeWidth="14" strokeLinecap="round">
          <circle cx="120" cy="120" r={R} stroke={track} strokeDasharray={`${TRACK} ${C}`} />
          {score !== null && fill > 0 && (
            <circle
              className="gauge-arc"
              cx="120"
              cy="120"
              r={R}
              stroke={color}
              strokeDasharray={`${len} ${C}`}
              style={{ ['--gauge-c' as any]: C }}
            />
          )}
        </g>
        {[60, 80, 90].map((v) => {
          const a = polar(v, R + 12);
          const b = polar(v, R + 19);
          const t = polar(v, R + 30);
          return (
            <g key={v}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={tick} strokeWidth="1.5" strokeLinecap="round" />
              {big && (
                <text x={t.x} y={t.y} fill={tick} fontSize="10" textAnchor="middle" dominantBaseline="middle">
                  {v}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center pb-[6%]">
        <div
          className={`flex items-start font-light leading-none tabular-nums tracking-tight ${
            tone === 'dark' ? 'text-white' : 'text-slate-900'
          }`}
        >
          <span style={{ fontSize: size * 0.3 }}>{whole}</span>
          {score !== null && (
            <span className="mt-[0.18em] opacity-60" style={{ fontSize: size * 0.115 }}>
              {decimals ? `.${decimals}` : ''}%
            </span>
          )}
        </div>
        {big && (
          <div className="mt-2 text-[12px] font-medium" style={{ color }}>
            {band ? band.label : 'No approved months'}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- month strip */

function MonthStrip({ cells, tone, height = 92 }: { cells: MonthCell[]; tone: Tone; height?: number }) {
  const dense = cells.length > 12;
  const guide = tone === 'dark' ? 'rgba(255,255,255,0.12)' : '#e2e8f0';
  const text = tone === 'dark' ? 'text-white/70' : 'text-slate-500';
  const showYear = (i: number) => i === 0 || cells[i].month.endsWith('-01');
  return (
    <div>
      <div className="relative" style={{ height }}>
        {[90, 80, 60].map((v) => (
          <div
            key={v}
            className="absolute inset-x-0 border-t border-dashed"
            style={{ bottom: `${v}%`, borderColor: guide }}
            aria-hidden
          />
        ))}
        <div className={`relative flex h-full items-end ${dense ? 'gap-1' : 'gap-2'}`}>
          {cells.map((c, i) => {
            const label = `${monthLong(c.month)}: ${
              c.state === 'APPROVED' ? `${fmt(c.score)}%` : c.state === 'PENDING' ? 'awaiting approval' : 'nothing recorded'
            }`;
            return (
              <div key={c.month} className="flex h-full min-w-0 flex-1 flex-col justify-end items-center" title={label}>
                {c.state === 'APPROVED' && (
                  <>
                    {!dense && (
                      <span className={`mb-1 text-[11px] font-medium tabular-nums ${tone === 'dark' ? 'text-white' : 'text-slate-700'}`}>
                        {fmt(c.score, 1)}
                      </span>
                    )}
                    <div
                      className="strip-bar w-full max-w-[44px] rounded-t-md"
                      style={{ height: `${Math.max(3, c.score ?? 0)}%`, background: colorOf(c.score, tone), ['--i' as any]: i }}
                    />
                  </>
                )}
                {c.state === 'PENDING' && (
                  <div
                    className="w-full max-w-[44px] rounded-t-md border border-dashed"
                    style={{ height: '22%', borderColor: tone === 'dark' ? 'rgba(255,255,255,0.4)' : '#94a3b8' }}
                  />
                )}
                {c.state === 'NONE' && (
                  <div className="h-[3px] w-full max-w-[44px] rounded-full" style={{ background: guide }} />
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className={`mt-1.5 flex ${dense ? 'gap-1' : 'gap-2'}`}>
        {cells.map((c, i) => (
          <div key={c.month} className={`min-w-0 flex-1 text-center text-[10.5px] leading-tight ${text}`}>
            {dense ? monthShort(c.month).charAt(0) : monthShort(c.month)}
            {!dense && showYear(i) && <div className="opacity-60">{c.month.slice(2, 4)}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- hero panel */

function BandBar({ bands, total }: { bands: Record<string, number>; total: number }) {
  if (total === 0) return null;
  return (
    <div>
      <div className="flex h-2 overflow-hidden rounded-full bg-white/10" role="img" aria-label="Employees per band">
        {BANDS.map((b) => (
          <div
            key={b.key}
            title={`${b.label}: ${bands[b.key] ?? 0}`}
            style={{ width: `${((bands[b.key] ?? 0) / total) * 100}%`, background: b.dark }}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-white/65">
        {BANDS.filter((b) => (bands[b.key] ?? 0) > 0).map((b) => (
          <span key={b.key} className="inline-flex items-center gap-1.5">
            <i className="inline-block h-2 w-2 rounded-full" style={{ background: b.dark }} />
            {bands[b.key]} {b.label.toLowerCase()}
          </span>
        ))}
      </div>
    </div>
  );
}

function Hero({
  title,
  caption,
  score,
  cells,
  bands,
  bandTotal,
  note,
  range,
  roomy,
}: {
  roomy?: boolean;
  title: string;
  caption: string;
  score: number | null;
  cells?: MonthCell[];
  bands?: Record<string, number>;
  bandTotal?: number;
  note?: string;
  range: string;
}) {
  return (
    <section className="relative overflow-hidden rounded-3xl bg-brand-900 p-5 text-white ring-1 ring-white/10 sm:p-7">
      <div className={`grid items-center gap-6 ${roomy ? 'lg:grid-cols-[auto_1fr] lg:gap-10' : 'xl:grid-cols-[auto_1fr] xl:gap-10'}`}>
        <div className={`mx-auto ${roomy ? 'lg:mx-0' : 'xl:mx-0'}`}>
          <div className="sm:hidden"><Gauge score={score} tone="dark" size={210} /></div>
          <div className="hidden sm:block"><Gauge score={score} tone="dark" size={248} /></div>
        </div>
        <div className="min-w-0">
          <h2 className="text-[22px] font-semibold leading-tight tracking-tight sm:text-[26px]">{title}</h2>
          <p className="mt-1 text-[13px] text-white/60">
            {caption} · {range}
          </p>
          {note && <p className="mt-3 inline-block rounded-full bg-white/10 px-3 py-1 text-[12px] text-white/80">{note}</p>}
          <div className="mt-5">
            {cells && cells.length > 0 && <MonthStrip cells={cells} tone="dark" />}
            {bands && bandTotal ? <BandBar bands={bands} total={bandTotal} /> : null}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ----------------------------------------------------------- secondary card */

function SideCard({
  title,
  line,
  score,
  cells,
  note,
}: {
  title: string;
  line: string;
  score: number | null;
  cells?: MonthCell[];
  note?: string;
}) {
  return (
    <section className="flex flex-col rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
      <div className="text-[14px] font-semibold text-slate-800">{title}</div>
      <div className="text-[12px] text-slate-500">{line}</div>
      <div className="my-3 flex justify-center">
        <Gauge score={score} tone="light" size={176} big={false} />
      </div>
      <div className="text-center text-[12.5px] font-medium" style={{ color: colorOf(score, 'light') }}>
        {bandOf(score)?.label ?? 'No approved months'}
      </div>
      {cells && cells.length > 1 && (
        <div className="mt-4">
          <MonthStrip cells={cells} tone="light" height={56} />
        </div>
      )}
      {note && <p className="mt-3 text-center text-[11.5px] text-slate-400">{note}</p>}
    </section>
  );
}

/* ------------------------------------------------------------- member list */

function MemberRow({ m, isMe, open, onToggle }: { m: Member; isMe: boolean; open: boolean; onToggle: () => void }) {
  const color = colorOf(m.average, 'light');
  const pct = m.average === null ? 0 : Math.max(0, Math.min(100, m.average));
  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="group flex w-full items-center gap-3 px-3 py-3 text-left transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 sm:gap-4 sm:px-4"
      >
        <span
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold text-white"
          style={{ background: color }}
          aria-hidden
        >
          {m.name.trim().charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1 sm:flex-none sm:w-52">
          <span className="block truncate text-[13.5px] font-medium text-slate-800">
            {m.name}
            {isMe && <span className="ml-2 rounded-full bg-brand-50 px-1.5 py-0.5 text-[10.5px] font-medium text-brand-600">You</span>}
          </span>
          <span className="block truncate text-[11.5px] text-slate-400">{m.position ?? m.employeeId}</span>
        </span>
        <span className="relative hidden h-2 flex-1 rounded-full bg-slate-100 sm:block" aria-hidden>
          <span className="strip-fill absolute inset-y-0 left-0 rounded-full" style={{ width: `${pct}%`, background: color }} />
          {[60, 80, 90].map((v) => (
            <i key={v} className="absolute -top-0.5 h-3 w-px bg-white/90" style={{ left: `${v}%` }} />
          ))}
        </span>
        <span className="w-[88px] shrink-0 text-right">
          {m.average === null ? (
            <span className="text-[12px] text-slate-400">{m.monthsPending > 0 ? 'Awaiting approval' : 'No data'}</span>
          ) : (
            <>
              <span className="block text-[16px] font-semibold tabular-nums" style={{ color }}>
                {fmt(m.average)}%
              </span>
              <span className="block text-[10.5px] text-slate-400">
                {m.monthsCounted} of {m.monthly.length} {m.monthly.length === 1 ? 'month' : 'months'}
              </span>
            </>
          )}
        </span>
        <svg
          viewBox="0 0 20 20"
          className={`h-4 w-4 shrink-0 text-slate-300 transition-transform group-hover:text-slate-500 ${open ? 'rotate-180' : ''}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m5 8 5 5 5-5" />
        </svg>
      </button>
      {open && (
        <div className="border-t border-slate-100 bg-slate-50/70 px-4 pb-4 pt-3 sm:pl-[72px]">
          <MonthStrip cells={m.monthly} tone="light" height={64} />
          {m.monthsPending > 0 && (
            <p className="mt-2 text-[11.5px] text-slate-500">
              Dashed bars are months still waiting for approval. They are not part of the average yet.
            </p>
          )}
        </div>
      )}
    </li>
  );
}

function MemberList({
  title,
  hint,
  members,
  meId,
}: {
  title: string;
  hint: string;
  members: Member[];
  meId: string | null;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <section className="overflow-hidden rounded-3xl bg-white shadow-sm ring-1 ring-slate-200">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 pb-3 pt-4 sm:px-5">
        <h3 className="text-[15px] font-semibold text-slate-800">
          {title} <span className="font-normal text-slate-400">({members.length})</span>
        </h3>
        <p className="text-[11.5px] text-slate-400">{hint}</p>
      </header>
      {members.length === 0 ? (
        <p className="px-5 pb-6 text-[13px] text-slate-500">Nobody to show here yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100 border-t border-slate-100">
          {members.map((m) => (
            <MemberRow
              key={m.profileId}
              m={m}
              isMe={m.profileId === meId}
              open={openId === m.profileId}
              onToggle={() => setOpenId(openId === m.profileId ? null : m.profileId)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/* ---------------------------------------------------------- department list */

function DepartmentList({ departments, onOpen }: { departments: Department[]; onOpen: (id: string) => void }) {
  const sorted = [...departments].sort(
    (a, b) => (b.average ?? -1) - (a.average ?? -1) || a.name.localeCompare(b.name)
  );
  return (
    <section className="overflow-hidden rounded-3xl bg-white shadow-sm ring-1 ring-slate-200">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 pb-3 pt-4 sm:px-5">
        <h3 className="text-[15px] font-semibold text-slate-800">
          Departments <span className="font-normal text-slate-400">({sorted.length})</span>
        </h3>
        <p className="text-[11.5px] text-slate-400">Ticks mark 60, 80 and 90. Select a department to see its employees.</p>
      </header>
      <ul className="divide-y divide-slate-100 border-t border-slate-100">
        {sorted.map((d) => {
          const color = colorOf(d.average, 'light');
          const pct = d.average === null ? 0 : Math.max(0, Math.min(100, d.average));
          return (
            <li key={d.id}>
              <button
                type="button"
                onClick={() => onOpen(d.id)}
                className="group flex w-full items-center gap-3 px-3 py-3 text-left transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 sm:gap-4 sm:px-4"
              >
                <span className="min-w-0 flex-1 sm:flex-none sm:w-64">
                  <span className="block truncate text-[13.5px] font-medium text-slate-800">{d.name}</span>
                  <span className="block truncate text-[11.5px] text-slate-400">
                    {d.employeesCounted} of {d.employees} employees (headcount) counted
                  </span>
                </span>
                <span className="relative hidden h-2 flex-1 rounded-full bg-slate-100 sm:block" aria-hidden>
                  <span className="strip-fill absolute inset-y-0 left-0 rounded-full" style={{ width: `${pct}%`, background: color }} />
                  {[60, 80, 90].map((v) => (
                    <i key={v} className="absolute -top-0.5 h-3 w-px bg-white/90" style={{ left: `${v}%` }} />
                  ))}
                </span>
                <span className="w-[88px] shrink-0 text-right">
                  {d.average === null ? (
                    <span className="text-[12px] text-slate-400">{d.pendingEmployees > 0 ? 'Awaiting approval' : 'No data'}</span>
                  ) : (
                    <span className="block text-[16px] font-semibold tabular-nums" style={{ color }}>
                      {fmt(d.average)}%
                    </span>
                  )}
                </span>
                <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0 -rotate-90 text-slate-300 group-hover:text-slate-500" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m5 8 5 5 5-5" />
                </svg>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* -------------------------------------------------------------- range bar */

function RangeBar({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
}) {
  const end = defaultMonthKey();
  const presets: { label: string; from: string; to: string }[] = [
    { label: 'Latest month', from: end, to: end },
    { label: 'Last 3 months', from: addMonths(end, -2), to: end },
    { label: 'Last 6 months', from: addMonths(end, -5), to: end },
    { label: 'This year', from: `${end.slice(0, 4)}-01`, to: end },
  ];
  return (
    <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
      <div className="flex items-center gap-1 rounded-full bg-slate-200/70 p-1">
        {presets.map((p) => {
          const active = p.from === from && p.to === to;
          return (
            <button
              key={p.label}
              type="button"
              onClick={() => onChange(p.from, p.to)}
              className={`rounded-full px-3 py-1 text-[12.5px] font-medium transition-colors ${
                active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>
      <label className="text-[11.5px] text-slate-500">
        <span className="mb-0.5 block">From</span>
        <input
          type="month"
          className="input !py-1 text-[13px]"
          value={from}
          max={to}
          onChange={(e) => e.target.value && onChange(e.target.value, to < e.target.value ? e.target.value : to)}
        />
      </label>
      <label className="text-[11.5px] text-slate-500">
        <span className="mb-0.5 block">To</span>
        <input
          type="month"
          className="input !py-1 text-[13px]"
          value={to}
          min={from}
          onChange={(e) => e.target.value && onChange(from > e.target.value ? e.target.value : from, e.target.value)}
        />
      </label>
    </div>
  );
}

/* ----------------------------------------------------------------- download */

/**
 * The report is built on the server from the same numbers as this screen, for
 * the months picked above. People who only see themselves get one option;
 * anyone looking after others chooses between one combined sheet and one sheet
 * per department.
 */
function DownloadMenu({ from, to, grouped, disabled }: { from: string; to: string; grouped: boolean; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const href = (layout: string) => `/api/performance/export?from=${from}&to=${to}&layout=${layout}`;
  const icon = (
    <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 15v1a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-1" />
    </svg>
  );
  if (!grouped) {
    return (
      <a
        className={`btn-primary !rounded-full !px-4 ${disabled ? 'pointer-events-none opacity-50' : ''}`}
        href={href('all')}
        aria-disabled={disabled}
      >
        {icon} Download report
      </a>
    );
  }
  const option = (layout: string, title: string, text: string) => (
    <a
      href={href(layout)}
      onClick={() => setOpen(false)}
      className="block rounded-xl px-3 py-2.5 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      role="menuitem"
    >
      <span className="block text-[13.5px] font-medium text-slate-800">{title}</span>
      <span className="block text-[11.5px] text-slate-500">{text}</span>
    </a>
  );
  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        className="btn-primary !rounded-full !px-4 disabled:opacity-50"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {icon} Download report
      </button>
      {open && (
        <div role="menu" className="absolute left-0 sm:left-auto sm:right-0 z-20 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl bg-white p-1.5 shadow-lg ring-1 ring-slate-200">
          {option('all', 'All together', 'One sheet with everyone in this view')}
          {option('department', 'By department', 'A summary sheet, then one sheet per department')}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------- the screen */

export default function PerformanceView() {
  const { me, refreshKey, can } = useApp();
  const latest = defaultMonthKey();
  const [from, setFrom] = useState(latest);
  const [to, setTo] = useState(latest);
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  // 'ALL' = every department together; otherwise one department's id.
  const [deptId, setDeptId] = useState('ALL');
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    setLoading(true);
    api(`/api/performance?from=${from}&to=${to}`)
      .then((res) => {
        if (mine !== seq.current) return;
        setData(res);
        setError('');
      })
      .catch((e) => mine === seq.current && setError(e.message))
      .finally(() => mine === seq.current && setLoading(false));
  }, [from, to, refreshKey]);

  const departments: Department[] = useMemo(
    () => (data?.departments ?? []).filter((d: Department) => d.employees > 0),
    [data]
  );
  const companyView = departments.length > 1 && (deptId === 'ALL' || !departments.some((d) => d.id === deptId));
  const dept = companyView ? null : (departments.find((d) => d.id === deptId) ?? departments[0] ?? null);

  // Everyone in every department together: one average per person, then the
  // mean of those - the same rule as a single department, just wider.
  const company = useMemo(() => {
    if (departments.length < 2) return null;
    const seen = new Map<string, Member>();
    for (const d of departments) for (const m of d.members) seen.set(m.profileId, m);
    const people = [...seen.values()];
    const counted = people.filter((m) => m.average !== null);
    const bands: Record<string, number> = { EXCELLENT: 0, GOOD: 0, NEEDS_IMPROVEMENT: 0, CRITICAL: 0 };
    for (const m of counted) bands[bandOf(m.average)!.key]++;
    const monthly: MonthCell[] = (data?.months ?? []).map((mk: string, i: number) => {
      const scores = people
        .map((m) => m.monthly[i])
        .filter((c): c is MonthCell => !!c && c.state === 'APPROVED')
        .map((c) => c.score ?? 0);
      return scores.length
        ? { month: mk, state: 'APPROVED' as const, score: scores.reduce((a, b) => a + b, 0) / scores.length }
        : { month: mk, state: 'NONE' as const, score: null };
    });
    return {
      average: counted.length ? counted.reduce((a, m) => a + (m.average ?? 0), 0) / counted.length : null,
      employees: people.length,
      employeesCounted: counted.length,
      pendingEmployees: people.filter((m) => m.monthsPending > 0).length,
      bands,
      monthly,
    };
  }, [departments, data]);

  const range = rangeLabel(from, to);
  const monthsInRange = monthCount(from, to);
  const mine: Member | null = data?.me ?? null;

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div>
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-slate-900 sm:text-[26px]">Performance</h1>
          <p className="mt-0.5 max-w-xl text-[13px] text-slate-500">
            Average of final monthly scores for the months you pick. A month counts once Compliance has approved it -
            check Reporting completeness above for how many people that covers.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <RangeBar from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} />
        <DownloadMenu from={from} to={to} grouped={departments.length > 0 || !!data?.team} disabled={!data || loading} />
      </div>
    </div>
  );

  if (error) {
    return (
      <div className="space-y-5">
        {header}
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="space-y-5">
        {header}
        <div className="h-72 animate-pulse rounded-3xl bg-slate-200/70" />
        <div className="h-56 animate-pulse rounded-3xl bg-slate-200/50" />
      </div>
    );
  }

  const pendingNote = (m: { monthsPending: number } | null) =>
    m && m.monthsPending > 0
      ? `${m.monthsPending} ${m.monthsPending === 1 ? 'month is' : 'months are'} still waiting for approval`
      : undefined;
  const countedCaption = (m: Member) =>
    `${m.monthsCounted} of ${monthsInRange} ${monthsInRange === 1 ? 'month' : 'months'} approved`;

  const deptMemberIds = new Set(departments.flatMap((d) => d.members.map((x) => x.profileId)));
  const teamOutsideDepartments: Member[] = (data.team?.members ?? []).filter((m: Member) => !deptMemberIds.has(m.profileId));
  const key = `${from}|${to}|${dept?.id ?? 'ALL'}`;

  const yourScore = mine ? (
    <SideCard
      key={`me|${key}`}
      title="Your score"
      line={mine.position ?? me?.user.fullName ?? ''}
      score={mine.average}
      cells={mine.monthly}
      note={mine.average === null ? (pendingNote(mine) ?? 'Nothing approved in this range yet.') : countedCaption(mine)}
    />
  ) : null;

  return (
    <div className={`space-y-5 transition-opacity ${loading ? 'opacity-60' : ''}`}>
      {header}

      {/* Department heads open on their department; everyone else on themselves. */}
      {dept || (companyView && company) ? (
        <>
          {dept && departments.length > 1 && (
            <div>
              <button type="button" className="text-[12.5px] text-brand-600 hover:underline" onClick={() => setDeptId('ALL')}>
                ← {can('dashboards.view_all') ? 'Whole company' : 'All my departments'}
              </button>
            </div>
          )}
          <div className={`grid gap-4 ${yourScore ? 'xl:grid-cols-[1fr_300px]' : ''}`}>
            {companyView && company ? (
              <Hero
                key={`all|${key}`}
                title={can('dashboards.view_all') ? 'Whole company' : 'All your departments'}
                caption={`Approved average · ${company.employeesCounted} of ${company.employees} employees (headcount) in ${departments.length} departments counted`}
                range={range}
                roomy={!yourScore}
                score={company.average}
                cells={company.monthly}
                bands={company.bands}
                bandTotal={company.employeesCounted}
                note={
                  company.pendingEmployees > 0
                    ? `${company.pendingEmployees} ${company.pendingEmployees === 1 ? 'employee has' : 'employees have'} months still waiting for approval`
                    : undefined
                }
              />
            ) : dept ? (
            <Hero
              key={`dept|${key}`}
              title={`${dept.name} department`}
              caption={`Approved average · ${dept.employeesCounted} of ${dept.employees} employees (headcount) counted`}
              range={range}
              roomy={!yourScore}
              score={dept.average}
              bands={dept.bands}
              bandTotal={dept.employees}
              note={
                dept.pendingEmployees > 0
                  ? `${dept.pendingEmployees} ${dept.pendingEmployees === 1 ? 'employee has' : 'employees have'} months still waiting for approval`
                  : undefined
              }
            />
            ) : null}
            {yourScore}
          </div>
          {companyView ? (
            <DepartmentList departments={departments} onOpen={setDeptId} />
          ) : dept ? (
          <MemberList
            title={`Employees in ${dept.name}`}
            hint="Bars show each person's average. Ticks mark 60, 80 and 90. Select a row for the month-by-month view."
            members={dept.members}
            meId={mine?.profileId ?? null}
          />
          ) : null}
          {teamOutsideDepartments.length > 0 && (
            <MemberList
              title="Your direct reports"
              hint="People who report to you from other departments."
              members={teamOutsideDepartments}
              meId={null}
            />
          )}
        </>
      ) : (
        <>
          {mine ? (
            <div className={`grid gap-4 ${data.team ? 'xl:grid-cols-[1fr_300px]' : ''}`}>
              <Hero
                key={`me|${key}`}
                title={mine.name}
                caption={`${mine.position ?? 'Your'} average score · ${countedCaption(mine)}`}
                range={range}
                roomy={!data.team}
                score={mine.average}
                cells={mine.monthly}
                note={
                  mine.average === null
                    ? (pendingNote(mine) ?? 'Scores appear here once Compliance approves a month.')
                    : pendingNote(mine)
                }
              />
              {data.team && (
                <SideCard
                  key={`team|${key}`}
                  title="Your team"
                  line={`${data.team.employeesCounted} of ${data.team.employees} direct reports counted`}
                  score={data.team.average}
                  note={
                    data.team.pendingEmployees > 0
                      ? `${data.team.pendingEmployees} still waiting for approval`
                      : 'Average of their scores'
                  }
                />
              )}
            </div>
          ) : (
            <div className="rounded-3xl bg-white p-8 text-center text-[14px] text-slate-500 shadow-sm ring-1 ring-slate-200">
              Your account is not linked to an employee profile, so there is no personal score to show.
            </div>
          )}
          {data.team && (
            <MemberList
              title="Your team"
              hint="People who report directly to you. Select a row for the month-by-month view."
              members={data.team.members}
              meId={null}
            />
          )}
        </>
      )}
    </div>
  );
}
