'use client';

import PerformanceView from '@/components/PerformanceView';
import PillarDashboard from '@/components/PillarDashboard';
import ReportingCompleteness from '@/components/ReportingCompleteness';

// Open to every signed-in employee: it only ever shows the caller's own score
// and the scores of the people they manage (see /api/performance,
// /api/dashboard and /api/dashboard/pillars). Reporting completeness comes
// first so coverage is read before any score.
export default function DashboardPage() {
  return (
    <div className="space-y-4">
      <ReportingCompleteness />
      <PillarDashboard />
      <PerformanceView />
    </div>
  );
}
