import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, RefreshCw, Globe, Mail, MousePointerClick, AlertTriangle } from 'lucide-react';
import { useFirebase } from './FirebaseProvider';
import { cn } from '@/src/lib/utils';

type Totals = { sessions: number; engaged: number; leads: number };
interface Week extends Totals {
  week: string;
  weekStart: string;
  outreachSessions: number;
  outreachLeads: number;
  emailSessions: number;
}
interface TrafficData {
  siteLabel: string;
  outreachCampaign: string;
  startDate: string;
  generatedAt: string;
  stale?: boolean;
  staleReason?: string;
  weekly: Week[];
  bySourceMedium: (Totals & { sourceMedium: string })[];
  byCampaign: (Totals & { campaign: string })[];
  byRep: (Totals & { rep: string })[];
  byLead?: (Totals & { lead: string })[];
}

const RANGES = [4, 12, 26];
const SITES = [
  { id: 'druid', name: 'Druid', label: 'druid-productions.com', leads: 'contact form submissions' },
  { id: 'cliptrade', name: 'ClipTrade', label: 'cliptrade.io', leads: 'partnership and quote request forms' },
] as const;
type SiteId = (typeof SITES)[number]['id'];
const fmtWeek = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const label = (v: string) => (v === '(not set)' || v === '' ? '—' : v);

const BreakdownTable: React.FC<{ title: string; rows: (Totals & { name: string })[]; empty: string }> = ({ title, rows, empty }) => (
  <div className="glass rounded-2xl border border-white/10 p-4">
    <h3 className="text-sm font-medium text-slate-400 uppercase tracking-wider mb-3">{title}</h3>
    {rows.length === 0 ? (
      <p className="text-sm text-slate-500 py-4">{empty}</p>
    ) : (
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-slate-500 text-left">
            <th className="font-medium pb-2">Name</th>
            <th className="font-medium pb-2 text-right">Sessions</th>
            <th className="font-medium pb-2 text-right">Engaged</th>
            <th className="font-medium pb-2 text-right">Leads</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 12).map(r => (
            <tr key={r.name} className="border-t border-white/5">
              <td className="py-1.5 pr-2 text-slate-200 truncate max-w-[14rem]">{label(r.name)}</td>
              <td className="py-1.5 text-right tabular-nums text-white">{r.sessions}</td>
              <td className="py-1.5 text-right tabular-nums text-slate-400">{r.engaged}</td>
              <td className={cn('py-1.5 text-right tabular-nums', r.leads ? 'text-green-400 font-semibold' : 'text-slate-500')}>{r.leads}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )}
  </div>
);

const WebsiteTrafficMode: React.FC<{ active: boolean }> = ({ active }) => {
  const { user } = useFirebase();
  const [site, setSite] = useState<SiteId>('druid');
  const [weeks, setWeeks] = useState(12);
  const siteInfo = SITES.find(s => s.id === site)!;
  const [data, setData] = useState<TrafficData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError('');
    setData(null);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/admin/website-traffic?site=${site}&weeks=${weeks}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const body = await res.json().catch(() => ({} as any));
      if (!res.ok) throw new Error(body.error || `Request failed (HTTP ${res.status})`);
      setData(body);
    } catch (e: any) {
      setError(e?.message || 'Failed to load website traffic.');
    } finally {
      setLoading(false);
    }
  }, [user, weeks, site]);

  // Fetch only once the tab is opened (all modes stay mounted).
  useEffect(() => { if (active) load(); }, [active, load]);

  const totals = useMemo(() => {
    const w = data?.weekly ?? [];
    return {
      sessions: w.reduce((n, x) => n + x.sessions, 0),
      outreach: w.reduce((n, x) => n + x.outreachSessions, 0),
      leads: w.reduce((n, x) => n + x.leads, 0),
      outreachLeads: w.reduce((n, x) => n + x.outreachLeads, 0),
    };
  }, [data]);
  const maxSessions = Math.max(1, ...(data?.weekly ?? []).map(w => w.sessions));

  return (
    <div className="space-y-6 select-text">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-primary" />Website Traffic
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            {siteInfo.label}, per week. Outreach = links tagged <code className="text-slate-300">utm_campaign={data?.outreachCampaign ?? 'sales-outreach'}</code>.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex bg-zinc-900/80 rounded-full p-1 border border-white/5">
            {SITES.map(s => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSite(s.id)}
                className={cn(
                  'px-3 py-1 text-xs rounded-full transition-all cursor-pointer',
                  site === s.id ? 'bg-primary/20 text-primary ring-1 ring-primary/50' : 'text-slate-400 hover:text-white'
                )}
              >
                {s.name}
              </button>
            ))}
          </div>
          <div className="flex bg-zinc-900/80 rounded-full p-1 border border-white/5">
            {RANGES.map(r => (
              <button
                key={r}
                type="button"
                onClick={() => setWeeks(r)}
                className={cn(
                  'px-3 py-1 text-xs rounded-full transition-all cursor-pointer',
                  weeks === r ? 'bg-primary/20 text-primary ring-1 ring-primary/50' : 'text-slate-400 hover:text-white'
                )}
              >
                {r}w
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="p-2 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 text-slate-300 disabled:opacity-50 cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
          </button>
        </div>
      </div>

      {error && (
        <div className="glass rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 flex gap-3 text-sm text-amber-200">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" />
          <div>
            <p className="font-semibold">Couldn't load Google Analytics data</p>
            <p className="text-amber-200/80 mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {data?.stale && (
        <div className="glass rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 flex gap-3 text-sm text-amber-200">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" />
          <div>
            <p className="font-semibold">Showing the last saved numbers</p>
            <p className="text-amber-200/80 mt-0.5">{data.staleReason}</p>
          </div>
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-4 gap-4">
            {[
              { icon: Globe, label: 'Sessions', value: totals.sessions, color: 'text-primary' },
              { icon: Mail, label: 'From outreach', value: totals.outreach, color: 'text-primary' },
              { icon: MousePointerClick, label: 'Form leads', value: totals.leads, color: 'text-green-400' },
              { icon: MousePointerClick, label: 'Leads from outreach', value: totals.outreachLeads, color: 'text-green-400' },
            ].map(c => (
              <div key={c.label} className="glass rounded-2xl p-4 border border-white/10">
                <div className="flex items-center gap-3 mb-2">
                  <c.icon className={cn('h-5 w-5', c.color)} />
                  <span className="text-sm text-slate-400">{c.label}</span>
                </div>
                <p className="text-2xl font-bold text-white tabular-nums">{c.value}</p>
              </div>
            ))}
          </div>

          <div className="glass rounded-2xl border border-white/10 p-4">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-medium text-slate-400 uppercase tracking-wider">Sessions per week</h3>
              <div className="flex items-center gap-4 text-xs text-slate-400">
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-primary" />Outreach</span>
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-slate-600" />Everything else</span>
              </div>
            </div>
            {data.weekly.length === 0 ? (
              <p className="text-sm text-slate-500 py-8 text-center">No sessions in this range.</p>
            ) : (
              <div className="flex items-end gap-2 h-48">
                {data.weekly.map(w => {
                  const other = w.sessions - w.outreachSessions;
                  return (
                    <div key={w.week} className="flex-1 min-w-0 flex flex-col items-center gap-1 h-full justify-end group">
                      <span className="text-[11px] text-slate-300 tabular-nums">{w.sessions}</span>
                      <div
                        className="w-full max-w-10 flex flex-col justify-end rounded-t overflow-hidden"
                        style={{ height: `${(w.sessions / maxSessions) * 100}%` }}
                        title={`Week of ${fmtWeek(w.weekStart)}: ${w.sessions} sessions (${w.outreachSessions} outreach), ${w.leads} leads`}
                      >
                        <div className="bg-slate-600 group-hover:bg-slate-500" style={{ flexGrow: other }} />
                        <div className="bg-primary" style={{ flexGrow: w.outreachSessions }} />
                      </div>
                      <span className="text-[10px] text-slate-500 whitespace-nowrap">{fmtWeek(w.weekStart)}</span>
                      <span className={cn('text-[10px] tabular-nums', w.leads ? 'text-green-400' : 'text-transparent')}>
                        {w.leads} lead{w.leads !== 1 ? 's' : ''}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
            <BreakdownTable
              title="By lead (outreach)"
              rows={(data.byLead ?? []).map(r => ({ ...r, name: r.lead }))}
              empty="No per-lead visits yet. Use the tracking links in a lead's dropdown on the Track Leads page."
            />
            <BreakdownTable
              title="By rep (outreach)"
              rows={data.byRep.map(r => ({ ...r, name: r.rep }))}
              empty="No tagged outreach visits yet. Reps' links need utm_content=<their name>."
            />
            <BreakdownTable
              title="By campaign"
              rows={data.byCampaign.map(r => ({ ...r, name: r.campaign }))}
              empty="No campaign data yet."
            />
            <BreakdownTable
              title="By source / medium"
              rows={data.bySourceMedium.map(r => ({ ...r, name: r.sourceMedium }))}
              empty="No traffic yet."
            />
          </div>

          <p className="text-xs text-slate-500">
            Source: Google Analytics 4, since {fmtWeek(data.startDate)}. Updated {new Date(data.generatedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}; refreshes at most once an hour. Leads are {siteInfo.leads} (generate_lead).
          </p>
        </>
      )}
    </div>
  );
};

export default WebsiteTrafficMode;
