'use client';

import { useT } from '@/i18n/locale-provider';

const ACCENT = {
  emerald: {
    band: 'from-emerald-600 via-teal-600 to-cyan-600',
    marquee: 'text-emerald-300',
  },
  blue: {
    band: 'from-blue-600 via-indigo-700 to-purple-700',
    marquee: 'text-blue-300',
  },
} as const;

export function BrowseHero({
  accent,
  icon,
  headlineKey,
  subtitleKey,
}: {
  accent: keyof typeof ACCENT;
  /** Ποιο πραγματικό μέγεθος δείχνει ο μεγάλος αριθμός */
  metric: 'jobs' | 'workers';
  icon: string;
  /**
   * Κλειδιά i18n αντί για έτοιμο κείμενο: το BrowseHero καλείται και από
   * server components (σελίδες με `export const metadata`), που δεν έχουν
   * πρόσβαση σε useT() — η μετάφραση γίνεται εδώ μέσα, στο client component.
   */
  nounOneKey: string;
  nounManyKey: string;
  headlineKey: string;
  subtitleKey: string;
}) {
  const t = useT();
  const headline = t(headlineKey);
  const subtitle = t(subtitleKey);
  const a = ACCENT[accent];
  return (
    <div className={`overflow-hidden rounded-3xl bg-gradient-to-br ${a.band} text-white shadow-xl`}>
      <div className="px-5 py-6 sm:px-8 sm:py-8">
        <h1 className="text-2xl font-black leading-tight sm:text-3xl lg:text-4xl">
          {icon} {headline}
        </h1>
        <p className="mt-1.5 text-sm text-white/85 sm:text-base">{subtitle}</p>
      </div>
    </div>
  );
}
