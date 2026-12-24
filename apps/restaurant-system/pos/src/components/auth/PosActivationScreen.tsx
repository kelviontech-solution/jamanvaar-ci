import React, { useState } from 'react';
import { db } from '@jamanvaar/database';
import { JAMANVAARStartup, JamanvaarAuthLayout, APP_HERO_IMAGES, ActivationNoticeBanner, ActivationHelpNote, TerminalOwnerSignIn, TerminalConnectingTo, TerminalStepHeading } from '@jamanvaar/ui';
import type { TerminalRestaurant } from '@jamanvaar/sync';
import { TERMINAL_API_BASE, setActivationRestaurant } from '../../cloud/cloudClient';
import { AlertCircle, ArrowRight } from 'lucide-react';

/**
 * Device activation gate -- this terminal has no cloud identity until an activation code is
 * redeemed. Extracted from App.tsx, which otherwise mixed this one-time setup screen in with
 * the main app's sync wiring and render shell.
 */
export const PosActivationScreen: React.FC<{
  activationCode: string;
  setActivationCode: (v: string) => void;
  activationError: string;
  isActivating: boolean;
  onSubmit: (e: React.FormEvent) => void;
}> = ({ activationCode, setActivationCode, activationError, isActivating, onSubmit }) => {
  // One-time setup: the owner/manager signs in first, so this screen shows WHICH restaurant the terminal is being
  // connected to, and offers a way back (Log out) before an activation key is spent. Never stored.
  const [owner, setOwner] = useState<{ restaurant: TerminalRestaurant; ownerName: string } | null>(null);
  return (
  <JAMANVAARStartup appName="POS Terminal" appType="POS" subtitle="Restaurant Operations Platform">
    <JamanvaarAuthLayout
      appIdentity="POS"
      appTitle="POS Counter"
      appSubtitle="Set up this counter"
      isLocalCoreUnauthorized={db.isLocalCoreUnauthorized()}
      isLocalCoreConnected={db.isLocalCoreConnected()}
      healthCheckUrl={db.localCoreHealthUrl()}
      heroHeadline="Smart Billing."
      heroHighlightWord="Better Dining."
      heroDescription="Fast, reliable and easy-to-use restaurant POS software built for modern Indian restaurants."
      capabilities={[
        { label: 'Fast Billing', icon: 'zap' },
        { label: 'Instant KOT', icon: 'printer' },
        { label: 'Table Management', icon: 'table' },
        { label: 'Offline First', icon: 'cloud' }
      ]}
      heroImages={APP_HERO_IMAGES.POS}
      footerNote="Role-Based Security • Instant Offline Boot • Role-based access"
    >
      <ActivationNoticeBanner />
      {!owner ? (
        <TerminalOwnerSignIn apiBase={TERMINAL_API_BASE} deviceType="POS" onVerified={(session) => { setActivationRestaurant(session.restaurant.id); setOwner(session); }} />
      ) : (<>
      <TerminalConnectingTo restaurant={owner.restaurant} ownerName={owner.ownerName} onLogout={() => { setActivationRestaurant(null); setOwner(null); setActivationCode(''); }} />
      <TerminalStepHeading step={2} title="Enter activation key" />
      <form onSubmit={onSubmit} className="space-y-3.5">
        <div>
          <label htmlFor="pos-activation-key" className="sr-only">Activation key</label>
          <input id="pos-activation-key"
            type="text"
            value={activationCode}
            onChange={(e) => setActivationCode(e.target.value)}
            placeholder="JMV-XXXX-XXXX-XXXX"
            required
            autoFocus
            className="w-full bg-jaman-cream border border-jaman-border focus:border-jaman-saffron focus:bg-white rounded-2xl px-4 py-3 text-sm font-mono text-jaman-navy font-semibold focus:outline-hidden transition-colors uppercase"
          />
        </div>
        {activationError && (
          <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 px-3.5 py-2 rounded-xl text-center flex items-center justify-center gap-1.5" role="alert">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{activationError}</span>
          </div>
        )}
        <button
          type="submit"
          disabled={isActivating || !activationCode.trim()}
          className="w-full py-4 rounded-2xl bg-jaman-navy hover:bg-[#163E5E] disabled:opacity-100 disabled:bg-[#5F6F80] disabled:shadow-none disabled:cursor-not-allowed text-white font-black text-sm shadow-md transition-all active:scale-98 cursor-pointer flex items-center justify-center gap-2"
        >
          <span>{isActivating ? 'Activating…' : 'Activate'}</span>
          {!isActivating && <ArrowRight className="w-4 h-4 text-jaman-saffronText" />}
        </button>
      </form>
      <ActivationHelpNote deviceNoun="terminal" />
      </>)}
    </JamanvaarAuthLayout>
  </JAMANVAARStartup>
  );
};
