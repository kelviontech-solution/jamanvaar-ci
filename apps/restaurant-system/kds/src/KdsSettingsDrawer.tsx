import React, { useEffect, useState } from 'react';
import { X, LogOut, Volume2, VolumeX, Maximize, Minimize, SlidersHorizontal, Languages, GraduationCap, MonitorCog } from 'lucide-react';
import { StaffLanguagePicker, StaffPracticePanel, DisplayButtonSetting, sound, useStaffLanguage } from '@jamanvaar/ui';
import type { KitchenDisplayPreferences } from './displayPreferences';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  stationName: string;
  onSwitchStation: () => void;
  display: KitchenDisplayPreferences;
  onUpdateDisplay: (partial: Partial<KitchenDisplayPreferences>) => void;
  displayError: string;
}

const SECTION = 'space-y-2.5 py-4 border-b border-jaman-border last:border-0';
const LABEL = 'text-[11px] font-black uppercase tracking-wide text-slate-500 flex items-center gap-1.5';

/**
 * Bug #2 (Staff Practice floats over the header) and bug #4 (Display & station timing squashes the
 * cards) both came from the same root cause: a popover/<details> panel living inline in the header
 * flow, either absolutely-positioned over whatever happened to be below it, or pushing the board
 * down when opened. One gear-icon side drawer replaces both, plus everything else that was
 * scattered across the old header (language, JAMAN AI is a floating button instead, switch
 * station) -- it opens over nothing, and closes without leaving the board's layout any different.
 */
export const KdsSettingsDrawer: React.FC<Props> = ({ isOpen, onClose, stationName, onSwitchStation, display, onUpdateDisplay, displayError }) => {
  const { t } = useStaffLanguage();
  const [soundSettings, setSoundSettings] = useState(() => sound.getSettings());
  const [isFullscreen, setIsFullscreen] = useState(() => typeof document !== 'undefined' && !!document.fullscreenElement);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      // Some browsers refuse fullscreen outside a direct user gesture, or don't support it at all;
      // nothing to recover here beyond leaving the toggle as it was.
    }
  };

  const toggleSound = () => {
    const next = { ...soundSettings, enabled: !soundSettings.enabled };
    sound.setEnabled(next.enabled);
    setSoundSettings(next);
  };
  const setVolume = (volume: typeof soundSettings.volume) => {
    sound.setVolume(volume);
    setSoundSettings({ ...soundSettings, volume });
  };

  if (!isOpen) return null;

  return (
    <>
      <div className="fixed inset-0 bg-black/30 z-40" onClick={onClose} aria-hidden="true" />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Kitchen display settings"
        className="fixed right-0 top-0 bottom-0 w-full sm:w-96 max-w-full bg-white z-50 shadow-2xl overflow-y-auto"
      >
        <div className="sticky top-0 bg-white border-b border-jaman-border px-4 py-3 flex items-center justify-between z-10">
          <h2 className="font-black text-jaman-navy flex items-center gap-2"><SlidersHorizontal className="w-5 h-5" /> {t('Kitchen Display Settings')}</h2>
          <button type="button" aria-label="Close settings" onClick={onClose} className="min-h-11 min-w-11 rounded-xl flex items-center justify-center hover:bg-jaman-cream"><X className="w-5 h-5" /></button>
        </div>

        <div className="px-4">
          <div className={SECTION}>
            <span className={LABEL}>Station</span>
            <p className="text-sm font-bold text-jaman-navy">{stationName}</p>
            <button type="button" onClick={onSwitchStation} className="min-h-11 w-full rounded-xl border border-jaman-border flex items-center justify-center gap-2 font-bold text-sm text-slate-700 hover:bg-jaman-cream">
              <LogOut className="w-4 h-4" /> Switch Station
            </button>
          </div>

          <div className={SECTION}>
            <span className={LABEL}><Languages className="w-3.5 h-3.5" /> Language</span>
            <StaffLanguagePicker variant="sidebar" />
          </div>

          <div className={SECTION}>
            <span className={LABEL}><GraduationCap className="w-3.5 h-3.5" /> Training</span>
            <StaffPracticePanel />
          </div>

          <div className={SECTION}>
            <span className={LABEL}>Screen layout & timing</span>
            <label className="block text-sm font-bold text-jaman-navy">Density
              <select aria-label="Kitchen screen layout" value={display.density} onChange={(e) => onUpdateDisplay({ density: e.target.value as KitchenDisplayPreferences['density'] })} className="mt-1 block w-full min-h-11 rounded-xl border border-jaman-border px-3 text-sm">
                <option value="compact">Compact</option>
                <option value="comfortable">Comfortable / tablet</option>
                <option value="tv">Large / TV</option>
              </select>
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(['minimumMinutes', 'fallbackMinutes', 'maximumMinutes'] as const).map((field) => (
                <label key={field} className="text-[11px] font-bold text-slate-600 block">
                  {field === 'minimumMinutes' ? 'Min prep' : field === 'maximumMinutes' ? 'Max prep' : 'Default prep'}
                  <input aria-label={field} type="number" min="1" max="240" defaultValue={display[field]} onBlur={(e) => onUpdateDisplay({ [field]: Number(e.target.value) })} className="mt-1 block w-full min-h-11 rounded-xl border border-jaman-border px-2 text-sm" />
                </label>
              ))}
            </div>
            <p className="text-[11px] text-slate-500">Saved for this screen and station. A dish's own prep time takes precedence.</p>
            {displayError && <p role="alert" className="text-xs font-bold text-rose-700">{displayError}</p>}
          </div>

          <div className={SECTION}>
            <span className={LABEL}>Fullscreen kitchen mode</span>
            <button type="button" onClick={toggleFullscreen} className="min-h-11 w-full rounded-xl border border-jaman-border flex items-center justify-center gap-2 font-bold text-sm text-slate-700 hover:bg-jaman-cream">
              {isFullscreen ? <><Minimize className="w-4 h-4" /> Exit fullscreen</> : <><Maximize className="w-4 h-4" /> Enter fullscreen</>}
            </button>
          </div>

          <div className={SECTION}>
            <span className={LABEL}>Kitchen sounds</span>
            <button type="button" onClick={toggleSound} className="min-h-11 w-full rounded-xl border border-jaman-border flex items-center justify-center gap-2 font-bold text-sm text-slate-700 hover:bg-jaman-cream">
              {soundSettings.enabled ? <><Volume2 className="w-4 h-4" /> Sound on</> : <><VolumeX className="w-4 h-4" /> Sound off</>}
            </button>
            {soundSettings.enabled && (
              <div className="flex gap-2">
                {(['LOW', 'MEDIUM', 'HIGH'] as const).map((v) => (
                  <button key={v} type="button" onClick={() => setVolume(v)} className={`flex-1 min-h-11 rounded-xl border text-xs font-bold ${soundSettings.volume === v ? 'bg-jaman-navy text-white border-jaman-navy' : 'border-jaman-border text-slate-600'}`}>
                    {v.charAt(0) + v.slice(1).toLowerCase()}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className={SECTION}>
            <span className={LABEL}><MonitorCog className="w-3.5 h-3.5" /> Accessible display</span>
            <DisplayButtonSetting />
          </div>
        </div>
      </aside>
    </>
  );
};
