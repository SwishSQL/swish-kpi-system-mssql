/**
 * Which real departments a KPI belongs to, for browsing and filtering the KPI
 * Library.
 *
 * The library stores ownership as free text, exactly as the source workbooks
 * wrote it - "HR", "Human Resources", "HR Scorecard", "HR / Finance",
 * "Warehouse & Logistics – Picking", "CPU — Bakery (SWISH Commissary) | Yelo
 * Factory" - 180-odd spellings for two dozen departments. Filtering on the
 * text itself listed every spelling as its own "department", so finding one
 * department's KPIs meant hunting through dozens of entries. This resolves
 * each KPI to the departments it actually names:
 *
 *  1. A KPI linked to a department (responsibleDepartmentId) belongs to that
 *     department only - the link is a deliberate choice and always wins.
 *  2. Otherwise its text is matched: whole, then part by part (split on
 *     "/", "|", ";", ","), each part also tried segment by segment on " - ",
 *     against department names and a short list of unambiguous aliases.
 *  3. Nothing matched: no department ("Other" on screen). Linking the KPI to a
 *     department in its Edit form settles it.
 *
 * Nothing is written back: the stored text stays as it was.
 */

export interface DeptRef {
  id: string;
  name: string;
}

/** Lower case, "&" as "and", dashes unified, no brackets or punctuation, no "scorecard"/"department" tail. */
export function normalizeDeptLabel(s: string): string {
  return s
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+(scorecard|department|dept)$/, '')
    .trim();
}

/**
 * Other spellings of a department, keyed by normalised label, valued by the
 * normalised department name. Only names that cannot mean anything else -
 * anything ambiguous (Operations, Quality, Sales, Compliance) is left out on
 * purpose and stays under Other until someone links it.
 */
const ALIASES: Record<string, string> = {
  // HR
  'human resources': 'hr',
  'l and d': 'hr',
  'talent acquisition': 'hr',
  recruitment: 'hr',
  payroll: 'hr',
  'people experience': 'hr',
  // Information Systems & Technology
  it: 'information systems and technology',
  'it support': 'information systems and technology',
  'information technology': 'information systems and technology',
  'information and system technology': 'information systems and technology',
  'information systems and technolog': 'information systems and technology',
  // Business Excellence
  'integrated business excellence': 'business excellence',
  // Warehouse & Logistics
  warehouse: 'warehouse and logistics',
  logistics: 'warehouse and logistics',
  'warehouse operations': 'warehouse and logistics',
  'warehouse and inventory': 'warehouse and logistics',
  inventory: 'warehouse and logistics',
  dispatch: 'warehouse and logistics',
  // Admin
  administration: 'admin',
  'general admin': 'admin',
  'government affairs': 'admin',
  accommodation: 'admin',
  // Finance & Accounts
  finance: 'finance and accounts',
  accounting: 'finance and accounts',
  accounts: 'finance and accounts',
  // CPU (central production) and its bakery
  'central kitchen': 'cpu',
  production: 'cpu',
  bakery: 'cpu bakery',
  'swish bakery': 'cpu bakery',
  // Customer Experience
  cx: 'customer experience',
  'call center': 'customer experience',
  'call centre': 'customer experience',
  // Business Performance & Analytics
  'bus performance and analytics': 'business performance and analytics',
  'business performance': 'business performance and analytics',
  'business analytics': 'business performance and analytics',
  'business intelligence': 'business performance and analytics',
  bi: 'business performance and analytics',
  // Marketing and the brand teams
  marketing: 'growth marketing',
  'business growth': 'growth marketing',
  'bbt marketing': 'bbt brand management',
  bbt: 'bbt brand management',
  ermg: 'ermg brand management',
  'brand marketing ermg': 'ermg brand management',
  digital: 'digital commerce',
  // Procurement
  'vendor management': 'procurement',
  'supply chain': 'procurement',
  // Research & Development
  'r and d': 'research and development',
  // Property
  'property and maintenance': 'property leasing and development',
  property: 'property leasing and development',
  maintenance: 'property leasing and development',
};

export type DeptSource = 'linked' | 'label' | 'none';

/** Builds a resolver over the given departments (the whole table, active or not). */
export function makeDeptResolver(departments: DeptRef[]) {
  const byNorm = new Map<string, string>();
  for (const d of departments) byNorm.set(normalizeDeptLabel(d.name), d.id);
  const known = new Set(departments.map((d) => d.id));

  const matchOne = (raw: string): string | null => {
    const n = normalizeDeptLabel(raw);
    if (!n) return null;
    return byNorm.get(n) ?? (ALIASES[n] ? byNorm.get(ALIASES[n]) ?? null : null);
  };

  return function resolve(kpi: { responsibleDepartmentId: string | null; responsibleDepartmentText: string }): {
    ids: string[];
    source: DeptSource;
  } {
    if (kpi.responsibleDepartmentId && known.has(kpi.responsibleDepartmentId)) {
      return { ids: [kpi.responsibleDepartmentId], source: 'linked' };
    }
    const text = (kpi.responsibleDepartmentText || '').replace(/[—–]/g, ' - ');
    const whole = matchOne(text);
    if (whole) return { ids: [whole], source: 'label' };

    const found: string[] = [];
    const add = (id: string | null) => {
      if (id && !found.includes(id)) found.push(id);
    };
    for (const part of text.split(/[\/|;,]/)) {
      const hit = matchOne(part);
      if (hit) {
        add(hit);
        continue;
      }
      // "Warehouse & Logistics - Picking", "Administration - Government Affairs":
      // the department is one of the dash-separated segments.
      for (const seg of part.split(/\s+-\s+/)) add(matchOne(seg));
    }
    return found.length ? { ids: found, source: 'label' } : { ids: [], source: 'none' };
  };
}
