export interface EventContact {
  role: string;
  name: string;
  contactInfo?: string;
  email?: string;
  phone?: string;
  social?: string;
  manuallyAdded?: boolean;
  emailVerified?: boolean;
  emailStatus?: 'valid' | 'accept_all' | 'invalid' | 'unknown';
  enrichedBy?: string[];
}

export interface ActionNote {
  id: string;
  text: string;
  createdAt: string;
}

export interface ResearchResult {
  eventName: string;
  date: string;
  location: string;
  description: string;
  contacts: EventContact[];
  website?: string;
  logoUrl?: string;
  notes?: string;
  actionNotes?: ActionNote[];
  searchType?: 'event' | 'vendor';
  yearFounded?: string;
  isSandbox?: boolean;
  // Show a vendor lead was sourced from (e.g. "NRF 2026")
  show?: string;
}

export type ResponseOutcome = 'Interested' | 'Maybe' | 'Not Interested';

export type PipelineStatus = 'Initial' | 'Contacted' | 'Responded' | 'Sold';

export interface SavedEvent extends ResearchResult {
  eventId: string;
  projectId: string;
  userId: string;
  notes: string;
  status: PipelineStatus;
  responseOutcome?: ResponseOutcome | null;
  contactMethod?: string;
  createdAt: any;
  isClient?: boolean;
  accountManagerId?: string;
  accountManagerName?: string;
  accountManagerEmail?: string;
  soldAt?: any;
}

export interface Project {
  projectId: string;
  userId: string;
  name: string;
  createdAt: any;
}

export interface ResearchCueItem {
  cueId: string;
  eventName: string;
  website: string;
  servicesOffered: string;
  searchType: 'event' | 'vendor';
  createdAt: any;
  isSandbox?: boolean;
  show?: string;
}

export type Mode = 'browse' | 'research' | 'pipeline' | 'admin' | 'templates' | 'leaderboard' | 'metrics' | 'traffic';

export type UserRole = 'salesperson' | 'admin';

export interface UserProfile {
  userId: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: UserRole;
  createdAt?: any;
  username?: string;
  hasPasswordLogin?: boolean;
}

export interface ClaimedLead {
  claimId: string;
  eventName: string;
  website: string;
  normalizedDomain: string;
  normalizedName: string;
  searchType: 'event' | 'vendor';
  claimedBy: string;
  claimedByName: string;
  claimedAt: any;
  status: 'Initial' | 'Contacted' | 'Responded' | 'Sold' | 'Retired';
  responseOutcome?: ResponseOutcome | null;
  contactedAt?: any;
  eventDate?: string;
  show?: string;
  isSold?: boolean;
  isClient?: boolean;
  accountManagerId?: string;
  accountManagerName?: string;
  accountManagerEmail?: string;
  soldAt?: any;
}
