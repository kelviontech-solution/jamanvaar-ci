import React, { useEffect, useState } from 'react';
import { db, AuditRepository } from '@jamanvaar/database';
import { COMPOSITION_DECLARATION, formatTaxPercent } from '@jamanvaar/utils';
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';
import { getCurrentAdminName } from '../../currentAdminIdentity';
import { MenuPublishPanel } from '../menu/MenuOptionsModule';
import { GST_RATES, gstExample, readGstSettings, saveGstSettings, setDishGst } from './gstSettings';

const card = 'bg-white border border-jaman-border rounded-2xl p-5 space-y-4';
const field = 'bg-jaman-ivory border border-jaman-border rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-brand';
const money = (n: number) => `₹${n.toFixed(2)}`;

type Choice = '5' | '18' | 'OTHER' | 'NONE' | 'COMPOSITION';
const CHOICES: Array<{ id: Choice; title: string; note: string }> = [
  { id: '5', title: '5% GST', note: 'Normal for restaurants, cafés, cloud kitchens and takeaway. CGST 2.5% + SGST 2.5%.' },
  { id: '18', title: '18% GST', note: 'Restaurants inside a hotel whose rooms cost more than ₹7,500 a night. CGST 9% + SGST 9%.' },
  { id: 'NONE', title: 'No GST', note: 'You are not registered for GST. No tax is added to bills.' },
  { id: 'COMPOSITION', title: 'Composition scheme', note: 'You have a GST number but pay a small fixed tax yourself. No tax is added, and each bill says "Bill of Supply" with the wording the law requires.' },
  { id: 'OTHER', title: 'Another rate', note: 'Only if your accountant has told you a different rate.' }
];
const choiceFor = (chargesGst: boolean, rate: number, composition: boolean): Choice => (composition ? 'COMPOSITION' : !chargesGst ? 'NONE' : rate === 5 ? '5' : rate === 18 ? '18' : 'OTHER');

const Option: React.FC<{ name: string; checked: boolean; onChange: () => void; title: string; note: string }> = ({ name, checked, onChange, title, note }) => (
  <label className={`flex items-start gap-3 rounded-xl border p-3.5 cursor-pointer ${checked ? 'border-brand bg-orange-50' : 'border-jaman-border bg-white'}`}>
    <input type="radio" name={name} checked={checked} onChange={onChange} className="mt-1" />
    <span><span className="block text-sm font-bold text-jaman-navy">{title}</span><span className="block text-xs text-slate-600 mt-0.5">{note}</span></span>
  </label>
);

export const GstTaxModule: React.FC<{ showToast: (m: string) => void; onOpenSettings: () => void }> = ({ showToast, onOpenSettings }) => {
  // Read on every render, so a change synced from another device shows here too.
  const [, refresh] = useState(0);
  useEffect(() => db.subscribe(() => refresh((n) => n + 1)), []);
  const settings = readGstSettings();
  const [touched, setTouched] = useState(false);
  const [choice, setChoice] = useState<Choice>(() => (settings.configured ? choiceFor(settings.chargesGst, settings.rate, settings.composition) : '5'));
  const [otherRate, setOtherRate] = useState(String(settings.rate || 5));
  const [inclusive, setInclusive] = useState(settings.inclusive);
  const [error, setError] = useState('');
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    if (touched || !settings.configured) return;
    setChoice(choiceFor(settings.chargesGst, settings.rate, settings.composition));
    setOtherRate(String(settings.rate || 5));
    setInclusive(settings.inclusive);
  }, [touched, settings.configured, settings.chargesGst, settings.rate, settings.composition, settings.inclusive]);
  const [pick, setPick] = useState('');
  const [pickRate, setPickRate] = useState('0');

  const exceptionRates = GST_RATES.filter((r) => r !== settings.rate);
  const exceptionRate = exceptionRates.find((r) => String(r) === pickRate) ?? exceptionRates[0];

  const composition = choice === 'COMPOSITION';
  const chargesGst = choice !== 'NONE' && !composition;
  const rate = !chargesGst ? 0 : choice === 'OTHER' ? Number(otherRate) : Number(choice);
  const dirty = !settings.configured || chargesGst !== settings.chargesGst || composition !== settings.composition || (chargesGst && rate !== settings.rate) || (chargesGst && inclusive !== settings.inclusive);
  const example = gstExample(Number.isFinite(rate) ? rate : 0, inclusive);
  const half = formatTaxPercent((Number.isFinite(rate) ? rate : 0) / 2);
  const gstin = db.restaurant.gstin?.trim();

  const run = (action: () => ReturnType<typeof readGstSettings>, message: string, details: string) => {
    try {
      action();
      setTouched(false);
      setError('');
      setChanges((n) => n + 1);
      AuditRepository.log({ action: 'GST_SETTINGS_CHANGED', category: 'MENU', details, username: getCurrentAdminName() });
      showToast(message);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    }
  };
  const save = () => run(
    () => saveGstSettings({ chargesGst, rate, inclusive, composition }),
    chargesGst ? `Saved. New bills charge ${formatTaxPercent(rate)}% GST.` : composition ? 'Saved. New bills are printed as a Bill of Supply.' : 'Saved. New bills carry no GST.',
    chargesGst ? `GST set to ${rate}%, ${inclusive ? 'included in' : 'added to'} menu prices` : composition ? 'GST set to composition scheme' : 'GST switched off'
  );

  const categories = [...db.categories].sort((a, b) => a.sortOrder - b.sortOrder);
  const dishes = db.menuItems.filter((i) => !i.archivedAt).sort((a, b) => a.name.localeCompare(b.name));
  const addException = () => {
    const ids = pick.startsWith('cat:') ? dishes.filter((d) => d.categoryId === pick.slice(4)).map((d) => d.id) : pick ? [pick.slice(5)] : [];
    if (!ids.length) { setError('Choose a dish or a category that has dishes in it.'); return; }
    run(() => setDishGst(ids, exceptionRate), `${ids.length === 1 ? 'Dish' : `${ids.length} dishes`} set to ${exceptionRate}% GST.`, `${ids.length} dish(es) set to ${exceptionRate}% GST`);
    setPick('');
  };

  return (
    <div className="space-y-5 max-w-7xl mx-auto">
      <div>
        <h1 id="settings-gst-rate" className="text-2xl sm:text-3xl font-bold text-jaman-navy">GST &amp; Tax</h1>
        <p className="text-sm text-slate-600 mt-1">Choose one GST rate for your whole menu. Every bill uses it automatically.</p>
      </div>

      {settings.configured
        ? <p className="flex items-center gap-2 text-sm font-bold text-emerald-700"><CheckCircle2 className="w-4 h-4" /> Now: {settings.chargesGst ? `${formatTaxPercent(settings.rate)}% GST, ${settings.inclusive ? 'included in menu prices' : 'added on top of menu prices'}` : settings.composition ? 'composition scheme, no GST on bills' : 'no GST on bills'}</p>
        : <p role="alert" className="flex items-center gap-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3"><AlertTriangle className="w-4 h-4 shrink-0" /> GST is not set up, so most bills carry no tax. 5% is selected below: press Save to use it.</p>}

      <section className={card}>
        <h2 className="text-base font-bold text-jaman-navy">1. How much GST do you charge?</h2>
        <div className="grid sm:grid-cols-2 gap-3">
          {CHOICES.map((c) => <Option key={c.id} name="gst-rate" checked={choice === c.id} onChange={() => { setTouched(true); setChoice(c.id); }} title={c.title} note={c.note} />)}
        </div>
        {choice === 'OTHER' && (
          <label className="flex items-center gap-2 text-sm font-bold text-slate-700">Total GST
            <input type="number" min={0} max={100} step="0.5" className={`${field} w-24`} value={otherRate} onChange={(e) => { setTouched(true); setOtherRate(e.target.value); }} /> %
          </label>
        )}
        {(chargesGst || composition) && !gstin && (
          <div className="flex flex-wrap items-center gap-3 text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-xl p-3">
            <span className="flex-1 min-w-[14rem]">Your GST number (GSTIN) is missing. {composition ? 'A composition restaurant must print it on every bill.' : 'Only a GST-registered restaurant may charge GST.'} If you are not registered, choose "No GST".</span>
            <button type="button" onClick={onOpenSettings} className="font-bold text-brand">Add GSTIN</button>
          </div>
        )}

        {chargesGst && (
          <>
            <h2 className="text-base font-bold text-jaman-navy pt-2">2. Do your menu prices already include GST?</h2>
            <div className="grid sm:grid-cols-2 gap-3">
              <Option name="gst-mode" checked={!inclusive} onChange={() => { setTouched(true); setInclusive(false); }} title="No, add GST on top" note="Most restaurants. GST is added at the bottom of the bill." />
              <Option name="gst-mode" checked={inclusive} onChange={() => { setTouched(true); setInclusive(true); }} title="Yes, already included" note="The guest pays exactly the menu price." />
            </div>
          </>
        )}

        {dirty && settings.configured && (
          <p className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
            Before: {settings.chargesGst ? `${formatTaxPercent(settings.rate)}% GST, ${settings.inclusive ? 'included in' : 'added on top of'} menu prices` : settings.composition ? 'composition scheme, no GST' : 'no GST'}
            {' → '}
            After (not saved yet): {chargesGst ? `${formatTaxPercent(Number.isFinite(rate) ? rate : 0)}% GST, ${inclusive ? 'included in' : 'added on top of'} menu prices` : composition ? 'composition scheme, no GST' : 'no GST'}
          </p>
        )}
        <div className="bg-jaman-ivory border border-jaman-border rounded-xl p-4 text-sm" data-testid="gst-example">
          <p className="font-bold text-jaman-navy mb-2">What a ₹100 dish looks like on the bill, with the change above (not yet saved)</p>
          {composition && <p className="text-xs text-slate-700 mb-2"><b>BILL OF SUPPLY</b><br />{COMPOSITION_DECLARATION}</p>}
          <dl className="space-y-1 max-w-xs">
            <div className="flex justify-between"><dt>Dish</dt><dd>{money(example.base)}</dd></div>
            {chargesGst && <div className="flex justify-between"><dt>CGST {half}%</dt><dd>{money(example.cgst)}</dd></div>}
            {chargesGst && <div className="flex justify-between"><dt>SGST {half}%</dt><dd>{money(example.sgst)}</dd></div>}
            <div className="flex justify-between font-bold border-t border-jaman-border pt-1"><dt>Guest pays</dt><dd>{money(example.total)}</dd></div>
          </dl>
        </div>

        {!chargesGst && settings.exceptions.length > 0 && <p className="text-xs text-slate-600">Saving also clears the separate GST rate on {settings.exceptions.length} dish(es).</p>}
        {error && <p role="alert" className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">{error}</p>}
        <button type="button" onClick={save} disabled={!dirty} className="min-h-11 px-6 rounded-xl bg-brand text-white text-sm font-bold disabled:opacity-50">{dirty ? 'Save GST' : 'Saved'}</button>
      </section>

      {settings.configured && settings.chargesGst && (
        <details className={card} open={settings.exceptions.length > 0}>
          <summary className="cursor-pointer text-base font-bold text-jaman-navy">Dishes with a different GST rate ({settings.exceptions.length})</summary>
          <p className="text-sm text-slate-600">Most restaurants leave this empty. Use it for things like alcohol, which has no GST. Ask your accountant if unsure.</p>
          {settings.exceptions.length > 0 && (
            <ul className="divide-y divide-jaman-border">
              {settings.exceptions.map((x) => (
                <li key={x.itemId} className="py-2 flex items-center justify-between gap-3 text-sm">
                  <span className="font-semibold text-jaman-navy">{x.name}</span>
                  <span className="flex items-center gap-3">{formatTaxPercent(x.rate)}%
                    <button type="button" aria-label={`Use the normal rate for ${x.name}`} onClick={() => run(() => setDishGst([x.itemId], null), `${x.name} is back on ${formatTaxPercent(settings.rate)}% GST.`, `${x.name} returned to the restaurant GST rate`)} className="inline-flex items-center gap-1 text-xs font-bold text-rose-600 min-h-9"><X className="w-3.5 h-3.5" /> Remove</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Dish or category" className={`${field} flex-1 min-w-[12rem]`} value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Choose a dish or category</option>
              <optgroup label="Whole category">{categories.map((c) => <option key={c.id} value={`cat:${c.id}`}>All of {c.name}</option>)}</optgroup>
              <optgroup label="One dish">{dishes.map((d) => <option key={d.id} value={`dish:${d.id}`}>{d.name}</option>)}</optgroup>
            </select>
            <select aria-label="GST rate for the dish" className={field} value={exceptionRate} onChange={(e) => setPickRate(e.target.value)}>
              {exceptionRates.map((r) => <option key={r} value={r}>{r === 0 ? 'No GST (0%)' : `${r}% GST`}</option>)}
            </select>
            <button type="button" onClick={addException} className="min-h-11 px-4 rounded-xl bg-jaman-navy text-white text-sm font-bold">Add</button>
          </div>
        </details>
      )}

      {changes > 0 && <MenuPublishPanel showToast={showToast} changeTick={changes} />}
      <p className="text-xs text-slate-500">Changes apply to new orders only. Bills already made keep the GST they were charged.</p>
    </div>
  );
};
