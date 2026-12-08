export function normalizeDomain(url: string): string {
  if (!url) return '';
  try {
    const withProtocol = url.startsWith('http') ? url : `https://${url}`;
    const { hostname } = new URL(withProtocol);
    return hostname.replace(/^www\./, '').toLowerCase().trim();
  } catch {
    return url.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].trim();
  }
}

function extractYear(name: string): string | null {
  const match = name.match(/\b(20\d{2})\b/);
  return match ? match[1] : null;
}

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(20\d{2})\b/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isLeadMatch(
  a: { eventName: string; website?: string; isClient?: boolean; status?: string; isSold?: boolean; eventDate?: string },
  b: { eventName: string; website?: string; isClient?: boolean; status?: string; isSold?: boolean; eventDate?: string }
): boolean {
  const isAClient = a.isClient || a.status === 'Sold' || a.isSold;
  const isBClient = b.isClient || b.status === 'Sold' || b.isSold;
  const isClientInvolved = isAClient || isBClient;

  const yearA = extractYear(a.eventName);
  const yearB = extractYear(b.eventName);

  // If neither is a client, and both names have explicit differing years,
  // it's a different year edition — not a match (allowing future years to be claimed once past is expired).
  // If one IS a sold client, we protect the account manager across future recurring show editions.
  if (!isClientInvolved && yearA && yearB && yearA !== yearB) return false;

  const domainA = normalizeDomain(a.website || '');
  const domainB = normalizeDomain(b.website || '');

  const sharedPlatforms = ['eventbrite.com', 'meetup.com', 'eventbee.com'];
  const domainIsUnique = domainA && !sharedPlatforms.includes(domainA);

  if (domainIsUnique && domainA === domainB) return true;

  const nameA = normalizeName(a.eventName);
  const nameB = normalizeName(b.eventName);
  if (nameA && nameB && nameA === nameB) return true;

  // Partial match — catches "CES" vs "CES Trade Show"
  if (nameA && nameB && (nameA.includes(nameB) || nameB.includes(nameA))) return true;

  return false;
}

const THREE_MONTHS_MS = 3 * 30 * 24 * 60 * 60 * 1000;

export function parseEventEndDate(dateStr?: string, eventName?: string): Date | null {
  if (dateStr && typeof dateStr === 'string' && dateStr.trim()) {
    const raw = dateStr.trim();

    // 1. "October 14–17, 2026" or "October 14 - 17, 2026"
    const compactMatch = raw.match(/^([A-Za-z]+)\s+\d+[\s–—-]+\s*(\d{1,2}),?\s*(\d{4})/);
    if (compactMatch) {
      const month = compactMatch[1];
      const endDay = compactMatch[2];
      const year = compactMatch[3];
      const d = new Date(`${month} ${endDay}, ${year} 23:59:59`);
      if (!isNaN(d.getTime())) return d;
    }

    // 2. Date ranges split by dash/en-dash: "March 15 – March 17, 2026" or "2025-03-15 – 2025-03-17"
    if (raw.includes('–') || raw.includes('—') || (raw.includes(' - ') && !raw.match(/^\d{4}-\d{2}-\d{2}$/))) {
      const parts = raw.split(/\s*[–—]\s*|\s+-\s+/);
      const endPart = parts[parts.length - 1].trim();
      const yearMatch = raw.match(/\b(20\d{2})\b/);
      const testStr = (yearMatch && !endPart.match(/\b(20\d{2})\b/))
        ? `${endPart}, ${yearMatch[1]}`
        : endPart;
      
      const d = new Date(testStr.includes('T') ? testStr : `${testStr} 23:59:59`);
      if (!isNaN(d.getTime())) return d;
    }

    // 3. Single standard date "2025-04-20" or "April 20, 2025"
    const singleIso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (singleIso) {
      const d = new Date(`${raw}T23:59:59`);
      if (!isNaN(d.getTime())) return d;
    }

    // 4. General Date constructor parse
    const directDate = new Date(raw.includes(':') ? raw : `${raw} 23:59:59`);
    if (!isNaN(directDate.getTime())) {
      return directDate;
    }

    // 5. Month & Year only, e.g. "March 2025" -> end of month
    const monthYear = raw.match(/^([A-Za-z]+)\s+(\d{4})$/);
    if (monthYear) {
      const testDate = new Date(`${monthYear[1]} 1, ${monthYear[2]}`);
      if (!isNaN(testDate.getTime())) {
        return new Date(testDate.getFullYear(), testDate.getMonth() + 1, 0, 23, 59, 59);
      }
    }
  }

  // Fallback to year from event name if available
  if (eventName) {
    const yearMatch = eventName.match(/\b(20\d{2})\b/);
    if (yearMatch) {
      return new Date(Number(yearMatch[1]), 11, 31, 23, 59, 59);
    }
  }

  return null;
}

export function isEventShowDatePassed(dateStr?: string, eventName?: string): boolean {
  const endDate = parseEventEndDate(dateStr, eventName);
  if (!endDate) return false;
  return endDate.getTime() < Date.now();
}

export function isClaimExpired(
  claimOrClaimedAt: any,
  eventDate?: string,
  eventName?: string
): boolean {
  // If a claim object is passed:
  if (
    claimOrClaimedAt &&
    typeof claimOrClaimedAt === 'object' &&
    ('claimedAt' in claimOrClaimedAt || 'status' in claimOrClaimedAt || 'isSold' in claimOrClaimedAt || 'eventDate' in claimOrClaimedAt)
  ) {
    const claim = claimOrClaimedAt;

    // 1. Sold shows are Clients — they NEVER expire. Permanent ownership reserved for the account manager.
    if (claim.status === 'Sold' || claim.isSold === true || claim.isClient === true) {
      return false;
    }

    // 2. Retired leads remain closed unless reactivated.
    if (claim.status === 'Retired') {
      return false;
    }

    // 3. If show date has passed and event is not sold, claim is RELEASED!
    const dateToTest = claim.eventDate || eventDate;
    const nameToTest = claim.eventName || eventName;
    if (isEventShowDatePassed(dateToTest, nameToTest)) {
      return true;
    }

    // 4. Fallback 3-month claim inactivity expiration if no event date is present
    if (!dateToTest && claim.claimedAt) {
      const claimedDate = claim.claimedAt.toDate ? claim.claimedAt.toDate() : new Date(claim.claimedAt);
      if (Date.now() - claimedDate.getTime() > THREE_MONTHS_MS) {
        return true;
      }
    }

    return false;
  }

  // If a raw timestamp was passed directly:
  const rawDate = claimOrClaimedAt;
  if (eventDate || eventName) {
    if (isEventShowDatePassed(eventDate, eventName)) {
      return true;
    }
  }
  if (!rawDate) return true;
  const claimedDate = rawDate.toDate ? rawDate.toDate() : new Date(rawDate);
  return Date.now() - claimedDate.getTime() > THREE_MONTHS_MS;
}
