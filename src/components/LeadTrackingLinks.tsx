import React, { useMemo, useState } from 'react';
import { Link2, Copy, Check, ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@/src/lib/utils';
import { TRACKING_SITES, leadTag, trackingUrl } from '@/src/lib/trackingLinks';

// Per-lead outreach links shown inside a lead's dropdown on the Track Leads page.
// Every page in TRACKING_SITES, tagged with the rep (utm_content) and the lead
// (utm_term) so the Website Traffic report can tell which lead clicked.

const CopyButton: React.FC<{ text: string; title: string }> = ({ text, title }) => {
  const [copied, setCopied] = useState(false);
  const copy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked: the URL is in the title and the link itself, so it can be copied by hand.
    }
  };
  return (
    <button
      type="button"
      onClick={copy}
      title={title}
      className={cn(
        'shrink-0 flex items-center gap-1 px-1.5 py-0.5 rounded border text-[8.5px] font-bold uppercase tracking-wider transition-all cursor-pointer',
        copied
          ? 'bg-green-500/20 text-green-400 border-green-500/30'
          : 'bg-primary/10 text-primary border-primary/25 hover:bg-primary/25'
      )}
    >
      {copied ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
};

const LeadTrackingLinks: React.FC<{ leadName: string; rep: string }> = ({ leadName, rep }) => {
  const [open, setOpen] = useState(false);
  const lead = useMemo(() => leadTag(leadName), [leadName]);

  if (!rep || !lead) {
    return (
      <p className="text-[9px] text-slate-500 italic shrink-0">
        {rep ? 'Add a lead name to get tracking links.' : 'Add a display name in Account Settings to get tracking links for this lead.'}
      </p>
    );
  }

  return (
    <div className="shrink-0 rounded-lg border border-white/5 bg-black/20" onClick={e => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-left cursor-pointer"
      >
        {open ? <ChevronDown className="h-3 w-3 text-slate-500" /> : <ChevronRight className="h-3 w-3 text-slate-500" />}
        <Link2 className="h-3 w-3 text-primary shrink-0" />
        <span className="font-semibold text-slate-400 text-[8.5px] uppercase tracking-wider font-mono">Tracking links</span>
        <span className="ml-auto text-[8px] text-slate-500 font-mono truncate" title="Tag that identifies this lead in Google Analytics">
          utm_term={lead}
        </span>
      </button>
      {open && (
        <div className="px-2.5 pb-2.5 space-y-2.5 select-text">
          {TRACKING_SITES.map(site => (
            <div key={site.name} className="space-y-1">
              <p className="text-[8px] uppercase tracking-widest text-slate-500 font-bold font-mono">{site.name}</p>
              {site.pages.map(page => {
                const url = trackingUrl(page.url, rep, lead);
                return (
                  <div key={page.url} className="flex items-center gap-2 text-[9.5px]">
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={url}
                      className="flex-1 min-w-0 truncate text-slate-300 hover:text-primary hover:underline"
                    >
                      {page.label}
                    </a>
                    <CopyButton text={url} title={`Copy ${site.name} ${page.label} link for this lead`} />
                  </div>
                );
              })}
            </div>
          ))}
          <p className="text-[8.5px] text-slate-500 leading-snug">
            Tagged for you (utm_content={rep}) and this lead. Use them as they are; editing the part after the "?" breaks the tracking.
          </p>
        </div>
      )}
    </div>
  );
};

export default LeadTrackingLinks;
