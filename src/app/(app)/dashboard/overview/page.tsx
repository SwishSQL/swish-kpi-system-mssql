import { redirect } from 'next/navigation';

// The monthly overview was retired; old bookmarks land on the Performance page.
export default function MonthlyOverviewGone() {
  redirect('/dashboard');
}
