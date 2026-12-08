import React, { useState, useEffect } from 'react';
import { useFirebase } from './FirebaseProvider';
import { 
  setupDirectPasswordLogin, 
  hasPasswordLogin, 
  hasGoogleLogin, 
  resetPasswordForUser 
} from '@/src/lib/firebase';
import { 
  X, 
  KeyRound, 
  User as UserIcon, 
  Mail, 
  ShieldCheck, 
  CheckCircle2, 
  AlertCircle, 
  Eye, 
  EyeOff, 
  Lock, 
  Sparkles,
  RefreshCw,
  Send
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '@/src/lib/utils';

interface AccountSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const AccountSettingsModal: React.FC<AccountSettingsModalProps> = ({ isOpen, onClose }) => {
  const { user, profile } = useFirebase();

  const [username, setUsername] = useState(profile?.username || '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [resettingPassword, setResettingPassword] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const isPasswordConfigured = hasPasswordLogin(user) || profile?.hasPasswordLogin;
  const isGoogleConfigured = hasGoogleLogin(user);

  useEffect(() => {
    if (profile?.username) {
      setUsername(profile.username);
    }
  }, [profile?.username]);

  if (!isOpen || !user) return null;

  const handleSaveDirectLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (password.length < 6) {
      setFeedback({ type: 'error', message: 'Password must be at least 6 characters.' });
      return;
    }

    if (password !== confirmPassword) {
      setFeedback({ type: 'error', message: 'Passwords do not match.' });
      return;
    }

    setSubmitting(true);
    try {
      const res = await setupDirectPasswordLogin(password, username.trim() || undefined);
      setFeedback({
        type: 'success',
        message: `Direct login successfully ${isPasswordConfigured ? 'updated' : 'configured'}! You can now sign in with your ${res.username ? 'username ("' + res.username + '") or ' : ''}email and password.`
      });
      setPassword('');
      setConfirmPassword('');
    } catch (err: any) {
      console.error("Direct login setup error:", err);
      let msg = err.message || 'Failed to configure direct login.';
      if (msg.includes('requires-recent-login')) {
        msg = 'For security reasons, this action requires a recent sign-in. Please log out and sign in again before updating your password.';
      }
      setFeedback({ type: 'error', message: msg });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendResetEmail = async () => {
    if (!user.email) return;
    setResettingPassword(true);
    setFeedback(null);
    try {
      await resetPasswordForUser(user.email);
      setFeedback({
        type: 'success',
        message: `Password reset email sent to ${user.email}. Please check your inbox to set or update your password.`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to send password reset email.' });
    } finally {
      setResettingPassword(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        className="bg-[#0c0f17] border border-white/10 rounded-3xl w-full max-w-xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-white/10 bg-white/[0.02]">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white tracking-tight">Druid Account Settings</h2>
              <p className="text-xs text-slate-400">Manage your login credentials, direct password, and account security.</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/5 transition-all cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body content */}
        <div className="p-6 overflow-y-auto custom-scrollbar space-y-6">
          {/* Feedback alerts */}
          {feedback && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              className={cn(
                "p-4 rounded-xl text-xs font-medium border flex items-start gap-3",
                feedback.type === 'success'
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                  : "bg-red-500/10 border-red-500/30 text-red-300"
              )}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-400" />
              )}
              <span className="leading-relaxed">{feedback.message}</span>
            </motion.div>
          )}

          {/* Profile overview card */}
          <div className="p-4 rounded-2xl bg-zinc-900/60 border border-white/5 space-y-3">
            <div className="text-[10px] font-mono uppercase tracking-widest text-slate-500 font-bold">Account Profile</div>
            <div className="flex items-center gap-4">
              <div className="h-12 w-12 rounded-full bg-zinc-800 border border-white/10 flex items-center justify-center text-sm font-bold text-white overflow-hidden shrink-0">
                {user.photoURL ? (
                  <img src={user.photoURL} alt="Avatar" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                ) : (
                  user.email?.slice(0, 2).toUpperCase() || 'DR'
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-white truncate text-sm">{profile?.displayName || user.displayName || 'Sales Professional'}</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-primary/10 text-primary border border-primary/20 capitalize">
                    {profile?.role || 'salesperson'}
                  </span>
                </div>
                <div className="text-xs text-slate-400 truncate mt-0.5 flex items-center gap-1.5">
                  <Mail className="h-3 w-3 text-slate-500" />
                  <span>{user.email}</span>
                </div>
                {profile?.username && (
                  <div className="text-[11px] text-slate-400 truncate mt-0.5 flex items-center gap-1.5 font-mono">
                    <UserIcon className="h-3 w-3 text-slate-500" />
                    <span>@{profile.username}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Connected login methods */}
          <div className="space-y-3">
            <div className="text-[10px] font-mono uppercase tracking-widest text-slate-500 font-bold">Connected Sign-in Methods</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Google Sign-in status */}
              <div className="p-3.5 rounded-xl bg-zinc-900/40 border border-white/5 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="h-7 w-7 rounded-lg bg-white/10 flex items-center justify-center text-white font-bold text-xs">
                    G
                  </div>
                  <div>
                    <div className="text-xs font-bold text-white">Google Sign-in</div>
                    <div className="text-[10px] text-slate-400">OAuth verification</div>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center gap-1">
                  <CheckCircle2 className="h-2.5 w-2.5" />
                  Connected
                </span>
              </div>

              {/* Direct Password login status */}
              <div className="p-3.5 rounded-xl bg-zinc-900/40 border border-white/5 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                    <Lock className="h-3.5 w-3.5" />
                  </div>
                  <div>
                    <div className="text-xs font-bold text-white">Direct Login</div>
                    <div className="text-[10px] text-slate-400">Username & Password</div>
                  </div>
                </div>
                {isPasswordConfigured ? (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center gap-1">
                    <CheckCircle2 className="h-2.5 w-2.5" />
                    Active
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/20">
                    Not Set Up
                  </span>
                )}
              </div>
            </div>

            <p className="text-[11px] text-slate-400 leading-relaxed bg-primary/5 border border-primary/15 p-3 rounded-xl">
              💡 <strong>Unified Account Guarantee:</strong> Setting up a username & password connects directly to your existing account. All of your scanned leads, projects, email templates, and claims remain 100% synchronized whether you sign in with Google or your password.
            </p>
          </div>

          {/* Form to set up or change password & username */}
          <form onSubmit={handleSaveDirectLogin} className="space-y-4 pt-1">
            <div className="text-[10px] font-mono uppercase tracking-widest text-slate-500 font-bold">
              {isPasswordConfigured ? "Update Username & Password" : "Set Up Direct Sign-In"}
            </div>

            {/* Username field */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-300 block">
                Username <span className="text-slate-500 font-normal">(optional handle for direct login)</span>
              </label>
              <div className="relative">
                <UserIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500" />
                <input
                  type="text"
                  placeholder="e.g. alex_druid"
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
                  className="w-full bg-zinc-950/80 border border-white/10 rounded-xl pl-9 pr-3 py-2 text-xs text-white focus:outline-none focus:border-primary/50 font-mono"
                />
              </div>
              <p className="text-[10px] text-slate-500">You can use either this username or your email address ({user.email}) to sign in.</p>
            </div>

            {/* Password field */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-300 block">
                {isPasswordConfigured ? "New Password" : "Password"} <span className="text-red-400">*</span>
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500" />
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="At least 6 characters"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full bg-zinc-950/80 border border-white/10 rounded-xl pl-9 pr-10 py-2 text-xs text-white focus:outline-none focus:border-primary/50 font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white p-0.5 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {/* Confirm Password field */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-300 block">
                Confirm Password <span className="text-red-400">*</span>
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500" />
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="Re-enter your password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full bg-zinc-950/80 border border-white/10 rounded-xl pl-9 pr-3 py-2 text-xs text-white focus:outline-none focus:border-primary/50 font-mono"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
              <button
                type="button"
                onClick={handleSendResetEmail}
                disabled={resettingPassword}
                className="text-xs text-slate-400 hover:text-primary transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Send className="h-3 w-3" />
                <span>{resettingPassword ? "Sending reset..." : "Send password reset link to email"}</span>
              </button>

              <button
                type="submit"
                disabled={submitting}
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-primary text-slate-900 font-bold text-xs hover:bg-secondary transition-all cursor-pointer shadow-lg shadow-primary/20 flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    <span>Saving Credentials...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>{isPasswordConfigured ? "Update Password" : "Save Direct Sign-In"}</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      </motion.div>
    </div>
  );
};
