'use client';

import PerformanceView from '@/components/PerformanceView';

// Open to every signed-in employee: it only ever shows the caller's own score
// and the scores of the people they manage (see /api/performance).
export default function DashboardPage() {
  return <PerformanceView />;
}
