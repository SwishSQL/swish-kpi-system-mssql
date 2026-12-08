'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useApp } from './AppContext';

/**
 * Switches between the personal/team Performance view and the company's
 * Monthly overview. Only people who can see more than their own results get
 * the switch; everyone else just has Performance.
 */
export default function DashboardSwitch() {
  const { can } = useApp();
  const pathname = usePathname();
  const overviewAllowed =
    can('dashboards.view_all') || can('dashboards.view_department') || can('dashboards.view_team');
  if (!overviewAllowed) return null;

  const item = (href: string, label: string) => {
    const active = pathname === href;
    return (
      <Link
        href={href}
        aria-current={active ? 'page' : undefined}
        className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-colors ${
          active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'
        }`}
      >
        {label}
      </Link>
    );
  };

  return (
    <div className="inline-flex rounded-full bg-slate-200/70 p-1" role="navigation" aria-label="Dashboard views">
      {item('/dashboard', 'Performance')}
      {item('/dashboard/overview', 'Monthly overview')}
    </div>
  );
}
