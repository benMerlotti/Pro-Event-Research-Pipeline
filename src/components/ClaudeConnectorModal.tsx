import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Bot, Check, Copy, KeyRound, X } from 'lucide-react';
import { useFirebase } from './FirebaseProvider';

// Lets any signed-in rep connect their own Claude to the pipeline. The key is
// tied to their login, so whatever their Claude does (claims, status changes,
// notes, leaderboard credit) is attributed to them. Only a hash is stored on the
// server, so the key is shown once; generating again replaces the old one.
const ClaudeConnectorModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { user } = useFirebase();
  const [status, setStatus] = useState<{ hasKey: boolean; createdAt: string | null } | null>(null);
  const [key, setKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState<'url' | 'key' | null>(null);

  const url = `${window.location.origin}/api/mcp`;

  const call = async (method: 'GET' | 'POST' | 'DELETE') => {
    if (!user) throw new Error('Not signed in yet. Wait a moment and try again.');
    const idToken = await user.getIdToken(true);
    const res = await fetch('/api/mcp/key', { method, headers: { Authorization: `Bearer ${idToken}` } });
    const data = await res.json().catch(() => ({} as any));
    if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
    return data;
  };

  useEffect(() => {
    call('GET').then(setStatus).catch((e) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const generate = async () => {
    if (status?.hasKey && !confirm('Generating a new key stops your current one from working. Continue?')) return;
    setError('');
    setLoading(true);
    try {
      const data = await call('POST');
      setKey(data.key);
      setStatus({ hasKey: true, createdAt: new Date().toISOString() });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const revoke = async () => {
    if (!confirm('Disconnect Claude? Your key will stop working right away.')) return;
    setError('');
    try {
      await call('DELETE');
      setKey('');
      setStatus({ hasKey: false, createdAt: null });
    } catch (e: any) {
      setError(e.message);
    }
  };

  const copy = (what: 'url' | 'key', value: string) => {
    navigator.clipboard.writeText(value).then(() => {
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    }).catch(() => {});
  };

  const CopyRow = ({ label, value, what }: { label: string; value: string; what: 'url' | 'key' }) => (
    <div className="space-y-1">
      <label className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">{label}</label>
      <div className="flex items-center gap-2 bg-white/5 border border-white/10 rounded-lg p-2.5">
        <code className="flex-1 text-xs text-emerald-300 break-all select-all">{value}</code>
        <button
          onClick={() => copy(what, value)}
          className="shrink-0 flex items-center gap-1 px-2 py-1 rounded-md bg-white/10 hover:bg-white/20 text-xs text-white transition-colors"
        >
          {copied === what ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          {copied === what ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      onClick={onClose}
    >
      <motion.div
        className="glass rounded-2xl border border-white/10 w-full max-w-lg p-6 space-y-5 bg-[#0e0f14]"
        initial={{ scale: 0.96, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.96, opacity: 0 }}
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2.5">
            <Bot className="h-5 w-5 text-primary" />
            <div>
              <h3 className="text-base font-semibold text-white leading-tight">Connect Claude</h3>
              <p className="text-xs text-slate-500 mt-0.5">Let your Claude work your pipeline as you: find and enrich leads, log outreach.</p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-white transition-colors"><X className="h-5 w-5" /></button>
        </div>

        {error && <p className="text-xs text-red-400">{error}</p>}

        {key ? (
          <div className="space-y-3">
            <p className="text-xs text-amber-300">Copy your key now. It won't be shown again.</p>
            <CopyRow label="Server URL" value={url} what="url" />
            <CopyRow label="Your key" value={key} what="key" />
            <ol className="text-xs text-slate-300 space-y-1.5 list-decimal pl-4">
              <li>In Claude, open <b>Settings → Connectors → Add custom connector</b>.</li>
              <li>Name it <b>Druid Pipeline</b> and paste the <b>Server URL</b>.</li>
              <li>For sign-in, choose <b>API key</b>, paste <b>your key</b>, and send it as <b>x-api-key</b>. (If there's no API key option, open <b>Advanced → Request headers</b> and add header <b>x-api-key</b> with your key.)</li>
              <li>Save, then ask Claude something like "list my ProMat leads that have no email yet".</li>
            </ol>
            <p className="text-[11px] text-slate-500">Keep this key private. Anyone with it can act on your pipeline as you.</p>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-slate-400">
              {status === null
                ? 'Checking…'
                : status.hasKey
                  ? `Claude is connected (key created ${status.createdAt ? new Date(status.createdAt).toLocaleDateString() : 'earlier'}). Generate a new key if you lost it or are setting up another device.`
                  : 'Generate your personal key, then add it to Claude as a custom connector.'}
            </p>
            <div className="flex gap-2">
              <button
                onClick={generate}
                disabled={loading || !user || status === null}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-primary/90 hover:bg-primary text-white text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <KeyRound className="h-4 w-4" />
                {loading ? 'Generating…' : status?.hasKey ? 'Generate new key' : 'Generate key'}
              </button>
              {status?.hasKey && (
                <button
                  onClick={revoke}
                  className="px-4 py-2.5 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10 text-sm transition-colors"
                >
                  Disconnect
                </button>
              )}
            </div>
          </div>
        )}
      </motion.div>
    </motion.div>
  );
};

export default ClaudeConnectorModal;
