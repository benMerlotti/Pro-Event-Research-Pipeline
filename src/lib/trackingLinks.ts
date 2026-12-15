// Outreach tracking links, shared by the Track Leads lead dropdown and the server (the MCP get_lead tool can import it too).
//
// The utm tags must match what the Website Traffic report reads:
//   utm_campaign=sales-outreach  marks outreach
//   utm_content=<rep>            credits the rep (e.g. "benmerlotti")
//   utm_term=<lead>              identifies the lead (e.g. "acme-expo-2026")
// Per-lead links only add utm_term, so rep credit works exactly as before.

export const OUTREACH_CAMPAIGN = 'sales-outreach';

export interface TrackingPage {
  label: string;
  url: string;
}

export interface TrackingSite {
  name: string;
  pages: TrackingPage[];
}

export const TRACKING_SITES: TrackingSite[] = [
  {
    name: 'Druid Productions',
    pages: [
      { label: 'Homepage', url: 'https://druid-productions.com/' },
      { label: 'Portfolio', url: 'https://druid-productions.com/portfolio' },
      { label: 'Services', url: 'https://druid-productions.com/services' },
      { label: 'Trade shows', url: 'https://druid-productions.com/trade-shows' },
      { label: 'Corporate events', url: 'https://druid-productions.com/corporate-events' },
      { label: 'Cities', url: 'https://druid-productions.com/cities' },
      { label: 'About', url: 'https://druid-productions.com/about' },
      { label: 'Contact', url: 'https://druid-productions.com/contact' },
    ],
  },
  {
    name: 'ClipTrade',
    pages: [
      { label: 'Homepage', url: 'https://www.cliptrade.io/landing' },
      { label: 'About', url: 'https://www.cliptrade.io/about' },
      { label: 'About (organizers)', url: 'https://www.cliptrade.io/about/organizers' },
      { label: 'About (exhibitors)', url: 'https://www.cliptrade.io/about/exhibitors' },
      { label: 'Pricing (show organizers)', url: 'https://www.cliptrade.io/pricing' },
      { label: 'Pricing (exhibitors)', url: 'https://www.cliptrade.io/pricing-exhibitors' },
      { label: 'Pitch deck', url: 'https://www.cliptrade.io/pitchdeck' },
    ],
  },
];

/** "Ben Merlotti" → "benmerlotti". Falls back to username, then the email's local part. */
export function repTag(profile: { displayName?: string; username?: string; email?: string } | null | undefined): string {
  const raw = profile?.displayName || profile?.username || profile?.email?.split('@')[0] || '';
  const base = raw.includes('@') ? raw.split('@')[0] : raw;
  return base
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** "Acme Expo & Conference 2026" → "acme-expo-conference-2026" (max 60 chars). */
export function leadTag(leadName: string | null | undefined): string {
  return (leadName || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

/** Tags a page URL for outreach. Pass `lead` (a leadTag) to make the link specific to one lead. */
export function trackingUrl(pageUrl: string, rep: string, lead?: string): string {
  const url = new URL(pageUrl);
  url.searchParams.set('utm_source', 'email');
  url.searchParams.set('utm_medium', 'email');
  url.searchParams.set('utm_campaign', OUTREACH_CAMPAIGN);
  url.searchParams.set('utm_content', rep);
  if (lead) url.searchParams.set('utm_term', lead);
  return url.toString();
}

export interface LeadTrackingLink {
  site: string;
  page: string;
  url: string;
}

/** Every outreach page, tagged for this rep and this lead. */
export function leadTrackingLinks(rep: string, leadName: string): LeadTrackingLink[] {
  const lead = leadTag(leadName);
  return TRACKING_SITES.flatMap(site =>
    site.pages.map(page => ({ site: site.name, page: page.label, url: trackingUrl(page.url, rep, lead) }))
  );
}
