import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query as fsQuery, where } from 'firebase/firestore';
import { Search, Tag, X, Plus } from 'lucide-react';
import { db } from '@/src/lib/firebase';
import { useFirebase } from './FirebaseProvider';
import { cleanShowName, showKey } from '@/src/lib/show';

interface ShowPickerProps {
  value: string | null;
  onChange: (value: string | null) => void;
  autoFocus?: boolean;
}

// Pick the show a set of vendors belongs to. Suggests show names already used
// on vendors (from the shared claimed_leads list, matched case-insensitively)
// and lets you type a new one.
export default function ShowPicker({ value, onChange, autoFocus }: ShowPickerProps) {
  const { user } = useFirebase();
  const [known, setKnown] = useState<{ name: string; count: number }[]>([]);
  const [text, setText] = useState('');

  useEffect(() => {
    if (!user) return;
    const q = fsQuery(collection(db, 'claimed_leads'), where('searchType', '==', 'vendor'));
    return onSnapshot(q, snap => {
      const byKey = new Map<string, { name: string; count: number }>();
      snap.docs.forEach(d => {
        const raw = d.data().show;
        if (typeof raw !== 'string' || !cleanShowName(raw)) return;
        const k = showKey(raw);
        const entry = byKey.get(k);
        if (entry) entry.count += 1;
        else byKey.set(k, { name: cleanShowName(raw), count: 1 });
      });
      setKnown([...byKey.values()].sort((a, b) => a.name.localeCompare(b.name)));
    });
  }, [user]);

  const typed = cleanShowName(text);
  const exact = typed ? known.find(k => showKey(k.name) === showKey(typed)) : undefined;
  const suggestions = useMemo(() => {
    const needle = showKey(text);
    if (!needle) return known.slice(0, 8);
    return known.filter(k => showKey(k.name).includes(needle)).slice(0, 8);
  }, [known, text]);

  const choose = (name: string) => {
    const clean = cleanShowName(name);
    if (!clean) return;
    // Reuse the existing spelling when the name matches one already in use
    const match = known.find(k => showKey(k.name) === showKey(clean));
    onChange(match ? match.name : clean);
    setText('');
  };

  if (value) {
    return (
      <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-indigo-500/10 border border-indigo-500/30 max-w-sm">
        <Tag className="h-3.5 w-3.5 text-indigo-300 shrink-0" />
        <span className="text-xs font-semibold text-white truncate flex-1" title={value}>{value}</span>
        <button type="button" onClick={() => onChange(null)} className="text-slate-400 hover:text-white cursor-pointer" title="Change show">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 max-w-sm">
      <div className="relative">
        <Search className="h-3.5 w-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={text}
          autoFocus={autoFocus}
          maxLength={120}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              choose(exact ? exact.name : typed);
            }
          }}
          placeholder="Search or type a show, e.g. NRF 2026"
          className="w-full bg-zinc-950/60 border border-white/10 rounded-xl pl-8 pr-3 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-primary/50"
        />
      </div>

      {(suggestions.length > 0 || (typed && !exact)) && (
        <div className="rounded-xl border border-white/10 bg-[#0e0f14] p-1 flex flex-col gap-0.5 max-h-56 overflow-y-auto custom-scrollbar">
          {suggestions.map(k => (
            <button
              key={k.name}
              type="button"
              onClick={() => choose(k.name)}
              className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/5 cursor-pointer flex items-center justify-between gap-2"
            >
              <span className="text-[11px] font-semibold text-white truncate">{k.name}</span>
              <span className="text-[9px] text-slate-500 shrink-0">{k.count} vendor{k.count !== 1 ? 's' : ''}</span>
            </button>
          ))}
          {typed && !exact && (
            <button
              type="button"
              onClick={() => choose(typed)}
              className="w-full text-left px-2.5 py-1.5 rounded-lg text-[11px] text-primary hover:bg-white/5 cursor-pointer flex items-center gap-1.5"
            >
              <Plus className="h-3 w-3" />
              Use "{typed}" as a new show
            </button>
          )}
        </div>
      )}
    </div>
  );
}
