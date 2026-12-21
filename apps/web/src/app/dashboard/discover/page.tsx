'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { PublicWorkersList } from '@/components/marketing/public-workers-list';
import { PublicJobsList } from '@/components/marketing/public-jobs-list';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { toast } from 'sonner';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { EmptyState } from '@/components/ui/empty-state';
import { PremiumTick } from '@/components/ui/premium-tick';
import { WorkerProfilePanel } from '@/components/dashboard/worker-profile-panel';
import { BusinessProfilePanel } from '@/components/dashboard/business-profile-panel';
import { JobDetailPanel } from '@/components/dashboard/job-detail-panel';
import { FilteredListLayout, type FilterGroup, type FilterCategory } from '@/components/marketing/filtered-list-layout';
import { normText, splitLocation, buildCityCategories } from '@/lib/location';
import { WORKER_JOB_ROLE_GROUPS } from '@staffnow/config';
import { useT, useLocale } from '@/i18n/locale-provider';
import { useLabels } from '@/i18n/labels';
import { durationLabel, expiresLabel, netOf, whenLabel } from '@/lib/shift-display';
import { TaskNowStrip } from '@/components/dashboard/tasknow-strip';

interface DiscoverProfile {
  id: string;
  name: string;
  location: string;
  /** Τοποθεσία μόνο για τα φίλτρα (πόλη/περιοχή, χωρίς διεύθυνση & ΤΚ). */
  filterLocation?: string;
  bio?: string;
  tags?: string[];
  salary?: string;
  experience?: string;
  photoUrl?: string;
  verified?: boolean;
  type: 'worker' | 'job';
  createdAt?: string;
  companyName?: string;
  companyLogo?: string;
  coverPhoto?: string;
  housingProvided?: boolean;
  mealsProvided?: boolean;
  employmentType?: string;
  region?: string;
  salaryMin?: number;
  swipeStatus?: string | null;
  isMatched?: boolean;
  businessUserId?: string;
  isPremium?: boolean;
  isBoosted?: boolean;
  matchPercent?: number | null;
  // Πόσοι διαφορετικοί άνθρωποι άνοιξαν σήμερα το προφίλ (πραγματικός αριθμός).
  viewsToday?: number;
  // 'immediate' = διαθέσιμος άμεσα (το δηλώνει ο ίδιος ο εργαζόμενος)
  availability?: string;
  // Έκτακτη βάρδια
  listingKind?: 'job' | 'shift';
  shiftDate?: string;
  shiftDays?: number;
  shiftStartTime?: string;
  shiftEndTime?: string;
  shiftPositions?: number;
  shiftStartUtc?: string;
}

function timeAgo(dateStr: string | undefined, t: (k: string, p?: Record<string, string | number>) => string, locale: 'el' | 'en'): string {
  if (!dateStr) return '';
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return t('discoverPage.timeAgo.mins', { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t(hours === 1 ? 'discoverPage.timeAgo.hourOne' : 'discoverPage.timeAgo.hourMany', { n: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return t(days === 1 ? 'discoverPage.timeAgo.dayOne' : 'discoverPage.timeAgo.dayMany', { n: days });
  return new Date(dateStr).toLocaleDateString(locale === 'en' ? 'en-GB' : 'el-GR', { day: 'numeric', month: 'short' });
}

/*
  Μισθός: η μονάδα βγαίνει ΠΑΝΤΑ από το salary_type της αγγελίας.
  Παλιά ήταν καρφωμένο «/μήνα», οπότε μια αγγελία «70€ ανά ημέρα»
  εμφανιζόταν ως «70€/μήνα». Επίσης δείχνουμε και όταν υπάρχει
  μόνο κατώτατο ή μόνο ανώτατο ποσό.
*/
function salaryText(
  min: number | null | undefined,
  max: number | null | undefined,
  type: string | null | undefined,
  t: (k: string, p?: Record<string, string | number>) => string,
): string | undefined {
  const lo = Number(min) > 0 ? Number(min) : null;
  const hi = Number(max) > 0 ? Number(max) : null;
  if (!lo && !hi) return undefined;
  const unit =
    type === 'hourly' ? t('discoverPage.salary.perHour') :
    type === 'daily' ? t('discoverPage.salary.perDay') :
    type === 'monthly' ? t('discoverPage.salary.perMonth') : '€';
  if (lo && hi) return `${lo}-${hi}${unit}`;
  if (lo) return t('discoverPage.salary.from', { v: `${lo}${unit}` });
  return t('discoverPage.salary.upTo', { v: `${hi}${unit}` });
}

/*
  Ο server δίνει το πολύ 50 εγγραφές ανά σελίδα. Η «Εύρεση» πρέπει να δείχνει το
  σύνολο, οπότε ζητάμε σελίδα-σελίδα μέχρι να τελειώσουν. Δεν βασιζόμαστε μόνο
  στο meta.totalPages: συνεχίζουμε όσο μια σελίδα γυρίζει γεμάτη, ώστε να μη
  κολλήσουμε στα πρώτα 50 αν λείπει το meta. Το όριο των 40 σελίδων (2.000
  εγγραφές) υπάρχει για να μη γίνει ατέρμονος βρόχος αν το API απαντήσει περίεργα.
*/
const PER_PAGE = 50;
const MAX_PAGES = 40;
async function fetchAllPages(
  fetchPage: (page: number, limit: number) => Promise<unknown>,
): Promise<any[]> {
  const all: any[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = (await fetchPage(page, PER_PAGE)) as any;
    const batch = res?.data?.items || res?.data || [];
    if (!Array.isArray(batch)) break;
    all.push(...batch);
    const totalPages = res?.meta?.totalPages;
    if (totalPages ? page >= totalPages : batch.length < PER_PAGE) break;
  }
  return all;
}

export default function DiscoverPage() {
  const { user, loading } = useAuth();
  if (loading || !user) return <Spinner className="mx-auto my-20 h-8 w-8" />;
  if (user.role === 'admin') return <AdminDiscovery />;
  return <MemberDiscovery key={user.id + user.role} />;
}

function AdminDiscovery() {
  const { locale } = useLocale();
  const en = locale === 'en';
  const [jobs, setJobs] = useState(false);
  return (
    <section className="mx-auto max-w-6xl space-y-5 px-4 py-6">
      <h1 className="text-2xl font-bold">{en ? 'Discover' : 'Εύρεση'}</h1>
      <p className="text-sm text-gray-600">
        {en ? 'Admin preview of public listings' : 'Προβολή δημόσιων καταχωρίσεων ως διαχειριστής'}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {[en ? 'Workers' : 'Εργαζόμενοι', en ? 'Jobs' : 'Αγγελίες'].map((label, index) => (
          <button key={label} type="button" aria-pressed={jobs === Boolean(index)}
            onClick={() => setJobs(Boolean(index))}
            className="rounded-xl bg-gray-100 px-4 py-2 font-semibold text-gray-800 aria-pressed:bg-blue-600 aria-pressed:text-white">
            {label}
          </button>
        ))}
        <Link className="text-sm font-semibold text-blue-700 underline" href={jobs ? '/admin/jobs' : '/admin/workers'}>
          {en ? 'Manage records' : 'Διαχείριση καταχωρίσεων'}
        </Link>
      </div>
      {jobs ? <PublicJobsList /> : <PublicWorkersList />}
    </section>
  );
}

function MemberDiscovery() {
  const t = useT();
  const { locale } = useLocale();
  const labels = useLabels();
  const { user, profile } = useAuth();
  const [candidates, setCandidates] = useState<DiscoverProfile[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [viewingProfileId, setViewingProfileId] = useState<string | null>(null);
  const [discoverTab, setDiscoverTab] = useState<'discover' | 'saved' | 'interest' | 'matched'>('discover');
  const [savedJobs, setSavedJobs] = useState<any[]>([]);
  const [interests, setInterests] = useState<any[]>([]);
  const [matches, setMatches] = useState<any[]>([]);
  const [viewingBusinessId, setViewingBusinessId] = useState<string | null>(null);
  const [viewingJobDetail, setViewingJobDetail] = useState<DiscoverProfile | null>(null);
  const [aiMatchScores, setAiMatchScores] = useState<Record<string, number>>({});

  // v5-style swipe drag state
  const dragRef = useRef({ startX: 0, startY: 0, moved: false });
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [exitDir, setExitDir] = useState<'left' | 'right' | null>(null);
  const [savedBounce, setSavedBounce] = useState(false);
  const [discoverView, setDiscoverView] = useState<'swipe' | 'list'>('swipe');

  // List-view filters (ίδια λογική με τις δημόσιες λίστες)
  const [listQuery, setListQuery] = useState('');
  const [listSel, setListSel] = useState<Record<string, string[]>>({ location: [], role: [], type: [], salary: [], perks: [] });

  const isWorker = user?.role === 'worker';

  // ── Filter options & φιλτραρισμένη λίστα για το list view ──
  // Πόλεις ομαδοποιημένες με τις περιοχές τους (πόλη → περιοχές, όπως στο jobfind):
  // κάθε πόλη «ανοίγει» και δείχνει όλες τις περιοχές της. Οι περιοχές προέρχονται
  // από τη στατική λίστα (GREEK_CITY_AREAS) + όποιες εμφανίζονται στις αγγελίες.
  const listCityCategories = useMemo<FilterCategory[]>(
    () => buildCityCategories(candidates.map((c) => ({ location: c.filterLocation ?? c.location ?? '', region: c.region }))),
    [candidates],
  );

  // Ειδικότητες ομαδοποιημένες σε κατηγορίες → υποκατηγορίες (όπως στο /categories).
  // Δείχνουμε ΟΛΕΣ τις κατηγορίες & ειδικότητες (όπως η σελίδα /categories),
  // ανεξάρτητα από το αν υπάρχουν αποτελέσματα. Το header κάθε κατηγορίας δείχνει
  // πλήθος *διακριτών* αποτελεσμάτων· κάθε ειδικότητα πόσες φορές εμφανίζεται (0 αν λείπει).
  const listRoleCategories = useMemo<FilterCategory[]>(() => {
    const roleCounts = new Map<string, number>();
    candidates.forEach((c) => {
      for (const t of c.tags ?? []) roleCounts.set(t, (roleCounts.get(t) || 0) + 1);
    });

    return WORKER_JOB_ROLE_GROUPS.map((g) => {
      const roleSet = new Set(g.roles);
      const distinct = candidates.filter((c) => (c.tags ?? []).some((t) => roleSet.has(t))).length;
      return {
        id: g.id,
        label: g.label,
        count: distinct,
        options: g.roles.map((role) => ({
          value: role,
          label: labels.role(role),
          count: roleCounts.get(role) || 0,
        })),
      };
    });
  }, [candidates, labels]);

  // Τύπος απασχόλησης (μόνο για θέσεις — δηλ. στην όψη εργαζομένου)
  const listTypeOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of candidates) if (c.employmentType) counts.set(c.employmentType, (counts.get(c.employmentType) || 0) + 1);
    return Array.from(counts.entries())
      .map(([v, n]) => ({ value: v, label: labels.employment(v), count: n }))
      .sort((a, b) => b.count - a.count);
  }, [candidates, labels]);

  // Μισθός — κλιμάκια ελάχιστου μηνιαίου (€+)
  const listSalaryOptions = useMemo(() => {
    const brackets = [800, 1000, 1200, 1500, 2000];
    return brackets
      .map((min) => ({
        value: String(min),
        label: `${min.toLocaleString(locale === 'en' ? 'en-GB' : 'el-GR')}€+`,
        count: candidates.filter((c) => (c.salaryMin ?? 0) >= min).length,
      }))
      .filter((o) => o.count > 0);
  }, [candidates, locale]);

  // Παροχές (στέγη / φαγητό)
  const listPerksOptions = useMemo(() => {
    const housing = candidates.filter((c) => c.housingProvided).length;
    const meals = candidates.filter((c) => c.mealsProvided).length;
    return [
      ...(housing > 0 ? [{ value: 'housing', label: t('discoverPage.filters.housing'), count: housing }] : []),
      ...(meals > 0 ? [{ value: 'meals', label: t('discoverPage.filters.meals'), count: meals }] : []),
    ];
  }, [candidates, t]);

  const listGroups: FilterGroup[] = useMemo(
    () =>
      [
        { key: 'role', title: t('discoverPage.filters.roles'), options: [], categorized: listRoleCategories },
        {
          key: 'location',
          title: t('discoverPage.filters.cities'),
          options: [],
          categorized: listCityCategories,
          categorizedSearchPlaceholder: t('discoverPage.filters.citySearch'),
          categorizedSelectAllLabel: t('discoverPage.filters.wholeCity'),
        },
        { key: 'type', title: t('discoverPage.filters.type'), options: listTypeOptions },
        { key: 'salary', title: t('discoverPage.filters.salary'), options: listSalaryOptions },
        { key: 'perks', title: t('discoverPage.filters.perks'), options: listPerksOptions },
      ].filter((g) => g.options.length > 0 || (g.categorized?.length ?? 0) > 0),
    [listCityCategories, listTypeOptions, listRoleCategories, listSalaryOptions, listPerksOptions, t],
  );

  const filteredCandidates = useMemo(() => {
    const q = normText(listQuery);
    // Οι επιλογές τοποθεσίας περιέχουν είτε ονόματα πόλεων είτε περιοχών —
    // ταιριάζουμε και τα δύο πεδία (location + region) της αγγελίας.
    const locNorms = (listSel.location ?? []).map(normText).filter(Boolean);
    return candidates.filter((c) => {
      if (q) {
        const hay = `${c.name} ${c.companyName ?? ''} ${c.location ?? ''} ${(c.tags ?? []).join(' ')}`;
        if (!normText(hay).includes(q)) return false;
      }
      if (locNorms.length) {
        // Κανονικοποιούμε την τοποθεσία (greeklish/«Greece») όπως και στα φίλτρα,
        // ώστε η επιλογή «Αθήνα» να πιάνει και locations τύπου «Athens».
        const { city, area } = splitLocation(c.filterLocation ?? c.location ?? '');
        const cityN = normText(city);
        const areaN = normText(area);
        const cr = normText(c.region || '');
        const ok = locNorms.some(
          (nv) =>
            (cityN && cityN === nv) ||
            (areaN && (areaN === nv || areaN.includes(nv) || nv.includes(areaN))) ||
            (cr && (cr === nv || cr.includes(nv) || nv.includes(cr))),
        );
        if (!ok) return false;
      }
      if ((listSel.role ?? []).length && !(c.tags ?? []).some((t) => listSel.role!.includes(t))) return false;
      if ((listSel.type ?? []).length && !(c.employmentType && listSel.type!.includes(c.employmentType))) return false;
      if ((listSel.salary ?? []).length) {
        const minSel = Math.min(...listSel.salary!.map(Number));
        if (!(c.salaryMin && c.salaryMin >= minSel)) return false;
      }
      if ((listSel.perks ?? []).includes('housing') && !c.housingProvided) return false;
      if ((listSel.perks ?? []).includes('meals') && !c.mealsProvided) return false;
      return true;
    });
  }, [candidates, listQuery, listSel]);

  // Το countdown της έκτακτης βάρδιας πρέπει να «ζει» — αλλιώς παγώνει στη
  // στιγμή που φορτώθηκε η σελίδα.
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // List pagination — 50 ανά σελίδα με πλοήγηση (σελίδα 1, 2, 3…).
  const LIST_PAGE_SIZE = 50;
  const [listPage, setListPage] = useState(1);
  const totalListPages = Math.max(1, Math.ceil(filteredCandidates.length / LIST_PAGE_SIZE));
  // Επαναφορά στη σελίδα 1 όταν αλλάζουν φίλτρα/αναζήτηση ή τα δεδομένα.
  useEffect(() => {
    setListPage(1);
  }, [listQuery, listSel, candidates]);
  // Κράτα τη σελίδα εντός ορίων αν μικρύνει το σύνολο.
  useEffect(() => {
    if (listPage > totalListPages) setListPage(totalListPages);
  }, [listPage, totalListPages]);
  const pagedCandidates = useMemo(
    () => filteredCandidates.slice((listPage - 1) * LIST_PAGE_SIZE, listPage * LIST_PAGE_SIZE),
    [filteredCandidates, listPage],
  );

  function toggleListFilter(group: string, value: string) {
    setListSel((prev) => {
      const cur = prev[group] ?? [];
      return { ...prev, [group]: cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value] };
    });
  }

  // Επιλογή/αποεπιλογή πολλών τιμών μαζί (π.χ. ολόκληρη κατηγορία ειδικοτήτων).
  function toggleManyListFilter(group: string, values: string[], select: boolean) {
    setListSel((prev) => {
      const cur = new Set(prev[group] ?? []);
      if (select) values.forEach((v) => cur.add(v));
      else values.forEach((v) => cur.delete(v));
      return { ...prev, [group]: Array.from(cur) };
    });
  }

  function clearListFilters() {
    setListQuery('');
    setListSel({ location: [], role: [], type: [], salary: [], perks: [] });
  }

  // Fetch AI match scores in parallel (non-blocking)
  const fetchAiMatches = useCallback(async () => {
    try {
      const token = localStorage.getItem('staffnow_token');
      const base = 'https://staffnow-api-production.siteinside53.workers.dev';
      const endpoint = isWorker ? '/ai/match/jobs' : '/ai/match/workers';

      const res = await fetch(`${base}${endpoint}?limit=50`, {
        headers: { Authorization: `Bearer ${token}` },
      }).then((r) => r.json()) as any;

      if (res.success && res.data?.matches) {
        const scores: Record<string, number> = {};
        for (const m of res.data.matches) {
          scores[m.id] = m.matchPercent;
        }
        setAiMatchScores(scores);
      }
    } catch {
      // AI matching is a progressive enhancement — fail silently
    }
  }, [isWorker]);

  const fetchCandidates = useCallback(async () => {
    setLoading(true);
    try {
      if (isWorker) {
        // Workers see jobs — ΟΛΕΣ τις σελίδες. Χωρίς παραμέτρους ο server έδινε
        // μόνο 20 αγγελίες, οπότε ο εργαζόμενος δεν έβλεπε ποτέ τις υπόλοιπες.
        const items = await fetchAllPages((page, limit) =>
          api.jobs.list({ page, limit }) as Promise<unknown>,
        );
        const mapped = items
        .map((j: any) => ({
          id: j.id,
          name: j.title || t('discoverPage.jobFallback'),
          companyName: j.display_company_name || j.company_name,
          companyLogo: j.company_logo || undefined,
          coverPhoto: j.company_cover_photo || undefined,
          createdAt: j.created_at,
          housingProvided: j.housing_provided === 1 || j.branch_housing === 1,
          mealsProvided: j.meals_provided === 1 || j.branch_meals === 1,
          swipeStatus: j.swipe_status || null,
          isMatched: j.is_matched > 0,
          location: [j.company_address, j.company_area, j.display_city || j.city, j.display_region || j.region, j.company_postal_code].filter(Boolean).join(', '),
          // Ξεχωριστό πεδίο ΜΟΝΟ για τα φίλτρα, χωρίς διεύθυνση/ΤΚ. Το `location`
          // παραπάνω είναι για εμφάνιση και ξεκινά με τη διεύθυνση· αν το διάβαζαν
          // τα φίλτρα, το «Κασσάνδρου 123» εμφανιζόταν σαν πόλη.
          filterLocation: [j.display_city || j.city, j.company_area, j.display_region || j.region].filter(Boolean).join(', '),
          bio: j.description,
          businessUserId: j.business_user_id || undefined,
          employmentType: j.employment_type || undefined,
          region: j.display_region || j.region || undefined,
          salaryMin: j.salary_min || undefined,
          tags: j.roles || [j.employment_type].filter(Boolean),
          salary: salaryText(j.salary_min, j.salary_max, j.salary_type, t),
          verified: false,
          type: 'job' as const,
          listingKind: (j.listing_kind === 'shift' ? 'shift' : 'job') as 'job' | 'shift',
          shiftDate: j.shift_date || undefined,
          shiftDays: j.shift_days ?? undefined,
          shiftStartTime: j.shift_start_time || undefined,
          shiftEndTime: j.shift_end_time || undefined,
          shiftPositions: j.shift_positions ?? undefined,
          shiftStartUtc: j.shift_start_utc || undefined,
        }));
        setCandidates(mapped);
      } else {
        // Businesses see workers — ΟΛΕΣ τις σελίδες (ο server δίνει έως 50/σελίδα).
        const rawWorkers = await fetchAllPages((page, limit) =>
          api.workers.discover({ page, limit }) as Promise<unknown>,
        );
        const mapped = rawWorkers
        .map((w: any) => ({
          id: w.user_id || w.id,
          name: w.full_name || t('discoverPage.noName'),
          photoUrl: w.photo_url || undefined,
          swipeStatus: w.swipe_status || null,
          isMatched: w.is_matched > 0,
          location: [w.city, w.region].filter(Boolean).join(', '),
          region: w.region || undefined,
          salaryMin: w.expected_monthly_salary || undefined,
          bio: w.bio,
          tags: w.roles || [],
          salary: w.expected_monthly_salary ? t('discoverPage.perMonthShort', { v: w.expected_monthly_salary }) : undefined,
          experience: w.years_of_experience ? t('discoverPage.years', { n: w.years_of_experience }) : undefined,
          verified: w.verified === 1,
          isPremium: w.is_premium === 1,
          isBoosted: w.is_boosted === 1,
          matchPercent: typeof w.match_score === 'number' ? w.match_score : null,
          viewsToday: Number(w.views_today) || 0,
          availability: w.availability || undefined,
          type: 'worker' as const,
        }));
        setCandidates(mapped);
      }
      setCurrentIndex(0);
    } catch (err) {
      console.error('Discover error:', err);
      toast.error(t('discoverPage.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [isWorker, t]);

  useEffect(() => {
    fetchCandidates();
    fetchAiMatches(); // parallel, non-blocking
  }, [fetchCandidates, fetchAiMatches]);

  // Load tab data
  useEffect(() => {
    async function loadTabData() {
      try {
        if (discoverTab === 'saved') {
          if (isWorker) {
            const res = await api.jobs.favorites() as any;
            setSavedJobs(res?.data || []);
          } else {
            // Business: fetch saved workers
            const token = localStorage.getItem('staffnow_token');
            const res = await fetch('https://staffnow-api-production.siteinside53.workers.dev/workers/favorites/list', {
              headers: { 'Authorization': `Bearer ${token}` },
            }).then(r => r.json()) as any;
            setSavedJobs(res?.data || []);
          }
        } else if (discoverTab === 'interest') {
          // Sent likes that haven't matched yet (API already filters)
          const res = await (api as any).interests.sent() as any;
          setInterests(res?.data || []);
        } else if (discoverTab === 'matched') {
          const res = await api.matches.list() as any;
          setMatches((res?.data || []).filter((m: any) => m.status === 'active'));
        }
      } catch {}
    }
    if (discoverTab !== 'discover') loadTabData();
  }, [discoverTab, isWorker]);

  const saveItem = async (id: string, type: 'job' | 'worker') => {
    try {
      if (type === 'job') await api.jobs.favorite(id);
      else await api.workers.favorite(id);
      toast.success(t('discoverPage.toasts.saved'));
    } catch { toast.error(t('discoverPage.toasts.saveError')); }
  };

  const cancelInterest = async (swipeId: string) => {
    try {
      const token = localStorage.getItem('staffnow_token');
      const res = await fetch(`https://staffnow-api-production.siteinside53.workers.dev/interests/cancel/${swipeId}`, {
        method: 'DELETE', headers: { 'Authorization': `Bearer ${token}` },
      });
      const data = await res.json() as any;
      if (data.success) {
        setInterests((prev) => prev.filter((i: any) => i.id !== swipeId));
        toast.success(t('discoverPage.toasts.cancelled'));
      } else toast.error(t('discoverPage.toasts.error'));
    } catch { toast.error(t('discoverPage.toasts.error')); }
  };

  const shareItem = (name: string, url?: string) => {
    const shareUrl = url || window.location.href;
    if (navigator.share) {
      navigator.share({ title: name, url: shareUrl }).catch(() => {});
    } else {
      navigator.clipboard.writeText(shareUrl);
      toast.success(t('discoverPage.toasts.linkCopied'));
    }
  };

  const currentCandidate = candidates[currentIndex];

  /*
    Ενέργεια από τη λίστα. Το handleAction παρακάτω δουλεύει με τον δείκτη του
    swipe (πάντα «η τρέχουσα κάρτα»), ενώ εδώ ο χρήστης πατάει σε συγκεκριμένη
    γραμμή — γι' αυτό αφαιρούμε το στοιχείο αντί να προχωρήσουμε τον δείκτη.
  */
  const listAction = async (c: DiscoverProfile, action: 'like' | 'skip') => {
    if (actionLoading) return;
    setActionLoading(true);
    const drop = () => {
      setCandidates((prev) => prev.filter((x) => x.id !== c.id));
      setCurrentIndex((i) => Math.max(0, Math.min(i, candidates.length - 2)));
    };
    try {
      if (action === 'like') {
        const res = (isWorker ? await api.jobs.like(c.id) : await api.workers.like(c.id)) as any;
        toast.success(
          res?.data?.matched
            ? t('discoverPage.toasts.matched')
            : t('discoverPage.toasts.interestSent'),
        );
      }
      drop();
    } catch (err: any) {
      if (err?.status === 409 || err?.code === 'CONFLICT') {
        toast.info(t('discoverPage.toasts.alreadyInterested'));
      } else {
        toast.error(err?.message || t('discoverPage.toasts.generic'));
      }
      drop();
    } finally {
      setActionLoading(false);
    }
  };

  /*
    ΕΝΕΡΓΕΙΑ ΑΠΟ ΑΝΟΙΧΤΟ ΠΡΟΦΙΛ — πάντα στο άτομο που ΒΛΕΠΕΙ ο χρήστης.

    Το σφάλμα που διορθώνει: το πάνελ του προφίλ έστελνε σωστά το id αυτού που
    έδειχνε, αλλά εδώ το πετούσαμε και καλούσαμε handleAction(), που ενεργεί
    στην ΤΡΕΧΟΥΣΑ ΚΑΡΤΑ της στοίβας. Άνοιγες από τη λίστα το προφίλ της Ερμιόνης,
    πατούσες «Ενδιαφέρομαι», και το αίτημα καταχωρούνταν στη Δέσποινα — σε όποιον
    τύχαινε να είναι πάνω-πάνω. Λάθος άνθρωπος, χωρίς καμία ένδειξη.
  */
  const actOnProfileId = async (id: string, action: 'like' | 'skip') => {
    const target = candidates.find((x) => x.id === id);
    if (target) {
      await listAction(target, action);
      return;
    }
    // Δεν είναι στη στοίβα (π.χ. άνοιξε από τα αποθηκευμένα): ενεργούμε
    // απευθείας με το id που μας έδωσε το πάνελ, ποτέ με τον δείκτη.
    if (actionLoading) return;
    setActionLoading(true);
    try {
      if (action === 'like') {
        const res = (isWorker ? await api.jobs.like(id) : await api.workers.like(id)) as any;
        toast.success(
          res?.data?.matched
            ? t('discoverPage.toasts.matched')
            : t('discoverPage.toasts.interestSent'),
        );
      }
    } catch (err: any) {
      if (err?.status === 409 || err?.code === 'CONFLICT') toast.info(t('discoverPage.toasts.alreadyInterested'));
      else toast.error(err?.message || t('discoverPage.toasts.generic'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleAction = async (action: 'like' | 'skip') => {
    if (!currentCandidate || actionLoading) return;
    setActionLoading(true);
    const moveNext = () => {
      if (currentIndex < candidates.length - 1) {
        setCurrentIndex((prev) => prev + 1);
      } else {
        setCandidates([]);
      }
    };
    try {
      if (action === 'like') {
        if (isWorker) {
          const res = await api.jobs.like(currentCandidate.id) as any;
          if (res?.data?.matched) {
            toast.success(t('discoverPage.toasts.matched'));
          } else {
            toast.success(t('discoverPage.toasts.interestSent'));
          }
        } else {
          const res = await api.workers.like(currentCandidate.id) as any;
          if (res?.data?.matched) {
            toast.success(t('discoverPage.toasts.matched'));
          } else {
            toast.success(t('discoverPage.toasts.interestSent'));
          }
        }
      }
      moveNext();
    } catch (err: any) {
      console.error('Action error:', err);
      if (err?.status === 409 || err?.code === 'CONFLICT') {
        toast.info(t('discoverPage.toasts.alreadyInterestedNext'));
      } else {
        toast.error(err?.message || t('discoverPage.toasts.generic'));
      }
      moveNext();
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="h-8 w-8" />
      </div>
    );
  }

  const noCandidates = candidates.length === 0 || !currentCandidate;

  const TABS = [
    { key: 'discover' as const, icon: '🔍', labelKey: 'discoverPage.tabs.discover' },
    { key: 'saved' as const, icon: '🔖', labelKey: 'discoverPage.tabs.saved' },
    { key: 'interest' as const, icon: '👋', labelKey: 'discoverPage.tabs.requests' },
    { key: 'matched' as const, icon: '✨', labelKey: 'discoverPage.tabs.matched' },
  ];
  /*
    Ίδιο ύφος με τα Matches και τις Συνομιλίες: στρογγυλά «χάπια» με εικονίδιο.
    Στο κινητό μπαίνουν σε μία σειρά που κυλάει, γιατί τέσσερις ελληνικοί
    τίτλοι δεν χωρούν σε πλάτος 375px χωρίς να κοπούν.
  */
  const renderTabs = (vertical: boolean) => (
    <div className={vertical ? 'flex flex-col gap-1' : 'flex gap-1 overflow-x-auto rounded-full bg-gray-100 p-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'}>
      {TABS.map((tab) => (
        <button
          key={tab.key}
          onClick={() => setDiscoverTab(tab.key)}
          className={
            vertical
              ? `text-left rounded-lg px-3 py-2 text-sm font-medium transition-all ${discoverTab === tab.key ? 'bg-blue-50 text-blue-700' : 'text-gray-600 hover:bg-gray-100'}`
              : `flex-shrink-0 whitespace-nowrap rounded-full px-3 py-2 text-xs font-bold transition-all ${discoverTab === tab.key ? 'bg-white text-gray-900 shadow' : 'text-gray-500 hover:text-gray-700'}`
          }
        >
          <span className="mr-1">{tab.icon}</span>{t(tab.labelKey)}
        </button>
      ))}
    </div>
  );

  /*
    Στο κινητό, όταν είμαστε στο Swipe, ο τίτλος «Εύρεση» και οι καρτέλες
    κρύβονται ώστε να μείνει όλη η οθόνη για την κάρτα. Ο χρήστης τα ξαναβλέπει
    πατώντας «Λίστα». Σε desktop δεν αλλάζει τίποτα.
  */
  const mobileSwipeFocus = discoverTab === 'discover' && !noCandidates && discoverView === 'swipe';

  return (
    <div>
      <div className={`mb-3 lg:mb-4 items-center justify-between ${mobileSwipeFocus ? 'hidden lg:flex' : 'flex'}`}>
        <h1 className="text-2xl font-bold text-gray-900">{t('discoverPage.title')}</h1>
        {discoverTab === 'discover' && !noCandidates && <span className="text-sm text-gray-500">{currentIndex + 1} / {candidates.length}</span>}
      </div>

      {/* Στο swipe του κινητού κρύβονται όλα εκτός από τις κάρτες. Μένει μόνο
          μία λεπτή γραμμή, ώστε να μη χάνεται τελείως η ενημέρωση ότι
          υπάρχουν μικροδουλειές — εκεί είναι η περισσότερη κίνηση. */}
      {mobileSwipeFocus && <TaskNowStrip />}

      {/* Το μπλοκ «Όλες οι αγγελίες» ΔΕΝ μπαίνει εδώ. Στο κινητό, πατώντας
          «Λίστα», ο χρήστης έπεφτε πρώτα πάνω του και νόμιζε ότι τον πέταξε
          στο παράθυρο «Όλες οι αγγελίες». Η λίστα της Εύρεσης είναι η λίστα
          των υποψηφίων — τίποτα άλλο. Το μπλοκ ζει στην αρχική. */}

      {/* Tabs — σε desktop πάνε αριστερά (sidebar). Εδώ μένουν μόνο για mobile. */}
      <div className={mobileSwipeFocus ? 'hidden' : 'mb-4 lg:hidden'}>
        {renderTabs(false)}
      </div>

      {/* Desktop: αριστερό sidebar με tabs — εκτός από το discover-list (εκεί μπαίνουν στο filter sidebar) */}
      <div className="lg:flex lg:gap-6">
        {!(discoverTab === 'discover' && !noCandidates) && (
          <aside className="hidden lg:block lg:w-56 flex-shrink-0">
            <div className="sticky top-6 rounded-2xl border border-gray-100 bg-white p-3 shadow-sm">
              {renderTabs(true)}
            </div>
          </aside>
        )}
        <div className="flex-1 min-w-0">

      {/* Saved Tab */}
      {discoverTab === 'saved' && (
        <div className="space-y-3">
          {savedJobs.length === 0 ? (
            <EmptyState title={t('discoverPage.saved.emptyTitle')} description={t('discoverPage.saved.emptyDesc')} />
          ) : savedJobs.map((j: any) => {
            const isJob = !!j.title;
            const name = j.title || j.full_name || t('discoverPage.saved.fallbackName');
            const sub = j.display_company_name || j.company_name || j.city || '';
            const itemId = j.id || j.user_id;
            const logo = j.company_logo || j.photo_url;
            return (
            <Card key={j.fav_id} className="hover:shadow-md transition-shadow">
              <CardContent className="p-4">
                <div className="flex items-center gap-3">
                  {/* Avatar/Logo - clickable */}
                  <button onClick={() => {
                    if (isJob && j.business_user_id) setViewingJobDetail({ id: itemId, name, companyName: sub, businessUserId: j.business_user_id, type: 'job' } as any);
                    else if (!isJob) setViewingProfileId(j.user_id);
                  }} className="flex-shrink-0">
                    {logo ? (
                      <img src={logo} alt="" className="h-12 w-12 rounded-xl object-cover" />
                    ) : (
                      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-blue-100 text-lg font-bold text-blue-600">
                        {name[0]?.toUpperCase() || '?'}
                      </div>
                    )}
                  </button>
                  {/* Info - clickable */}
                  <button onClick={() => {
                    if (isJob && j.business_user_id) setViewingJobDetail({ id: itemId, name, companyName: sub, businessUserId: j.business_user_id, type: 'job' } as any);
                    else if (!isJob) setViewingProfileId(j.user_id);
                  }} className="flex-1 text-left min-w-0">
                    <h3 className="font-semibold text-gray-900 truncate">{name}</h3>
                    {sub && <p className="text-sm text-gray-500 truncate">{sub}</p>}
                    <div className="mt-1 flex gap-2 text-xs text-gray-400">
                      {j.city && <span>📍 {j.city}{j.region ? `, ${j.region}` : ''}</span>}
                      {j.salary_min && <span>💰 {j.salary_min}€</span>}
                      {j.expected_monthly_salary && <span>💰 {t('discoverPage.perMonthShort', { v: j.expected_monthly_salary })}</span>}
                    </div>
                  </button>
                  {/* Action buttons */}
                  <div className="flex gap-1.5 flex-shrink-0">
                    {/* Like / Interest */}
                    <button onClick={async () => {
                      try {
                        if (isJob) await api.jobs.like(itemId);
                        else await api.workers.like(j.user_id);
                        toast.success(t('discoverPage.toasts.interestSent'));
                      } catch { toast.error(t('discoverPage.toasts.alreadyOrError')); }
                    }} title={t('discoverPage.saved.interest')} className="rounded-lg border border-gray-200 p-2 text-gray-400 hover:text-emerald-600 hover:bg-emerald-50">
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}><path strokeLinecap="round" strokeLinejoin="round" d="M10.05 4.575a1.575 1.575 0 1 0-3.15 0v3m3.15-3v-1.5a1.575 1.575 0 0 1 3.15 0v1.5m-3.15 0 .075 5.925m3.075.75V4.575m0 0a1.575 1.575 0 0 1 3.15 0V15M6.9 7.575a1.575 1.575 0 1 0-3.15 0v8.175a6.75 6.75 0 0 0 6.75 6.75h2.018a5.25 5.25 0 0 0 3.712-1.538l1.732-1.732a5.25 5.25 0 0 0 1.538-3.712l.003-2.024a.668.668 0 0 1 .198-.471 1.575 1.575 0 1 0-2.228-2.228 3.818 3.818 0 0 0-1.12 2.687M6.9 7.575V12m6.27 4.318A4.49 4.49 0 0 1 16.35 15m.002 0h-.002" /></svg>
                    </button>
                    {/* Remove from saved */}
                    <button onClick={async () => {
                      try {
                        if (isJob) await api.jobs.unfavorite(itemId);
                        else await api.workers.unfavorite(j.user_id);
                        setSavedJobs((prev) => prev.filter((x: any) => x.fav_id !== j.fav_id));
                        toast.success(t('discoverPage.toasts.removed'));
                      } catch { toast.error(t('discoverPage.toasts.error')); }
                    }} title={t('discoverPage.saved.remove')} className="rounded-lg border border-gray-200 p-2 text-gray-400 hover:text-red-600 hover:bg-red-50">
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                  </div>
                </div>
              </CardContent>
            </Card>
          );})}
        </div>
      )}

      {/* Interest/Requests Tab - sent likes without match */}
      {discoverTab === 'interest' && (
        <div className="space-y-3">
          {interests.length === 0 ? (
            <EmptyState title={t('discoverPage.requests.emptyTitle')} description={t('discoverPage.requests.emptyDesc')} />
          ) : interests.map((item: any) => {
            const name = item.job_title || item.company_name || item.worker_name || t('discoverPage.noName');
            const sub = item.company_name && item.job_title ? item.company_name : item.city || '';
            const avatar = item.logo_url || item.photo_url;
            return (
              <Card key={item.id} className="hover:shadow-md transition-shadow">
                <CardContent className="p-4">
                  <div className="flex items-center gap-3">
                    {avatar ? (
                      <img src={avatar} alt="" className="h-10 w-10 rounded-full object-cover" />
                    ) : (
                      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-100 text-sm font-bold text-amber-600">
                        {name[0]?.toUpperCase() || '👤'}
                      </div>
                    )}
                    <div className="flex-1">
                      <p className="text-sm font-semibold text-gray-900">{name}</p>
                      {sub && <p className="text-xs text-gray-500">{sub}</p>}
                      <p className="text-xs text-gray-400">
                        {item.created_at ? new Date(item.created_at).toLocaleDateString(locale === 'en' ? 'en-GB' : 'el-GR', { day: 'numeric', month: 'short' }) : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="rounded-full bg-amber-50 border border-amber-200 px-2.5 py-1 text-xs font-medium text-amber-700">{t('discoverPage.requests.pending')}</span>
                      <button onClick={() => cancelInterest(item.id)}
                        className="rounded-full bg-red-50 border border-red-200 px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-100">
                        {t('discoverPage.requests.cancel')}
                      </button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Matched Tab */}
      {discoverTab === 'matched' && (
        <div className="space-y-3">
          {matches.length === 0 ? (
            <EmptyState title={t('discoverPage.matched.emptyTitle')} description={t('discoverPage.matched.emptyDesc')} />
          ) : matches.map((m: any) => {
            const name = isWorker ? (m.business_name || t('discoverPage.matched.business')) : (m.worker_name || t('discoverPage.matched.worker'));
            const avatar = isWorker ? m.business_logo : m.worker_avatar;
            return (
              <Card key={m.id} className="hover:shadow-md transition-shadow">
                <CardContent className="p-4">
                  <div className="flex items-center gap-3">
                    {avatar ? (
                      <img src={avatar} alt="" className="h-10 w-10 rounded-full object-cover" />
                    ) : (
                      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-100 text-sm font-bold text-blue-600">{name[0]?.toUpperCase()}</div>
                    )}
                    <div className="flex-1">
                      <h3 className="font-semibold text-gray-900 text-sm">{name}</h3>
                      {m.job_title && <p className="text-xs text-gray-500">{m.job_title}</p>}
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => shareItem(name)} className="rounded-lg border border-gray-200 p-2 text-gray-400 hover:text-blue-600">
                        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}><path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 100 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186l9.566-5.314m-9.566 7.5l9.566 5.314m0 0a2.25 2.25 0 103.935 2.186 2.25 2.25 0 00-3.935-2.186zm0-12.814a2.25 2.25 0 103.933-2.185 2.25 2.25 0 00-3.933 2.185z" /></svg>
                      </button>
                      {m.conversation_id && (
                        <a href={`/dashboard/messages?id=${m.conversation_id}`} className="rounded-lg bg-blue-600 p-2 text-white hover:bg-blue-700">
                          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}><path strokeLinecap="round" strokeLinejoin="round" d="M8.625 12a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H8.25m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H12m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0h-.375M21 12c0 4.556-4.03 8.25-9 8.25a9.764 9.764 0 01-2.555-.337A5.972 5.972 0 015.41 20.97a5.969 5.969 0 01-.474-.065 4.48 4.48 0 00.978-2.025c.09-.457-.133-.901-.467-1.226C3.93 16.178 3 14.189 3 12c0-4.556 4.03-8.25 9-8.25s9 3.694 9 8.25z" /></svg>
                        </a>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Discover Tab - existing swipe cards */}
      {discoverTab === 'discover' && noCandidates && (
        <div>
          <EmptyState
            title={t('discoverPage.noMore.title')}
            description={isWorker ? t('discoverPage.noMore.workerDesc') : t('discoverPage.noMore.businessDesc')}
          />
          <div className="mt-6 text-center">
            <Button onClick={fetchCandidates}>{t('discoverPage.noMore.refresh')}</Button>
          </div>
        </div>
      )}

      {/* Swipe/Λίστα toggle — ΜΟΝΟ σε mobile (σε desktop δείχνουμε πάντα λίστα) */}
      {discoverTab === 'discover' && !noCandidates && (
        <div className="relative mx-auto max-w-lg mb-2 flex items-center justify-center lg:hidden">
          <div className="inline-flex rounded-full bg-gray-100 p-1 text-xs font-bold shadow-inner">
            <button
              onClick={() => setDiscoverView('swipe')}
              className={`px-5 py-1.5 rounded-full transition-all ${discoverView === 'swipe' ? 'bg-white text-gray-900 shadow' : 'text-gray-500 hover:text-gray-700'}`}
            >
              {t('discoverPage.view.swipe')}
            </button>
            <button
              onClick={() => setDiscoverView('list')}
              className={`px-5 py-1.5 rounded-full transition-all ${discoverView === 'list' ? 'bg-white text-gray-900 shadow' : 'text-gray-500 hover:text-gray-700'}`}
            >
              {t('discoverPage.view.list')}
            </button>
          </div>
          {/* Ο μετρητής «2 / 8» — στο Swipe ο τίτλος κρύβεται, οπότε έρχεται εδώ */}
          {mobileSwipeFocus && (
            <span className="absolute right-0 text-xs font-medium text-gray-400">
              {currentIndex + 1} / {candidates.length}
            </span>
          )}
        </div>
      )}

      {/* LIST VIEW — πάντα ορατή σε desktop· σε mobile όταν επιλεγεί «Λίστα» */}
      {discoverTab === 'discover' && !noCandidates && (
        <div className={`mx-auto max-w-5xl ${discoverView === 'list' ? '' : 'hidden lg:block'}`}>
          <FilteredListLayout
            accent="blue"
            sidebarHeader={<div className="hidden lg:block">{renderTabs(true)}</div>}
            search={listQuery}
            onSearch={setListQuery}
            searchPlaceholder={isWorker ? t('discoverPage.list.searchJobs') : t('discoverPage.list.searchWorkers')}
            groups={listGroups}
            selected={listSel}
            onToggle={toggleListFilter}
            onToggleMany={toggleManyListFilter}
            onClear={clearListFilters}
            resultCount={filteredCandidates.length}
            resultNoun={isWorker ? [t('discoverPage.list.nounJobOne'), t('discoverPage.list.nounJobMany')] : [t('discoverPage.list.nounWorkerOne'), t('discoverPage.list.nounWorkerMany')]}
          >
          {filteredCandidates.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-gray-200 bg-white p-10 text-center">
              <p className="text-gray-600 font-medium">{t('discoverPage.list.noResults')}</p>
              <button
                type="button"
                onClick={clearListFilters}
                className="mt-3 inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
              >
                {t('discoverPage.list.clearFilters')}
              </button>
            </div>
          ) : (
          <ul className="space-y-3">
            {pagedCandidates.map((c) => {
              const photo = c.photoUrl || c.companyLogo || c.coverPhoto;
              // Προτεραιότητα στο ντετερμινιστικό match του server· fallback στο AI score.
              const score = typeof c.matchPercent === 'number' ? c.matchPercent : aiMatchScores[c.id];
              const specialties = (c.tags || []).filter(Boolean).map((r) => labels.role(r));
              const isShift = c.listingKind === 'shift';
              const countdown = isShift ? expiresLabel(c.shiftStartUtc, new Date(nowTick)) : null;
              const shiftNet = isShift ? netOf(c.salaryMin) : null;
              return (
                <li key={c.id}>
                  {/*
                    Η γραμμή είναι <div> κι όχι <button>, γιατί στο κινητό κρύβει
                    και δύο δικά της κουμπιά (Πέρασε / Ενδιαφέρον) — κουμπί μέσα
                    σε κουμπί δεν επιτρέπεται σε HTML.
                  */}
                  <div
                    className={`group overflow-hidden rounded-2xl bg-white shadow-sm ring-1 transition-all ${
                      isShift
                        ? 'border-l-4 border-red-600 ring-red-100 hover:shadow-md hover:ring-red-200'
                        : 'ring-gray-100 hover:shadow-md hover:ring-blue-200'
                    }`}
                  >
                  <button
                    onClick={() => {
                      // Άνοιξε απευθείας την καρτέλα (δουλεύει και σε desktop όπου δεν υπάρχει swipe)
                      if (isWorker && c.type === 'job') {
                        setViewingJobDetail(c);
                      } else if (isWorker && c.businessUserId) {
                        setViewingBusinessId(c.businessUserId);
                      } else {
                        setViewingProfileId(c.id);
                      }
                    }}
                    className="w-full flex items-start sm:items-center gap-3 sm:gap-4 p-4 transition-transform active:scale-[0.99] text-left"
                  >
                    {/* Avatar / Logo */}
                    <div className="relative h-14 w-14 sm:h-20 sm:w-20 flex-shrink-0 overflow-hidden rounded-xl sm:rounded-2xl bg-gradient-to-br from-purple-200 via-pink-200 to-rose-200 flex items-center justify-center">
                      {photo ? (
                        <img src={photo} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <span className="text-2xl sm:text-3xl font-black text-purple-700">
                          {c.name?.charAt(0)?.toUpperCase() || '?'}
                        </span>
                      )}
                      {c.isBoosted && (
                        <span className="absolute -top-0 -left-0 rounded-br-md bg-purple-500/90 px-1 py-0.5 text-[9px] font-bold text-white">
                          BOOST
                        </span>
                      )}
                    </div>

                    {/* Main info */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="text-base font-bold text-gray-900 truncate">
                          {c.name}
                        </p>
                        {c.verified && (
                          <span
                            className="inline-flex items-center rounded-full bg-blue-500/10 px-1.5 text-[10px] font-bold text-blue-600"
                            title={t('discoverPage.list.verified')}
                          >
                            ✓
                          </span>
                        )}
                        {c.isPremium && (
                          <span className="inline-flex items-center rounded-full bg-amber-100 px-1.5 text-[10px] font-bold text-amber-700">
                            {t('discoverPage.card.premiumBadge')}
                          </span>
                        )}
                        {isShift && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold text-white">
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
                            {whenLabel(c.shiftDate, new Date(nowTick))}
                          </span>
                        )}
                        {/*
                          Στο κινητό η αντίστροφη μέτρηση μπαίνει εδώ (κάτω από τον τίτλο)
                          κι όχι στη δεξιά στήλη: εκεί έτρωγε 120px από τα 375 της οθόνης
                          και τα κείμενα της βάρδιας κόβονταν με «…».
                        */}
                        {countdown && (
                          <span className="inline-flex items-center rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-bold text-red-700 ring-1 ring-red-200 sm:hidden">
                            {t('discoverPage.list.expires', { when: countdown })}
                          </span>
                        )}
                        {/* Στο κινητό η δεξιά στήλη κρύβεται, οπότε το ποσοστό έρχεται εδώ */}
                        {typeof score === 'number' && score > 0 && (
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold text-white sm:hidden ${
                              score >= 80 ? 'bg-emerald-500' : score >= 60 ? 'bg-blue-500' : 'bg-gray-500'
                            }`}
                          >
                            🎯 {score}%
                          </span>
                        )}
                      </div>
                      {specialties.length > 0 && (
                        <p className="text-xs sm:text-sm font-semibold text-blue-700 truncate" title={specialties.join(' · ')}>
                          {specialties.slice(0, 2).join(' · ')}
                          {specialties.length > 2 ? ` +${specialties.length - 2}` : ''}
                        </p>
                      )}
                      {c.companyName && (
                        <p className="text-xs sm:text-sm text-gray-600 truncate">
                          🏢 {c.companyName}
                        </p>
                      )}
                      {c.location && (
                        <p className="mt-0.5 text-xs text-gray-500 truncate">
                          📍 {c.location}
                        </p>
                      )}
                      {isShift ? (
                        <>
                          {/* Χωρίς truncate: ώρες κι αμοιβή είναι το νόημα της βάρδιας — καλύτερα δύο σειρές παρά «…» */}
                          <p className="mt-0.5 text-xs font-semibold text-gray-700 leading-snug">
                            🕒 {c.shiftStartTime}–{c.shiftEndTime} ·{' '}
                            {durationLabel({
                              shift_start_time: c.shiftStartTime,
                              shift_end_time: c.shiftEndTime,
                              shift_days: c.shiftDays,
                              shift_positions: c.shiftPositions,
                            })}
                          </p>
                          {c.salaryMin && (
                            <p className="mt-0.5 text-xs font-semibold text-emerald-600 leading-snug">
                              {t('discoverPage.list.gross', { v: c.salaryMin })}
                              {shiftNet ? ` · ${t('discoverPage.list.netApprox', { v: shiftNet })}` : ''}
                            </p>
                          )}
                        </>
                      ) : (
                        (c.salary || c.experience) && (
                          <p className="mt-0.5 text-xs font-semibold text-emerald-600 truncate">
                            {c.salary || c.experience}
                          </p>
                        )
                      )}
                    </div>

                    {/* Right column: AI score + chevron — μόνο από tablet κι επάνω */}
                    <div className="hidden sm:flex flex-col items-end gap-1.5 flex-shrink-0">
                      {countdown && (
                        <span
                          className="hidden sm:inline-flex items-center rounded-full bg-red-50 px-2.5 py-0.5 text-[11px] font-bold text-red-700 ring-1 ring-red-200"
                          title={t('discoverPage.list.expiresTitle')}
                        >
                          {t('discoverPage.list.expires', { when: countdown })}
                        </span>
                      )}
                      {typeof score === 'number' && score > 0 && (
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold text-white shadow-sm ${
                            score >= 80
                              ? 'bg-emerald-500'
                              : score >= 60
                                ? 'bg-blue-500'
                                : 'bg-gray-500'
                          }`}
                          title={t('discoverPage.list.matchTitle')}
                        >
                          🎯 {score}%
                        </span>
                      )}
                      <span
                        aria-hidden="true"
                        className="text-gray-300 text-2xl leading-none group-hover:text-blue-400 transition-colors"
                      >
                        ›
                      </span>
                    </div>
                  </button>

                  {/* Γρήγορες ενέργειες — μόνο στο κινητό, όπως στη λίστα του v5 */}
                  <div className="flex items-center gap-2 border-t border-gray-100 px-4 py-3 sm:hidden">
                    <button
                      type="button"
                      onClick={() => listAction(c, 'skip')}
                      disabled={actionLoading}
                      aria-label={t('discoverPage.list.skip')}
                      className="inline-flex h-10 w-12 flex-shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-500 transition-transform active:scale-90 disabled:opacity-50"
                    >
                      <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => listAction(c, 'like')}
                      disabled={actionLoading || c.swipeStatus === 'like'}
                      className="flex-1 rounded-full bg-emerald-600 py-2.5 text-sm font-bold text-white transition-transform active:scale-95 disabled:bg-gray-300"
                    >
                      {c.swipeStatus === 'like' ? t('discoverPage.list.declared') : t('discoverPage.list.interest')}
                    </button>
                  </div>
                  </div>
                </li>
              );
            })}
          </ul>
          )}
          {filteredCandidates.length > 0 && totalListPages > 1 && (
            <nav className="mt-6 flex items-center justify-center gap-1.5" aria-label={t('discoverPage.list.pagination')}>
              <button
                type="button"
                onClick={() => setListPage((p) => Math.max(1, p - 1))}
                disabled={listPage <= 1}
                className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {t('discoverPage.list.prev')}
              </button>
              {Array.from({ length: totalListPages }, (_, i) => i + 1)
                .filter((n) => n === 1 || n === totalListPages || Math.abs(n - listPage) <= 1)
                .reduce<number[]>((acc, n) => {
                  if (acc.length && n - acc[acc.length - 1] > 1) acc.push(-1); // gap marker
                  acc.push(n);
                  return acc;
                }, [])
                .map((n, i) =>
                  n === -1 ? (
                    <span key={`gap-${i}`} className="px-1 text-gray-400">…</span>
                  ) : (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setListPage(n)}
                      aria-current={n === listPage ? 'page' : undefined}
                      className={`min-w-[2.25rem] rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${
                        n === listPage
                          ? 'bg-blue-600 text-white shadow-sm'
                          : 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      {n}
                    </button>
                  ),
                )}
              <button
                type="button"
                onClick={() => setListPage((p) => Math.min(totalListPages, p + 1))}
                disabled={listPage >= totalListPages}
                className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {t('discoverPage.list.next')}
              </button>
            </nav>
          )}
          </FilteredListLayout>
        </div>
      )}

      {/* SWIPE VIEW — single card (ΜΟΝΟ σε mobile) */}
      {discoverTab === 'discover' && !noCandidates && currentCandidate && discoverView === 'swipe' && (() => {
        const isJobCard = currentCandidate.type === 'job';
        /*
          Στους εργαζόμενους η φωτογραφία γεμίζει ΟΛΟ το πάνω πλαίσιο της κάρτας,
          όχι μικρό στρογγυλό avatar στη μέση. Στις αγγελίες κρατάμε το λογότυπο
          στρογγυλό, γιατί ένα λογότυπο σε full-bleed κόβεται και παραμορφώνεται.
        */
        const cover = currentCandidate.coverPhoto || (isJobCard ? undefined : currentCandidate.photoUrl);
        const avatar = currentCandidate.photoUrl || currentCandidate.companyLogo;
        const isShift = currentCandidate.listingKind === 'shift';
        const countdown = isShift ? expiresLabel(currentCandidate.shiftStartUtc, new Date(nowTick)) : null;
        const shiftNet = isShift ? netOf(currentCandidate.salaryMin) : null;
        const score = typeof currentCandidate.matchPercent === 'number'
          ? currentCandidate.matchPercent
          : aiMatchScores[currentCandidate.id];
        const hasNext = !!candidates[currentIndex + 1];
        /*
          Το -mb-5 ακυρώνει μέρος του κάτω κενού που βάζει το layout του πίνακα
          ελέγχου (80px, ώστε να μην κρύβονται τα περιεχόμενα πίσω από την κάτω
          μπάρα των 54px). Στο swipe η οθόνη είναι ακριβώς μία «σελίδα», οπότε
          αυτό το περίσσευμα έκανε τη σελίδα να κυλάει λίγα pixel και η κάρτα
          τρανταζόταν κατά το σύρσιμο. Αφορά μόνο αυτή την προβολή.
        */
        return (

      <div className="mx-auto -mb-5 max-w-lg select-none lg:hidden">
        {/*
          Η κάρτα παίρνει όσο ύψος περισσεύει από την οθόνη (αφαιρώντας header,
          διακόπτη Swipe/Λίστα, κουμπιά, βοηθητικό κείμενο και κάτω μπάρα).

          Το 295 είναι το άθροισμα όλων αυτών. Ό,τι βρίσκεται κάτω από την κάρτα
          έχει σταθερό ύψος, οπότε το περιθώριο ασφαλείας ως την κάτω μπάρα
          (8px) βγαίνει το ίδιο σε κάθε μέγεθος οθόνης. Ήταν 324 και άφηνε 29px
          αχρησιμοποίητα — η κάρτα φαινόταν μαζεμένη, ειδικά στους εργαζόμενους
          όπου η φωτογραφία είναι κάθετη και κοβόταν πολύ.

          Με clamp δεν γίνεται ποτέ πιο κοντή από 260px ούτε πιο ψηλή από 680px,
          ώστε να δουλεύει και σε μικρά κινητά και σε tablet.
        */}
        <div className="relative" style={{ height: 'clamp(260px, calc(100dvh - 295px), 680px)' }}>
          {/* Φάντασμα της επόμενης κάρτας — δίνει την αίσθηση του «σωρού» */}
          {hasNext && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-3 top-3 bottom-0 rounded-[26px] border border-slate-200 bg-white opacity-60 shadow-lg"
            />
          )}
        {/*
          touch-pan-y κι όχι touch-none: η κάρτα πιάνει σχεδόν όλη την οθόνη στο κινητό,
          οπότε με `none` το δάχτυλο δεν μπορούσε να κυλήσει τη σελίδα και τα κουμπιά από
          κάτω ήταν απρόσιτα. Η απόφαση swipe κοιτά μόνο οριζόντια μετατόπιση, άρα το
          κάθετο σύρσιμο μπορεί να πάει με ασφάλεια στο browser (το onPointerCancel
          μηδενίζει ήδη τη μετατόπιση όταν το αναλαμβάνει εκείνο).
        */}
        <Card
          className="relative flex h-full flex-col overflow-hidden rounded-[26px] border-slate-200 shadow-2xl touch-pan-y"
          onPointerDown={(e) => {
            const target = e.target as HTMLElement;
            if (target.closest('button, a, [data-no-drag]')) return;
            dragRef.current = { startX: e.clientX, startY: e.clientY, moved: false };
            setDragging(true);
          }}
          onPointerMove={(e) => {
            if (!dragging) return;
            const dx = e.clientX - dragRef.current.startX;
            const dy = e.clientY - dragRef.current.startY;
            if (Math.abs(dx) > 6 || Math.abs(dy) > 6) dragRef.current.moved = true;
            setOffsetX(dx);
            setOffsetY(dy);
          }}
          onPointerUp={() => {
            if (!dragging) return;
            setDragging(false);
            const { moved } = dragRef.current;
            if (Math.abs(offsetX) > 100) {
              const dir = offsetX > 0 ? 'right' : 'left';
              setExitDir(dir);
              setTimeout(() => {
                handleAction(dir === 'right' ? 'like' : 'skip');
                setOffsetX(0);
                setOffsetY(0);
                setExitDir(null);
              }, 220);
            } else if (!moved) {
              // Tap → open profile
              if (isWorker && currentCandidate.type === 'job') {
                setViewingJobDetail(currentCandidate);
              } else if (isWorker && currentCandidate.businessUserId) {
                setViewingBusinessId(currentCandidate.businessUserId);
              } else {
                setViewingProfileId(currentCandidate.id);
              }
              setOffsetX(0);
              setOffsetY(0);
            } else {
              setOffsetX(0);
              setOffsetY(0);
            }
          }}
          onPointerCancel={() => {
            setDragging(false);
            setOffsetX(0);
            setOffsetY(0);
          }}
          style={{
            transform:
              exitDir === 'right'
                ? 'translate(130vw, 0) rotate(40deg)'
                : exitDir === 'left'
                  ? 'translate(-130vw, 0) rotate(-40deg)'
                  : `translate(${offsetX}px, ${offsetY * 0.5}px) rotate(${offsetX / 22}deg)`,
            transition: dragging ? 'none' : 'transform 220ms ease-out',
            cursor: dragging ? 'grabbing' : 'grab',
          }}
        >
          {/*
            ── ΕΙΚΟΝΑ (πάνω μέρος της κάρτας) ──
            3/5 του ύψους, όπως στο app2/version5. Με το μισό (h-1/2) το κάδρο
            έβγαινε τόσο στενό που σε κατακόρυφες φωτογραφίες φαινόταν μόνο
            μέτωπο και μάτια — το πρόσωπο κοβόταν πάνω και κάτω.
          */}
          <div
            className={`relative h-3/5 flex-shrink-0 overflow-hidden ${
              cover
                ? ''
                : isJobCard
                  ? 'bg-gradient-to-br from-blue-500 via-indigo-600 to-purple-700'
                  : 'bg-gradient-to-br from-pink-500 via-rose-500 to-red-500'
            }`}
          >
            {cover ? (
              <>
                {isJobCard ? (
                  <img src={cover} alt="" draggable={false} className="h-full w-full object-cover" />
                ) : (
                  /*
                    Φωτογραφία εργαζόμενου: γεμίζει ΟΛΟ το πλαίσιο από άκρη σε
                    άκρη, χωρίς θολές μπάρες. Κεντραρισμένη, όπως στο
                    app2/version5. Το παλιό «25% από πάνω» τραβούσε το κάδρο
                    στο μέτωπο και έκοβε το πρόσωπο.
                  */
                  <img src={cover} alt="" draggable={false} className="h-full w-full object-cover" />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-black/15" />
              </>
            ) : (
              <div className="flex h-full items-center justify-center">
                {avatar ? (
                  <img
                    src={avatar}
                    alt=""
                    draggable={false}
                    className="h-28 w-28 rounded-full border-4 border-white/40 bg-white object-cover shadow-2xl"
                  />
                ) : (
                  <span className="text-8xl drop-shadow-lg" aria-hidden="true">{isJobCard ? '💼' : '👤'}</span>
                )}
              </div>
            )}

            {/* Σφραγίδες swipe */}
            <div
              className="pointer-events-none absolute top-8 left-8 z-20 rounded-2xl border-4 border-emerald-400 px-4 py-1.5 text-2xl font-black text-emerald-400 -rotate-[20deg]"
              style={{ opacity: Math.max(0, Math.min(1, offsetX / 100)) }}
            >
              LIKE
            </div>
            <div
              className="pointer-events-none absolute top-8 right-8 z-20 rounded-2xl border-4 border-rose-400 px-4 py-1.5 text-2xl font-black text-rose-400 rotate-[20deg]"
              style={{ opacity: Math.max(0, Math.min(1, -offsetX / 100)) }}
            >
              NOPE
            </div>

            {/* Πάνω δεξιά: έκτακτη βάρδια / boost / verified */}
            <div className="absolute top-4 right-4 z-10 flex flex-col items-end gap-1.5">
              {isShift && (
                <span className="inline-flex items-center gap-1 rounded-full bg-red-600 px-3 py-1 text-[11px] font-bold text-white shadow-lg">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
                  {whenLabel(currentCandidate.shiftDate, new Date(nowTick))}
                </span>
              )}
              {countdown && (
                <span className="rounded-full bg-black/45 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur-sm">
                  {t('discoverPage.list.expires', { when: countdown })}
                </span>
              )}
              {currentCandidate.isBoosted && (
                <span className="rounded-full bg-amber-500/90 px-2.5 py-1 text-[11px] font-bold text-white shadow">{t('discoverPage.card.boosted')}</span>
              )}
              {currentCandidate.verified && (
                <span className="rounded-full bg-emerald-500/90 px-2.5 py-1 text-[11px] font-bold text-white shadow">{t('discoverPage.card.verified')}</span>
              )}
              {/*
                «Άμεσα» = ο ίδιος ο εργαζόμενος έχει δηλώσει στο προφίλ του ότι
                μπορεί να ξεκινήσει αμέσως (availability = 'immediate'). Δεν είναι
                εκτίμηση δική μας. Στις αγγελίες δεν υπάρχει αντίστοιχο πεδίο,
                γι' αυτό δεν εμφανίζεται εκεί.
              */}
              {!isJobCard && currentCandidate.availability === 'immediate' && (
                <span
                  className="inline-flex animate-pulse items-center gap-1 rounded-full bg-red-500 px-3 py-1 text-[11px] font-bold text-white shadow-lg"
                  title={t('discoverPage.card.immediateTitle')}
                >
                  {t('discoverPage.card.immediate')}
                </span>
              )}
            </div>

            {/* Κάτω αριστερά: πόσο πρόσφατη είναι η αγγελία */}
            {isJobCard && !isShift && currentCandidate.createdAt && (
              <span className="absolute bottom-4 left-4 z-10 rounded-full bg-black/40 px-3 py-1 text-[11px] font-semibold text-white backdrop-blur-sm">
                🕐 {timeAgo(currentCandidate.createdAt, t, locale)}
              </span>
            )}

            {/*
              Κάτω αριστερά στα προφίλ εργαζομένων: πόσοι διαφορετικοί άνθρωποι
              άνοιξαν σήμερα το προφίλ. Είναι πραγματικός αριθμός από τη βάση
              (profile_views). Αν δεν το είδε κανείς σήμερα, το ματάκι ΔΕΝ
              εμφανίζεται καθόλου — δεν δείχνουμε ποτέ «0» ούτε νούμερο-βιτρίνα.
            */}
            {!isJobCard && (currentCandidate.viewsToday ?? 0) > 0 && (
              <span className="absolute bottom-4 left-4 z-10 inline-flex items-center gap-1 rounded-full bg-black/40 px-3 py-1 text-[11px] font-semibold text-white backdrop-blur-sm">
                {t('discoverPage.card.viewsToday', { n: currentCandidate.viewsToday ?? 0 })}
              </span>
            )}

            {/* Κάτω δεξιά: ποσοστό ταιριάσματος */}
            {typeof score === 'number' && score > 0 && (
              <span
                className={`absolute bottom-4 right-4 z-10 rounded-full px-3 py-1 text-[11px] font-bold text-white shadow-lg backdrop-blur-sm ${
                  score >= 80 ? 'bg-emerald-500/90' : score >= 60 ? 'bg-blue-500/90' : 'bg-black/45'
                }`}
                title={t('discoverPage.list.matchTitle')}
              >
                🎯 {score}%
              </span>
            )}
          </div>

          {/*
            ── ΠΛΗΡΟΦΟΡΙΕΣ (κάτω μέρος) ──
            Σκόπιμα ΔΕΝ είναι flex column: σε flex στήλη τα <p> με truncate
            συμπιέζονταν σε ύψος 0 και εξαφανίζονταν η εταιρεία κι η περιοχή.

            Το touch-pan-y είναι απαραίτητο για να πιάνει το σύρσιμο ΚΑΙ εδώ:
            επειδή αυτό το κουτί κυλάει κάθετα, χωρίς αυτό ο browser του κινητού
            θεωρούσε δική του κάθε κίνηση του δαχτύλου και ακύρωνε το swipe, οπότε
            η κάρτα έφευγε μόνο αν την έσερνες πάνω στη φωτογραφία. Με pan-y η
            κάθετη κύλιση μένει στον browser και η οριζόντια έρχεται σε εμάς.
          */}
          <div className="min-h-0 flex-1 touch-pan-y overflow-y-auto p-5">
            <div className="flex items-start gap-1.5">
              <h2 className="min-w-0 flex-1 text-xl font-extrabold leading-tight text-gray-900">
                {currentCandidate.name}
              </h2>
              {currentCandidate.isPremium && <PremiumTick size="lg" />}
            </div>

            {currentCandidate.companyName && (
              <p className="mt-0.5 truncate text-sm font-medium text-gray-500">🏢 {currentCandidate.companyName}</p>
            )}
            {currentCandidate.location && (
              <p className="mt-0.5 truncate text-sm text-gray-500">📍 {currentCandidate.location}</p>
            )}

            {isShift ? (
              <>
                <p className="mt-2 text-sm font-semibold text-gray-700">
                  🕒 {currentCandidate.shiftStartTime}–{currentCandidate.shiftEndTime} ·{' '}
                  {durationLabel({
                    shift_start_time: currentCandidate.shiftStartTime,
                    shift_end_time: currentCandidate.shiftEndTime,
                    shift_days: currentCandidate.shiftDays,
                    shift_positions: currentCandidate.shiftPositions,
                  })}
                </p>
                {currentCandidate.salaryMin && (
                  <p className="mt-1 text-xl font-bold text-emerald-600">
                    {t('discoverPage.list.gross', { v: currentCandidate.salaryMin })}
                    {shiftNet && (
                      <span className="ml-1 text-xs font-semibold text-emerald-700/70">
                        {t('discoverPage.list.netApprox', { v: shiftNet })}
                      </span>
                    )}
                  </p>
                )}
              </>
            ) : (
              (currentCandidate.salary || currentCandidate.experience) && (
                <p className="mt-2 text-xl font-bold text-emerald-600">
                  {/* Το 💰 μπαίνει μόνο σε αμοιβή — όχι στα «χρόνια εμπειρίας». */}
                  {currentCandidate.salary ? `💰 ${currentCandidate.salary}` : currentCandidate.experience}
                </p>
              )
            )}

            {/*
              Η περιγραφή ΔΕΝ μπαίνει στην κάρτα του swipe: έτρωγε χώρο από τα
              βασικά (ώρες, αμοιβή, ειδικότητες). Φαίνεται ολόκληρη μόλις ανοίξει
              κανείς την καρτέλα — «Περιγραφή θέσης» στην αγγελία, «Σχετικά» στο προφίλ.
            */}

            {/* Ετικέτες: ειδικότητες + παροχές */}
            <div className="flex flex-wrap gap-1.5 pt-3">
              {(currentCandidate.tags || []).slice(0, 4).map((tag) => (
                <span key={tag} className="rounded-full bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-700">
                  {labels.role(tag)}
                </span>
              ))}
              {currentCandidate.housingProvided && (
                <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">{t('discoverPage.card.housing')}</span>
              )}
              {currentCandidate.mealsProvided && (
                <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">{t('discoverPage.card.meals')}</span>
              )}
            </div>

            {/* Κατάσταση + chat όταν υπάρχει match */}
            {(currentCandidate.isMatched || currentCandidate.swipeStatus) && (
              <div className="mt-3">
                <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                  currentCandidate.isMatched
                    ? 'bg-blue-50 text-blue-700 border border-blue-200'
                    : currentCandidate.swipeStatus === 'like'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-gray-100 text-gray-500 border border-gray-200'
                }`}>
                  {currentCandidate.isMatched ? t('discoverPage.card.matchedStatus') : currentCandidate.swipeStatus === 'like' ? t('discoverPage.card.likedStatus') : t('discoverPage.card.viewedStatus')}
                </span>
              </div>
            )}

            {currentCandidate.isMatched && (
              <a
                data-no-drag
                onClick={(e) => e.stopPropagation()}
                href="/dashboard/messages"
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-3 text-sm font-semibold text-white hover:bg-blue-700"
              >
                {t('discoverPage.card.openChat')}
              </a>
            )}
          </div>
        </Card>
        </div>

        {/* Bottom action bar — ❌ Πέρασε | 📁 Αποθήκευση | ✓ Ενδιαφέρομαι */}
        {!currentCandidate.isMatched && (
          <div className="mt-3 flex items-center justify-center gap-6" data-no-drag>
            {/* Skip */}
            <button
              data-no-drag
              onClick={(e) => { e.stopPropagation(); handleAction('skip'); }}
              disabled={actionLoading}
              aria-label={t('discoverPage.list.skip')}
              title={t('discoverPage.list.skip')}
              className="h-14 w-14 inline-flex items-center justify-center rounded-full bg-white shadow-lg ring-1 ring-gray-200 text-rose-500 hover:text-white hover:bg-rose-500 hover:ring-rose-500 active:scale-90 transition-all disabled:opacity-50"
            >
              <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>

            {/* Save (folder, filled blue with bounce animation) */}
            <button
              data-no-drag
              onClick={(e) => {
                e.stopPropagation();
                saveItem(currentCandidate.id, currentCandidate.type === 'job' ? 'job' : 'worker');
                setSavedBounce(true);
                setTimeout(() => setSavedBounce(false), 600);
              }}
              aria-label={t('discoverPage.card.save')}
              title={t('discoverPage.card.save')}
              className={`h-12 w-12 inline-flex items-center justify-center rounded-full bg-white text-blue-600 shadow-lg ring-1 ring-gray-200 hover:bg-blue-600 hover:text-white hover:ring-blue-600 active:scale-90 transition-all ${savedBounce ? 'animate-savedBounce' : ''}`}
            >
              <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M19.5 21a3 3 0 0 0 3-3v-9a3 3 0 0 0-3-3h-5.379a.75.75 0 0 1-.53-.22L11.47 3.66A2.25 2.25 0 0 0 9.879 3H4.5a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h15Z" />
              </svg>
            </button>

            {/* Like */}
            <button
              data-no-drag
              onClick={(e) => { e.stopPropagation(); handleAction('like'); }}
              disabled={actionLoading || currentCandidate.swipeStatus === 'like'}
              aria-label={t('discoverPage.card.like')}
              title={t('discoverPage.card.like')}
              className={`h-16 w-16 inline-flex items-center justify-center rounded-full text-white shadow-xl active:scale-90 transition-all ${
                currentCandidate.swipeStatus === 'like'
                  ? 'bg-gray-300 cursor-not-allowed'
                  : 'bg-gradient-to-br from-emerald-400 to-emerald-600 hover:from-emerald-500 hover:to-emerald-700'
              }`}
            >
              <svg className="h-8 w-8" fill="currentColor" viewBox="0 0 24 24">
                <path d="M11.645 20.91l-.007-.003-.022-.012a15.247 15.247 0 0 1-.383-.218 25.18 25.18 0 0 1-4.244-3.17C4.688 15.36 2.25 12.174 2.25 8.25 2.25 5.322 4.714 3 7.688 3A5.5 5.5 0 0 1 12 5.052 5.5 5.5 0 0 1 16.313 3c2.973 0 5.437 2.322 5.437 5.25 0 3.925-2.438 7.111-4.739 9.256a25.175 25.175 0 0 1-4.244 3.17 15.247 15.247 0 0 1-.383.219l-.022.012-.007.004-.003.001a.752.752 0 0 1-.704 0l-.003-.001Z" />
              </svg>
            </button>
          </div>
        )}

        {/*
          Hint — σκόπιμα σύντομο ώστε να χωράει σε ΜΙΑ γραμμή ακόμη και σε οθόνη
          375px. Με τις παλιές αγγλικές διευκρινίσεις «(skip)»/«(like)» έπιανε δύο
          γραμμές στα μικρά κινητά κι έσπρωχνε τα κουμπιά πίσω από την κάτω μπάρα.
        */}
        <p className="mt-2 text-center text-[11px] text-gray-400">
          {t('discoverPage.card.hint')}
        </p>
      </div>
        );
      })()}
        </div>{/* /flex-1 */}
      </div>{/* /lg:flex */}

      {/* Worker Profile Slide-over Panel */}
      {viewingProfileId && (
        <WorkerProfilePanel
          workerId={viewingProfileId}
          onClose={() => setViewingProfileId(null)}
          onLike={(id) => actOnProfileId(id, 'like')}
          onSkip={(id) => actOnProfileId(id, 'skip')}
        />
      )}

      {viewingBusinessId && (
        <BusinessProfilePanel
          businessUserId={viewingBusinessId}
          onClose={() => setViewingBusinessId(null)}
          onLike={() => {
            // Βρες την υποψηφιότητα ΑΥΤΗΣ της επιχείρησης, όχι της τρέχουσας κάρτας.
            const c = candidates.find((x) => x.businessUserId === viewingBusinessId);
            if (c) void listAction(c, 'like');
            else void handleAction('like');
          }}
          onSkip={() => {
            const c = candidates.find((x) => x.businessUserId === viewingBusinessId);
            if (c) void listAction(c, 'skip');
            else void handleAction('skip');
          }}
        />
      )}

      {viewingJobDetail && (
        <JobDetailPanel
          jobId={viewingJobDetail.id}
          jobData={viewingJobDetail}
          onClose={() => setViewingJobDetail(null)}
          /* Ίδιο σφάλμα με το πάνελ εργαζομένου, στην πλευρά του εργαζομένου:
             το handleAction ενεργεί στην τρέχουσα κάρτα, ενώ ο χρήστης έχει
             ανοίξει ΣΥΓΚΕΚΡΙΜΕΝΗ αγγελία από τη λίστα. Ενεργούμε σε αυτήν. */
          onLike={() => void actOnProfileId(viewingJobDetail.id, 'like')}
          onSkip={() => void actOnProfileId(viewingJobDetail.id, 'skip')}
          isMatched={viewingJobDetail.isMatched}
          swipeStatus={viewingJobDetail.swipeStatus}
        />
      )}
    </div>
  );
}
