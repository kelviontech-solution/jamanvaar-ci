import React from 'react';
import { HelpCircle } from 'lucide-react';

export interface ActivationHelpNoteProps {
  /** What this device is, in the sentence "your restaurant owner receives one key per ___" — e.g. "terminal", "kiosk", "tablet". */
  deviceNoun: string;
  /** Match the parent JamanvaarAuthLayout's theme — a light cream box reads as a mistake sitting on a dark kitchen-display card. */
  dark?: boolean;
}

/** One short line under every activation form saying where a key comes from (kept deliberately brief). */
export const ActivationHelpNote: React.FC<ActivationHelpNoteProps> = ({ deviceNoun, dark = false }) => (
  <p className={`flex items-center justify-center gap-1.5 text-xs font-medium ${dark ? 'text-[#8CA0B3]' : 'text-slate-500'}`}>
    <HelpCircle className="w-3.5 h-3.5 text-[#E66817] shrink-0" />
    <span>No key? Your restaurant owner gets one per {deviceNoun} from JAMANVAAR.</span>
  </p>
);

export default ActivationHelpNote;
