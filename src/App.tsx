import React, { useState } from 'react';
import { FirebaseProvider, useFirebase } from '@/src/components/FirebaseProvider';
import { ErrorBoundary } from '@/src/components/ErrorBoundary';
import { Mode } from '@/src/types';
import Navigation from '@/src/components/Navigation';
import ResearchMode from '@/src/components/ResearchMode';
import BrowseMode from '@/src/components/BrowseMode';
import PipelineMode from '@/src/components/PipelineMode';
import AdminMode from '@/src/components/AdminMode';
import TemplatesMode from '@/src/components/TemplatesMode';
import LeaderboardMode from '@/src/components/LeaderboardMode';
import WebsiteTrafficMode from '@/src/components/WebsiteTrafficMode';
import { LoginView } from '@/src/components/LoginView';
import { motion } from 'motion/react';
import { Zap } from 'lucide-react';
import { cn } from '@/src/lib/utils';

const AppContent = () => {
  const { user, loading, profile } = useFirebase();
  const [mode, setMode] = useState<Mode>('browse');
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);

  if (loading) return (
    <div className="flex h-screen w-full items-center justify-center bg-background">
      <motion.div 
        animate={{ rotate: 360 }}
        transition={{ repeat: Infinity, duration: 1, ease: "linear" }}
      >
        <Zap className="h-10 w-10 text-primary" />
      </motion.div>
    </div>
  );

  if (!user) {
    return <LoginView />;
  }

  return (
    <div className="h-screen w-full flex flex-col mesh-bg text-slate-200 overflow-hidden font-sans">
      <Navigation 
        mode={mode} 
        setMode={setMode} 
        activeProjectId={activeProjectId}
        setActiveProjectId={setActiveProjectId}
      />
      
      <main className="flex-1 overflow-hidden relative pt-24">
        <div className="h-full w-full max-w-7xl mx-auto p-6 overflow-hidden flex flex-col relative">
          <div className={cn(
            "flex-1 overflow-auto custom-scrollbar flex flex-col transition-all duration-300 absolute inset-6",
            mode === 'browse' ? "opacity-100 scale-100 z-10 pointer-events-auto" : "opacity-0 scale-95 z-0 pointer-events-none"
          )}>
            <BrowseMode activeProjectId={activeProjectId} setMode={setMode} />
          </div>

          <div className={cn(
            "flex-1 overflow-auto custom-scrollbar flex flex-col transition-all duration-300 absolute inset-6",
            mode === 'research' ? "opacity-100 scale-100 z-10 pointer-events-auto" : "opacity-0 scale-95 z-0 pointer-events-none"
          )}>
            <ResearchMode activeProjectId={activeProjectId} setActiveProjectId={setActiveProjectId} />
          </div>

          <div className={cn(
            "flex-1 overflow-auto custom-scrollbar flex flex-col transition-all duration-300 absolute inset-6",
            mode === 'pipeline' ? "opacity-100 scale-100 z-10 pointer-events-auto" : "opacity-0 scale-95 z-0 pointer-events-none"
          )}>
            <PipelineMode activeProjectId={activeProjectId} />
          </div>

          <div className={cn(
            "flex-1 overflow-auto custom-scrollbar flex flex-col transition-all duration-300 absolute inset-6",
            mode === 'admin' ? "opacity-100 scale-100 z-10 pointer-events-auto" : "opacity-0 scale-95 z-0 pointer-events-none"
          )}>
            <AdminMode activeProjectId={activeProjectId} />
          </div>

          <div className={cn(
            "flex-1 overflow-auto custom-scrollbar flex flex-col transition-all duration-300 absolute inset-6",
            mode === 'templates' ? "opacity-100 scale-100 z-10 pointer-events-auto" : "opacity-0 scale-95 z-0 pointer-events-none"
          )}>
            <TemplatesMode />
          </div>

          <div className={cn(
            "flex-1 overflow-auto custom-scrollbar flex flex-col transition-all duration-300 absolute inset-6",
            mode === 'leaderboard' ? "opacity-100 scale-100 z-10 pointer-events-auto" : "opacity-0 scale-95 z-0 pointer-events-none"
          )}>
            <LeaderboardMode />
          </div>

          {profile?.role === 'admin' && (
            <div className={cn(
              "flex-1 overflow-auto custom-scrollbar flex flex-col transition-all duration-300 absolute inset-6",
              mode === 'traffic' ? "opacity-100 scale-100 z-10 pointer-events-auto" : "opacity-0 scale-95 z-0 pointer-events-none"
            )}>
              <WebsiteTrafficMode active={mode === 'traffic'} />
            </div>
          )}
          <div className={cn(
            "flex-1 overflow-auto custom-scrollbar flex flex-col transition-all duration-300 absolute inset-6",
            mode === 'metrics' ? "opacity-100 scale-100 z-10 pointer-events-auto" : "opacity-0 scale-95 z-0 pointer-events-none"
          )}>
            <div className="flex-1 bg-zinc-950/40 border border-white/5 rounded-2xl overflow-hidden flex flex-col h-full relative">
              <iframe
                src="/metrics/event-metrics.html"
                title="Event Market Intelligence"
                className="w-full h-full border-none"
              />
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <FirebaseProvider>
        <AppContent />
      </FirebaseProvider>
    </ErrorBoundary>
  );
}
