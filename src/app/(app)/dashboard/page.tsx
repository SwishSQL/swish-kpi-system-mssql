'use client';

import PerformanceView from '@/components/PerformanceView';
import PillarDashboard from '@/components/PillarDashboard';

// Open to every signed-in employee: it only ever shows the caller's own score
// and the scores of the people they manage (see /api/performance and
// /api/dashboard/pillars, which use the same visibility rules).
export default function DashboardPage() {
  return (
    <div className="space-y-4">
      <PillarDashboard />
      <PerformanceView />
    </div>
  );
}
