import React, { useEffect, useState } from 'react';
import { ConciergeBell } from 'lucide-react';
import { SettingsSaveBar, SettingsSection } from '@jamanvaar/ui';
import { CloudApiError, cloudSetupHint, fetchCaptainServesTables, isCloudConnected, isCloudLoggedIn, saveCaptainServesTables } from '../../cloud/cloudClient';

const CHOICES = [
  { captain: true, label: 'Captain app serves tables', help: 'The kitchen marks food ready, then the captain marks it served. A branch with no Captain app set up is served by the kitchen.' },
  { captain: false, label: 'Kitchen / counter staff serve tables', help: 'No captain: every kitchen screen shows the "Served to table" button.' }
];

/** One choice for every kitchen screen and station of this restaurant. */
export const TableServiceSettings: React.FC<{ showToast: (msg: string) => void }> = ({ showToast }) => {
  const ready = isCloudConnected() && isCloudLoggedIn();
  const [saved, setSaved] = useState<boolean | null>(null);
  const [value, setValue] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    if (!ready) return;
    fetchCaptainServesTables()
      .then((captain) => {
        setSaved(captain);
        setValue(captain);
      })
      .catch((err) => setError(err instanceof CloudApiError ? err.message : 'Could not load the table service setting.'));
  }, [ready]);

  async function save() {
    setError(null);
    setSaving(true);
    try {
      const captain = await saveCaptainServesTables(value);
      setSaved(captain);
      setJustSaved(true);
      showToast('Table service saved. Kitchen screens pick it up within a minute.');
    } catch (err) {
      setError(err instanceof CloudApiError ? err.message : 'Could not save.');
    } finally {
      setSaving(false);
    }
  }

  const dirty = saved !== null && saved !== value;
  const saveState = saving ? 'saving' : error ? 'error' : justSaved && !dirty ? 'saved' : dirty ? 'dirty' : 'idle';

  return (
    <SettingsSection
      icon={<ConciergeBell className="w-5 h-5" />}
      title="Who serves table orders"
      description="Applies to every kitchen screen and station. Parcels are always handed over by the kitchen or counter."
      footer={
        ready ? (
          <SettingsSaveBar
            state={saveState}
            onSave={save}
            disableWhenClean
            scope="all kitchen screens of this restaurant"
            message={saveState === 'saved' ? 'Saved. Kitchen screens pick it up within a minute.' : error ?? undefined}
          />
        ) : undefined
      }
    >
      {!ready ? (
        <p className="text-xs text-[#4A5568]">{cloudSetupHint()} You need it to change who serves tables.</p>
      ) : (
        <div role="radiogroup" aria-label="Who serves table orders" className="space-y-2">
          {CHOICES.map((c) => (
            <label key={String(c.captain)} className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer ${value === c.captain ? 'border-jaman-navy bg-jaman-cream' : 'border-jaman-border bg-white'}`}>
              <input
                type="radio"
                name="table-service"
                className="mt-0.5 accent-brand"
                checked={value === c.captain}
                disabled={saved === null}
                onChange={() => { setJustSaved(false); setError(null); setValue(c.captain); }}
              />
              <span>
                <span className="block text-sm font-bold text-jaman-navy">{c.label}</span>
                <span className="block text-xs text-[#4A5568]">{c.help}</span>
              </span>
            </label>
          ))}
        </div>
      )}
    </SettingsSection>
  );
};
