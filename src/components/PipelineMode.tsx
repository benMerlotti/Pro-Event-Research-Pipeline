import React, { useEffect, useState } from 'react';
import { SavedEvent, ResponseOutcome } from '@/src/types';
import { useFirebase } from './FirebaseProvider';
import { db } from '@/src/lib/firebase';
import { collection, query, onSnapshot, doc, updateDoc, deleteDoc, getDocs, where, addDoc, serverTimestamp } from 'firebase/firestore';
import { isLeadMatch, normalizeName, normalizeDomain, isEventShowDatePassed } from '@/src/lib/leadMatching';
import { 
  ChevronRight,
  MoreHorizontal,
  MessageSquare,
  Phone,
  Mail,
  CheckCircle2,
  Trash2,
  Calendar,
  MapPin,
  Clock,
  ChevronDown,
  Zap,
  Share2,
  ArrowUp,
  ArrowDown,
  SlidersHorizontal,
  ChevronUp,
  Pencil,
  Check,
  X,
  RotateCcw,
  Archive,
  Crown,
} from 'lucide-react';
import { cn } from '@/src/lib/utils';
import { motion, AnimatePresence } from 'motion/react';
import PipelineCard from './PipelineCard';

interface PipelineModeProps {
  activeProjectId: string | null;
}

const STAGES = [
  { id: 'Initial',   label: 'Not Started',   icon: Clock,         color: 'text-gray-400' },
  { id: 'Contacted', label: 'Contacted',     icon: Mail,          color: 'text-blue-400' },
  { id: 'Responded', label: 'Responded',     icon: MessageSquare, color: 'text-yellow-400' },
  { id: 'Sold',      label: 'Sold (Client)', icon: CheckCircle2,  color: 'text-emerald-400' },
];

const PipelineMode: React.FC<PipelineModeProps> = ({ activeProjectId }) => {
  const { user } = useFirebase();
  const [events, setEvents] = useState<SavedEvent[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [projectName, setProjectName] = useState<string>('');
  const [deleteModalEvent, setDeleteModalEvent] = useState<SavedEvent | null>(null);

  const [isEditingName, setIsEditingName] = useState(false);
  const [editNameValue, setEditNameValue] = useState('');

  const [sortField, setSortField] = useState<'eventName' | 'status' | 'date' | 'createdAt' | 'searchType' | 'location'>('date');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [statusFilter, setStatusFilter] = useState<string>('Initial');

  const handleHeaderClick = (field: typeof sortField) => {
    if (sortField === field) {
      setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  const expandedEvent = events.find(e => e.eventId === selectedEventId);
  const expandedStageId = expandedEvent ? expandedEvent.status : null;

  useEffect(() => {
    if (!user || !activeProjectId) {
      setProjectName('');
      return;
    }
    const projRef = doc(db, 'users', user.uid, 'projects', activeProjectId);
    const unsub = onSnapshot(projRef, (docSnap) => {
      if (docSnap.exists()) {
        setProjectName(docSnap.data().name || '');
      }
    });
    return () => unsub();
  }, [user, activeProjectId]);

  const downloadPipelineCSV = () => {
    if (events.length === 0) {
      alert("No tracked events or vendors in this pipeline to export.");
      return;
    }

    const escapeCSV = (val: string) => {
      if (!val) return '""';
      return `"${val.replace(/"/g, '""').replace(/\n/g, ' ')}"`;
    };

    const headers = [
      "Salesperson",
      "App Project Name",
      "Exported Timestamp",
      "Event/Vendor Name",
      "Show",
      "Pipeline Status",
      "Type",
      "Date",
      "Product/Services",
      "Location / Corporate HQ",
      "Contact Method",
      "General Notes"
    ];

    const maxContacts = Math.max(3, ...events.map(e => e.contacts?.length || 0));
    const maxActions = Math.max(3, ...events.map(e => e.actionNotes?.length || 0));

    for (let i = 1; i <= maxContacts; i++) {
      headers.push(
        `Contact ${i} Name`,
        `Contact ${i} Role`,
        `Contact ${i} Email`,
        `Contact ${i} Phone`,
        `Contact ${i} Social`
      );
    }

    for (let j = 1; j <= maxActions; j++) {
      headers.push(
        `Action/Note ${j} Date`,
        `Action/Note ${j} Text`
      );
    }

    const rows: string[] = [];

    events.forEach(event => {
      const typeLabel = event.searchType === "vendor" ? "Vendor" : "Event";
      const isVendor = event.searchType === "vendor";
      const locationLabel = isVendor ? `HQ: ${event.location}` : event.location;
      const generalNotes = event.notes || "";

      const rowValues = [
        escapeCSV(`${user?.displayName || "Anonymous"} <${user?.email || "No Email"}>`),
        escapeCSV(projectName || "Active Project"),
        escapeCSV(new Date().toUTCString()),
        escapeCSV(event.eventName),
        escapeCSV(event.show || ""),
        escapeCSV(event.status),
        escapeCSV(typeLabel),
        escapeCSV(isVendor ? "" : event.date),
        escapeCSV(isVendor ? event.date : ""),
        escapeCSV(locationLabel),
        escapeCSV(event.contactMethod || "None"),
        escapeCSV(generalNotes)
      ];

      for (let i = 0; i < maxContacts; i++) {
        const c = event.contacts && event.contacts[i] ? event.contacts[i] : null;
        rowValues.push(
          escapeCSV(c?.name || ""),
          escapeCSV(c?.role || ""),
          escapeCSV(c?.email || ""),
          escapeCSV(c?.phone || ""),
          escapeCSV(c?.social || "")
        );
      }

      for (let j = 0; j < maxActions; j++) {
        const n = event.actionNotes && event.actionNotes[j] ? event.actionNotes[j] : null;
        rowValues.push(
          escapeCSV(n?.createdAt || ""),
          escapeCSV(n?.text || "")
        );
      }

      rows.push(rowValues.join(","));
    });

    const csvContent = [
      headers.join(","),
      ...rows
    ].join("\n");

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    const safeProjectName = (projectName || "Project").trim().replace(/[^a-zA-Z0-9]/g, '_');
    
    link.setAttribute("href", url);
    link.setAttribute("download", `Pipeline_Share_${safeProjectName}_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const downloadHotAndReadyCSV = () => {
    const hotReadyEvents = events.filter(e => e.responseOutcome === 'Interested');
    if (hotReadyEvents.length === 0) {
      alert("No 'Interested' events or vendors in this pipeline to export.");
      return;
    }

    const escapeCSV = (val: string) => {
      if (!val) return '""';
      return `"${val.replace(/"/g, '""').replace(/\n/g, ' ')}"`;
    };

    const headers = [
      "Salesperson",
      "App Project Name",
      "Exported Timestamp",
      "Event/Vendor Name",
      "Show",
      "Pipeline Status",
      "Type",
      "Date",
      "Product/Services",
      "Location / Corporate HQ",
      "Contact Method",
      "General Notes"
    ];

    const maxContacts = Math.max(3, ...hotReadyEvents.map(e => e.contacts?.length || 0));
    const maxActions = Math.max(3, ...hotReadyEvents.map(e => e.actionNotes?.length || 0));

    for (let i = 1; i <= maxContacts; i++) {
      headers.push(
        `Contact ${i} Name`,
        `Contact ${i} Role`,
        `Contact ${i} Email`,
        `Contact ${i} Phone`,
        `Contact ${i} Social`
      );
    }

    for (let j = 1; j <= maxActions; j++) {
      headers.push(
        `Action/Note ${j} Date`,
        `Action/Note ${j} Text`
      );
    }

    const rows: string[] = [];

    hotReadyEvents.forEach(event => {
      const typeLabel = event.searchType === "vendor" ? "Vendor" : "Event";
      const isVendor = event.searchType === "vendor";
      const locationLabel = isVendor ? `HQ: ${event.location}` : event.location;
      const generalNotes = event.notes || "";

      const rowValues = [
        escapeCSV(`${user?.displayName || "Anonymous"} <${user?.email || "No Email"}>`),
        escapeCSV(projectName || "Active Project"),
        escapeCSV(new Date().toUTCString()),
        escapeCSV(event.eventName),
        escapeCSV(event.show || ""),
        escapeCSV(event.status),
        escapeCSV(typeLabel),
        escapeCSV(isVendor ? "" : event.date),
        escapeCSV(isVendor ? event.date : ""),
        escapeCSV(locationLabel),
        escapeCSV(event.contactMethod || "None"),
        escapeCSV(generalNotes)
      ];

      for (let i = 0; i < maxContacts; i++) {
        const c = event.contacts && event.contacts[i] ? event.contacts[i] : null;
        rowValues.push(
          escapeCSV(c?.name || ""),
          escapeCSV(c?.role || ""),
          escapeCSV(c?.email || ""),
          escapeCSV(c?.phone || ""),
          escapeCSV(c?.social || "")
        );
      }

      for (let j = 0; j < maxActions; j++) {
        const n = event.actionNotes && event.actionNotes[j] ? event.actionNotes[j] : null;
        rowValues.push(
          escapeCSV(n?.createdAt || ""),
          escapeCSV(n?.text || "")
        );
      }

      rows.push(rowValues.join(","));
    });

    const csvContent = [
      headers.join(","),
      ...rows
    ].join("\n");

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    const safeProjectName = (projectName || "Project").trim().replace(/[^a-zA-Z0-9]/g, '_');
    
    link.setAttribute("href", url);
    link.setAttribute("download", `Pipeline_Hot_Ready_${safeProjectName}_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  useEffect(() => {
    if (!user || !activeProjectId) {
      setEvents([]);
      return;
    }
    const q = query(collection(db, 'users', user.uid, 'projects', activeProjectId, 'events'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const evs = snapshot.docs.map(doc => ({ 
        ...doc.data(),
        eventId: doc.id, 
        docId: doc.id
      } as unknown as SavedEvent));
      setEvents(evs);
    });
    return () => unsubscribe();
  }, [user, activeProjectId]);

  const syncClaimedLeadStatus = async (event: SavedEvent, fields: object) => {
    try {
      const claimSnap = await getDocs(query(
        collection(db, 'claimed_leads'),
        where('claimedBy', '==', user!.uid)
      ));
      const matches = claimSnap.docs.filter(d =>
        isLeadMatch(
          { eventName: event.eventName, website: event.website },
          { eventName: d.data().eventName, website: d.data().website }
        )
      );
      await Promise.all(matches.map(d => updateDoc(d.ref, fields)));
    } catch (e) {
      console.error('Failed to sync status to claimed_leads:', e);
    }
  };

  const updateStatus = async (eventId: string, newStatus: SavedEvent['status']) => {
    if (!user || !activeProjectId) return;
    const isSold = newStatus === 'Sold';
    try {
      const eventRef = doc(db, 'users', user.uid, 'projects', activeProjectId, 'events', eventId);
      // Leaving Responded clears any prior responseOutcome
      const fields: any = { status: newStatus };
      if (newStatus !== 'Responded') fields.responseOutcome = null;

      if (isSold) {
        fields.isClient = true;
        fields.soldAt = serverTimestamp();
        fields.accountManagerId = user.uid;
        fields.accountManagerName = user.displayName || user.email || 'Account Manager';
        fields.accountManagerEmail = user.email || '';
      } else {
        fields.isClient = false;
        fields.soldAt = null;
      }

      await updateDoc(eventRef, fields);
    } catch (e) {
      console.error('Failed to update pipeline status:', e);
      return;
    }
    const event = events.find(e => e.eventId === eventId);
    if (event) {
      const syncFields: any = { 
        status: newStatus, 
        responseOutcome: newStatus !== 'Responded' ? null : event.responseOutcome ?? null,
        eventDate: event.date || '',
        isSold,
        isClient: isSold,
      };
      if (isSold) {
        syncFields.soldAt = serverTimestamp();
        syncFields.accountManagerId = user.uid;
        syncFields.accountManagerName = user.displayName || user.email || 'Account Manager';
        syncFields.accountManagerEmail = user.email || '';
      } else {
        syncFields.soldAt = null;
      }
      // Stamp when a lead is contacted so the weekly leaderboard can count it.
      if (newStatus === 'Contacted') syncFields.contactedAt = serverTimestamp();
      await syncClaimedLeadStatus(event, syncFields);
    }
  };

  const updateResponseOutcome = async (eventId: string, outcome: ResponseOutcome | null) => {
    if (!user || !activeProjectId) return;
    try {
      const eventRef = doc(db, 'users', user.uid, 'projects', activeProjectId, 'events', eventId);
      await updateDoc(eventRef, { responseOutcome: outcome });
    } catch (e) {
      console.error('Failed to update response outcome:', e);
      return;
    }
    const event = events.find(e => e.eventId === eventId);
    if (event) await syncClaimedLeadStatus(event, { responseOutcome: outcome });
  };

  const updateContactMethod = async (eventId: string, contactMethod: string) => {
    if (!user || !activeProjectId) return;
    try {
      const eventRef = doc(db, 'users', user.uid, 'projects', activeProjectId, 'events', eventId);
      await updateDoc(eventRef, { contactMethod });
    } catch (e) {
      console.error(e);
    }
  };

  const saveProjectName = async () => {
    const trimmed = editNameValue.trim();
    if (!trimmed || !user || !activeProjectId) { setIsEditingName(false); return; }
    try {
      await updateDoc(doc(db, 'users', user.uid, 'projects', activeProjectId), { name: trimmed });
      setProjectName(trimmed);
    } catch (e) {
      console.error('Failed to rename project:', e);
    }
    setIsEditingName(false);
  };

  const updateEventDetails = async (eventId: string, fields: Partial<SavedEvent>) => {
    if (!user || !activeProjectId) return;
    try {
      const eventRef = doc(db, 'users', user.uid, 'projects', activeProjectId, 'events', eventId);
      await updateDoc(eventRef, fields as any);
    } catch (e) {
      console.error('Failed to update event details:', e);
    }
  };

  const updateNotes = async (eventId: string, notes: string) => {
    if (!user || !activeProjectId) return;
    try {
      const eventRef = doc(db, 'users', user.uid, 'projects', activeProjectId, 'events', eventId);
      await updateDoc(eventRef, { notes });
    } catch (e) {
      console.error(e);
    }
  };

  const updateActionNotes = async (eventId: string, actionNotes: any[], latestNoteText?: string) => {
    if (!user || !activeProjectId) return;
    try {
      const eventRef = doc(db, 'users', user.uid, 'projects', activeProjectId, 'events', eventId);
      const updateData: any = { actionNotes };
      if (latestNoteText !== undefined) {
        updateData.notes = latestNoteText;
      }
      await updateDoc(eventRef, updateData);
    } catch (e) {
      console.error(e);
    }
  };

  const deleteEvent = async (eventId: string) => {
    if (!user || !activeProjectId) return;
    const target = events.find(e => e.eventId === eventId || (e as any).docId === eventId || (e as any).id === eventId);
    if (target) {
      setDeleteModalEvent(target);
    } else {
      setDeleteModalEvent({ eventId, eventName: 'Selected Lead' } as any);
    }
  };

  const handleExecuteDelete = async (action: 'unclaim' | 'retire') => {
    if (!user || !activeProjectId || !deleteModalEvent) return;
    const event = deleteModalEvent;
    setDeleteModalEvent(null);

    try {
      const docId1 = (event as any).docId || event.eventId;
      await deleteDoc(doc(db, 'users', user.uid, 'projects', activeProjectId, 'events', docId1));
      if (event.eventId && event.eventId !== docId1) {
        try { await deleteDoc(doc(db, 'users', user.uid, 'projects', activeProjectId, 'events', event.eventId)); } catch {}
      }

      const claimSnap = await getDocs(query(
        collection(db, 'claimed_leads'),
        where('claimedBy', '==', user.uid)
      ));
      const matches = claimSnap.docs.filter(d =>
        isLeadMatch(
          { eventName: event.eventName, website: event.website },
          { eventName: d.data().eventName, website: d.data().website }
        )
      );

      if (action === 'unclaim') {
        await Promise.all(matches.map(d => deleteDoc(d.ref)));
      } else if (action === 'retire') {
        if (matches.length > 0) {
          await Promise.all(matches.map(d => updateDoc(d.ref, { status: 'Retired' })));
        } else {
          await addDoc(collection(db, 'claimed_leads'), {
            eventName: event.eventName,
            website: event.website || '',
            normalizedDomain: normalizeDomain(event.website || ''),
            normalizedName: normalizeName(event.eventName),
            searchType: event.searchType || 'event',
            claimedBy: user.uid,
            claimedByName: user.displayName || user.email || '',
            claimedAt: serverTimestamp(),
            status: 'Retired'
          });
        }
      }
    } catch (e) {
      console.error('Failed to execute delete action:', e);
    }
  };

  if (!activeProjectId) {
    return (
      <div className="flex flex-col items-center justify-center p-20 text-center">
        <div className="p-6 bg-white/5 rounded-full mb-6">
          <Clock className="h-12 w-12 text-gray-500" />
        </div>
        <h3 className="text-2xl font-bold text-gray-300">No project selected</h3>
        <p className="text-gray-500">Select or create a project to see your sales pipeline.</p>
      </div>
    );
  }

  // Filter and sort events
  const filteredEvents = events.filter(e => {
    // Only show events that belong to STAGES we are keeping
    const isOurStage = STAGES.some(s => s.id === e.status);
    if (!isOurStage) return false;

    if (statusFilter === 'all') return true;
    return e.status === statusFilter;
  });

  const sortedEvents = [...filteredEvents].sort((a, b) => {
    let valA: any = '';
    let valB: any = '';

    if (sortField === 'eventName') {
      valA = a.eventName || '';
      valB = b.eventName || '';
    } else if (sortField === 'status') {
      valA = a.status || '';
      valB = b.status || '';
    } else if (sortField === 'date') {
      const parseStartDate = (raw: string): number => {
        if (!raw) return 0;
        // "October 14–17, 2026" or "October 14-17, 2026" → "October 14, 2026"
        const compact = raw.match(/^([A-Za-z]+ \d+)[–—-]\d+,?\s*(\d{4})/);
        if (compact) {
          const d = new Date(`${compact[1]}, ${compact[2]}`);
          return isNaN(d.getTime()) ? 0 : d.getTime();
        }
        // "March 15 – March 17, 2026" or "2025-03-15 – 2025-03-17"
        const start = raw.split(/\s[–—-]\s/)[0].trim();
        const d = new Date(start + (start.match(/^\d{4}-\d{2}-\d{2}$/) ? 'T00:00:00' : ''));
        return isNaN(d.getTime()) ? 0 : d.getTime();
      };
      valA = parseStartDate(a.date || '');
      valB = parseStartDate(b.date || '');
    } else if (sortField === 'createdAt') {
      valA = (a as any).createdAt?.seconds || 0;
      valB = (b as any).createdAt?.seconds || 0;
    } else if (sortField === 'searchType') {
      valA = a.searchType || '';
      valB = b.searchType || '';
    } else if (sortField === 'location') {
      valA = a.location || '';
      valB = b.location || '';
    }

    if (typeof valA === 'string') {
      return sortDirection === 'asc' 
        ? valA.localeCompare(valB) 
        : valB.localeCompare(valA);
    } else {
      return sortDirection === 'asc' 
        ? valA - valB 
        : valB - valA;
    }
  });

  return (
    <div className="flex-1 w-full h-full flex flex-col gap-4">
      {/* Dynamic Header & Actions Bar with Filters (Merged to save space) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-zinc-950/45 border border-white/5 rounded-2xl p-4 shrink-0 shadow-lg backdrop-blur-md">
        {/* Left: Project title */}
        <div className="flex flex-col min-w-0">
          <span className="text-[10px] text-slate-500 font-mono uppercase tracking-widest">Project</span>
          {isEditingName ? (
            <div className="flex items-center gap-1.5">
              <input
                autoFocus
                value={editNameValue}
                onChange={e => setEditNameValue(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') saveProjectName(); if (e.key === 'Escape') setIsEditingName(false); }}
                className="text-xl font-bold text-white bg-white/5 border border-primary/40 rounded-lg px-2 py-0.5 focus:outline-none focus:border-primary min-w-0 w-64"
              />
              <button onClick={saveProjectName} className="p-1 rounded text-green-400 hover:bg-white/5 cursor-pointer"><Check className="h-3.5 w-3.5" /></button>
              <button onClick={() => setIsEditingName(false)} className="p-1 rounded text-slate-500 hover:bg-white/5 cursor-pointer"><X className="h-3.5 w-3.5" /></button>
            </div>
          ) : (
            <h2 className="text-xl font-bold text-white tracking-tight flex items-center gap-2 truncate select-text">
              {projectName || "Active Project Pipeline"}
              <button
                onClick={() => { setEditNameValue(projectName); setIsEditingName(true); }}
                className="p-0.5 rounded text-slate-600 hover:text-slate-300 hover:bg-white/5 cursor-pointer transition-colors"
                title="Rename project"
              >
                <Pencil className="h-3 w-3" />
              </button>
            </h2>
          )}
        </div>

        {/* Right side group: Filters + Sorting */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-4 flex-wrap">
          {/* Status Filters */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider font-mono mr-1">Show:</span>
            <button
              onClick={() => setStatusFilter('all')}
              className={cn(
                "px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer",
                statusFilter === 'all'
                  ? "bg-primary/20 border border-primary/30 text-primary font-bold"
                  : "bg-white/5 border border-white/5 text-slate-400 hover:text-white hover:bg-white/10"
              )}
            >
              All ({events.filter(e => STAGES.some(s => s.id === e.status)).length})
            </button>
            {STAGES.map(stage => {
              const count = events.filter(e => e.status === stage.id).length;
              return (
                <button
                  key={stage.id}
                  onClick={() => setStatusFilter(stage.id)}
                  className={cn(
                    "px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer",
                    statusFilter === stage.id
                      ? "bg-primary/20 border border-primary/30 text-primary font-bold"
                      : "bg-white/5 border border-white/5 text-slate-400 hover:text-white hover:bg-white/10"
                  )}
                >
                  {stage.label} ({count})
                </button>
              );
            })}
          </div>

          {/* Sorting Options */}
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5">
              <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" />
              <select
                value={sortField}
                onChange={(e) => setSortField(e.target.value as any)}
                className="bg-zinc-950 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-slate-300 focus:outline-none focus:border-primary/45 cursor-pointer font-sans"
              >
                <option value="createdAt" className="bg-[#030712]">Date Scanned</option>
                <option value="eventName" className="bg-[#030712]">Name (A-Z)</option>
                <option value="searchType" className="bg-[#030712]">Type</option>
                <option value="date" className="bg-[#030712]">Event Date</option>
                <option value="location" className="bg-[#030712]">Location</option>
                <option value="status" className="bg-[#030712]">Pipeline Status</option>
              </select>
            </div>

            <button
              onClick={() => setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc')}
              className="flex items-center justify-center p-1.5 bg-white/5 hover:bg-white/10 border border-white/5 rounded-lg text-slate-400 hover:text-white transition-all cursor-pointer"
              title={sortDirection === 'asc' ? "Sort Ascending" : "Sort Descending"}
            >
              {sortDirection === 'asc' ? (
                <ArrowUp className="h-3.5 w-3.5" />
              ) : (
                <ArrowDown className="h-3.5 w-3.5" />
              )}
            </button>

            {/* Share All Button */}
            <button
              type="button"
              onClick={downloadPipelineCSV}
              className="flex items-center justify-center p-1.5 bg-primary hover:bg-secondary text-slate-900 border border-transparent rounded-lg transition-all cursor-pointer shadow-lg shadow-primary/20 hover:scale-[1.02] active:scale-[0.98]"
              title="Share All (Export full pipeline to CSV)"
            >
              <Share2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Table Header Row */}
      <div className="hidden md:grid grid-cols-12 gap-3 items-center w-full px-5 py-2.5 bg-zinc-950/40 border border-white/5 rounded-xl text-[10px] font-bold text-slate-400 tracking-wider uppercase font-mono mt-1 shrink-0">
        <button
          type="button"
          onClick={() => handleHeaderClick('eventName')}
          className="col-span-3 flex items-center gap-1 hover:text-white transition-colors cursor-pointer text-left font-bold font-mono outline-none"
        >
          Event / Vendor Name
          {sortField === 'eventName' && (sortDirection === 'asc' ? <ChevronUp className="h-3.5 w-3.5 text-primary shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 text-primary shrink-0" />)}
        </button>
        <button
          type="button"
          onClick={() => handleHeaderClick('searchType')}
          className="col-span-1 flex items-center gap-1 hover:text-white transition-colors cursor-pointer text-left font-bold font-mono outline-none"
        >
          Type
          {sortField === 'searchType' && (sortDirection === 'asc' ? <ChevronUp className="h-3.5 w-3.5 text-primary shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 text-primary shrink-0" />)}
        </button>
        <button
          type="button"
          onClick={() => handleHeaderClick('date')}
          className="col-span-2 flex items-center gap-1 hover:text-white transition-colors cursor-pointer text-left font-bold font-mono outline-none"
        >
          Date
          {sortField === 'date' && (sortDirection === 'asc' ? <ChevronUp className="h-3.5 w-3.5 text-primary shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 text-primary shrink-0" />)}
        </button>
        <button
          type="button"
          onClick={() => handleHeaderClick('location')}
          className="col-span-2 flex items-center gap-1 hover:text-white transition-colors cursor-pointer text-left font-bold font-mono outline-none"
        >
          Location
          {sortField === 'location' && (sortDirection === 'asc' ? <ChevronUp className="h-3.5 w-3.5 text-primary shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 text-primary shrink-0" />)}
        </button>
        <button
          type="button"
          onClick={() => handleHeaderClick('status')}
          className="col-span-3 flex items-center justify-end gap-1 hover:text-white transition-colors cursor-pointer text-right font-bold font-mono outline-none w-full"
        >
          Pipeline Status
          {sortField === 'status' && (sortDirection === 'asc' ? <ChevronUp className="h-3.5 w-3.5 text-primary shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 text-primary shrink-0" />)}
        </button>
        <span className="col-span-1 text-right">Actions</span>
      </div>

      {/* Horizontal List of Table Rows */}
      <div className="flex-1 w-full overflow-y-auto custom-scrollbar space-y-3 pb-4">
        <AnimatePresence mode="popLayout">
          {sortedEvents.length === 0 ? (
            <div className="h-40 border border-dashed border-white/5 rounded-2xl flex flex-col items-center justify-center bg-zinc-950/5 p-6 text-center">
              <span className="text-[10px] text-slate-500 font-bold uppercase tracking-widest leading-none">No items found</span>
              <p className="text-[11px] text-slate-600 mt-2 max-w-sm font-medium">Try searching or adding items on the Research tab, or adjusting your filters.</p>
            </div>
          ) : (
            sortedEvents.map(event => (
              <PipelineCard
                key={event.eventId}
                event={event}
                selectedEventId={selectedEventId}
                setSelectedEventId={setSelectedEventId}
                updateStatus={updateStatus}
                updateResponseOutcome={updateResponseOutcome}
                updateContactMethod={updateContactMethod}
                updateNotes={updateNotes}
                updateActionNotes={updateActionNotes}
                updateEventDetails={updateEventDetails}
                deleteEvent={deleteEvent}
                stages={STAGES}
                projectName={projectName}
                userEmail={user?.email || "No Email"}
                userDisplayName={user?.displayName || "Anonymous"}
                onDragStart={() => {}}
                onDragEnd={() => {}}
              />
            ))
          )}
        </AnimatePresence>
      </div>

      {deleteModalEvent && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center p-4 z-[9999] backdrop-blur-sm select-text">
          <div className="bg-[#0e0f14] border border-white/10 rounded-2xl w-full max-w-md p-6 shadow-2xl flex flex-col space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <div className="flex items-center gap-2 text-red-400 font-bold text-sm uppercase tracking-wider">
                <Trash2 className="h-5 w-5" />
                <span>Remove From Pipeline</span>
              </div>
              <button onClick={() => setDeleteModalEvent(null)} className="p-1 text-slate-400 hover:text-white rounded-lg cursor-pointer">
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed font-medium">
              Choose how you want to remove <strong className="text-white">"{deleteModalEvent.eventName}"</strong> from your pipeline:
            </p>

            <div className="space-y-3 pt-1">
              <button
                type="button"
                onClick={() => handleExecuteDelete('unclaim')}
                className="w-full text-left p-3.5 rounded-xl bg-zinc-900/80 hover:bg-zinc-800 border border-white/10 hover:border-sky-500/40 transition-all flex items-start gap-3 cursor-pointer group"
              >
                <RotateCcw className="h-5 w-5 text-sky-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-bold text-white group-hover:text-sky-300">Remove from my pipeline, and Reset Claim Status</div>
                  <div className="text-[11px] text-slate-400 mt-0.5 leading-normal">Unclaims this lead and makes it available again in Get Leads search results for all users.</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleExecuteDelete('retire')}
                className="w-full text-left p-3.5 rounded-xl bg-zinc-900/80 hover:bg-zinc-800 border border-white/10 hover:border-amber-500/40 transition-all flex items-start gap-3 cursor-pointer group"
              >
                <Archive className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-bold text-white group-hover:text-amber-300">Remove from my pipeline & Mark as Retired</div>
                  <div className="text-[11px] text-slate-400 mt-0.5 leading-normal">Marks this lead as Retired/Closed in the database so team members no longer contact or scan it.</div>
                </div>
              </button>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setDeleteModalEvent(null)}
                className="px-4 py-2 bg-white/5 hover:bg-white/10 text-slate-300 rounded-xl text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PipelineMode;
