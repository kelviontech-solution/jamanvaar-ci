import { activeAdminBranch } from '../../adminBranchScope';
import { PlanOnboarding } from '../dashboard/PlanOnboarding';
import { useEffect, useRef, useState } from 'react';
import { Modal, CachedImg } from '@jamanvaar/ui';
import { PREBUILT_MENU_TEMPLATES, TableRepository, StaffRepository, PrinterRepository } from '@jamanvaar/database';
import { formatINR } from '@jamanvaar/utils';
import { qrApi, API_BASE, type AppCode } from '../../cloud/cloudClient';
import { QrAdminApi } from '../../cloud/qrAdminClient';
import { records, writeMany } from './QrCatalog';
import { requestQrLeave, useQrUnsavedChanges } from './useQrUnsavedChanges';
import { QR_FIELD, QR_BUTTON, QR_BUTTON_SECONDARY } from './qrUi';
const field = QR_FIELD,
  button = QR_BUTTON_SECONDARY,
  primaryButton = QR_BUTTON,
  box = 'rounded-2xl border bg-white p-5 space-y-4';
const hash = (s: string) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0).toString(36);
};
/** So a browser refresh or an accidental tab switch mid-review doesn't silently lose price edits
 * nobody has saved to the server yet; cleared once a template is actually imported or published. */
const DRAFT_KEY = 'jv_qr_onboarding_draft_v1';
type OnboardingDraft = { templateId: string; chosen: number[]; prices: Record<string, number>; tax: string; step: number };
function loadOnboardingDraft(): Partial<OnboardingDraft> {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}'); } catch { return {}; }
}
export function QrOnboarding({onNavigate,enabledApps,kioskCount}:{onNavigate?:(page:string)=>void;enabledApps?:AppCode[];kioskCount?:number} = {}) {
  const initialDraft = useRef(loadOnboardingDraft()).current;
  const [step, setStep] = useState(initialDraft.step ?? 0),
    [maxStepReached, setMaxStepReached] = useState(initialDraft.step ?? 0),
    [templateId, setTemplateId] = useState(initialDraft.templateId ?? ''),
    [chosen, setChosen] = useState<number[]>(initialDraft.chosen ?? []),
    [prices, setPrices] = useState<Record<string, number>>(initialDraft.prices ?? {}),
    [tax, setTax] = useState(initialDraft.tax ?? '5'),
    [reviewed, setReviewed] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [review, setReview] = useState<any>(null),
    [preview, setPreview] = useState<any>(null),
    [option, setOption] = useState<any>(null),
    [taxDraft, setTaxDraft] = useState<any>(null),
    [justPublished, setJustPublished] = useState(false),
    [showFullWizard, setShowFullWizard] = useState(false),
    [previewError, setPreviewError] = useState(''),
    [planRefreshToken, setPlanRefreshToken] = useState(0);
  const goToStep = (i: number) => { setStep(i); setMaxStepReached((m) => Math.max(m, i)); };
  const openGuestPreview = async () => {
    setPreviewError('');
    if (!activeAdminBranch || activeAdminBranch === 'all') { setPreviewError('Choose a single branch above to preview its guest menu.'); return; }
    try {
      const page = await QrAdminApi.menuCodes(activeAdminBranch);
      const existing = page.rows.find((r) => r.status === 'ACTIVE' && r.url);
      const url = existing?.url ?? (await QrAdminApi.menuCode(activeAdminBranch, 'Menu preview')).url;
      if (!url) throw new Error('No preview link is available for this branch yet.');
      window.open(url, '_blank', 'noopener');
    } catch (e) {
      setPreviewError((e as Error).message);
    }
  };
  const saved = useRef(false);
  useQrUnsavedChanges((!!templateId && !saved.current) || !!option || !!taxDraft);
  useEffect(() => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ templateId, chosen, prices, tax, step })); } catch {}
  }, [templateId, chosen, prices, tax, step]);
  const clearDraft = () => { try { localStorage.removeItem(DRAFT_KEY); } catch {} };
  const template = PREBUILT_MENU_TEMPLATES.find((t) => t.id === templateId),
    selected = template?.categories.filter((_, i) => chosen.includes(i)) || [];
  const inspect = async () => {
    try {
      const [status, menu] = await Promise.all([qrApi('/api/v1/menu/draft-status'), qrApi('/api/v1/menu/preview')]);
      setReview(status);
      setPreview(menu);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void inspect();
  }, []);
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setJustPublished(false);
    try {
      await fn();
      await inspect();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function importDraft() {
    if (!template || !selected.length || !reviewed) throw Error('Select categories and confirm your prices first');
    const [existingCats, existingItems, existingTaxes] = await Promise.all([records('MENU_CATEGORY'), records('MENU_ITEM'), records('TAX_GROUP')]);
    const cats: any[] = [],
      items: any[] = [],
      groups: any[] = [],
      rate = Number(tax);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw Error('Enter a tax percentage between 0 and 100');
    let taxId = existingTaxes.find((t) => Number(t.cgstPercent) + Number(t.sgstPercent) === rate && t.isActive !== false)?.id;
    if (rate > 0 && !taxId) {
      taxId = 'qr-template-tax-' + hash(String(rate));
      await writeMany('TAX_GROUP', [
        { id: taxId, name: `GST ${rate}%`, cgstPercent: rate / 2, sgstPercent: rate / 2, igstPercent: rate, isInclusive: false, isActive: true }
      ]);
    }
    let skipped = 0;
    for (const cat of selected) {
      const id = existingCats.find((c) => c.name.toLowerCase() === cat.name.toLowerCase())?.id || 'qr-template-cat-' + hash(template.id + cat.slug + cat.name);
      if (!existingCats.some((c) => c.id === id))
        cats.push({
          id,
          name: cat.name,
          slug: cat.slug,
          imageUrl: cat.imageUrl,
          iconName: cat.iconName,
          description: cat.description,
          isActive: true,
          sortOrder: existingCats.length + cats.length
        });
      for (const item of cat.items) {
        if (existingItems.some((i) => i.sku === item.sku || (i.categoryId === id && i.name.toLowerCase() === item.name.toLowerCase()))) {
          skipped++;
          continue;
        }
        const key = template.id + cat.name + item.sku,
          itemId = 'qr-template-item-' + hash(key),
          price = prices[item.sku] ?? item.suggestedPrice,
          modifierGroupIds: string[] = [];
        for (const [kind, values] of [
          ['Size', item.variants],
          ['Add-ons', item.addons]
        ] as const) {
          if (!values?.length) continue;
          const groupId = 'qr-template-group-' + hash(key + kind);
          modifierGroupIds.push(groupId);
          groups.push({
            id: groupId,
            name: item.name + ' / ' + kind,
            minSelections: kind === 'Size' ? 1 : 0,
            maxSelections: kind === 'Size' ? 1 : values.length,
            isRequired: kind === 'Size',
            options: values.map((v, i) => ({
              id: groupId + '-' + i,
              name: v.name,
              priceDelta: kind === 'Size' ? Math.max(0, v.price - item.suggestedPrice) : v.price,
              isAvailable: true,
              isDefault: kind === 'Size' && i === 0
            }))
          });
        }
        for (const sourceId of item.modifierGroupIds || []) {
          const source = template.modifierGroups?.find((g) => g.id === sourceId);
          if (source) {
            const groupId = 'qr-template-group-' + hash(template.id + sourceId);
            modifierGroupIds.push(groupId);
            if (!groups.some((g) => g.id === groupId))
              groups.push({ ...source, id: groupId, options: source.options.map((o, i) => ({ ...o, id: groupId + '-' + i, groupId })) });
          }
        }
        items.push({
          ...item,
          id: itemId,
          categoryId: id,
          price,
          isAvailable: true,
          qrEnabled: true,
          modifierGroupIds,
          ...(taxId ? { taxGroupId: taxId } : {})
        });
      }
    }
    if (cats.length) await writeMany('MENU_CATEGORY', cats);
    if (groups.length) await writeMany('MODIFIER_GROUP', groups);
    if (items.length) await writeMany('MENU_ITEM', items);
    saved.current = true;
    clearDraft();
    setNotice(items.length + ' dishes saved to the shared draft; ' + skipped + ' existing dishes kept. Review before publishing.');
    setPlanRefreshToken((t) => t + 1);
    goToStep(2);
  }
  const itemsExist = (preview?.items?.length ?? 0) > 0;
  const step0Done = chosen.length > 0 || itemsExist;
  const step1Done = reviewed || saved.current;
  const step2Done = maxStepReached > 2;
  const publishedClean = !!review && !review.hasUnpublishedChanges && (review.publishedVersion ?? 0) > 0;
  const stepDone = [step0Done, step1Done, step2Done, publishedClean];
  const setupComplete = publishedClean && itemsExist;
  return (
    <div className="space-y-5">
      {error && (
        <p role="alert" className="rounded-xl bg-rose-50 p-4">
          {error}
        </p>
      )}
      {justPublished ? (
        <section className={box + ' bg-emerald-50 border-emerald-200'}>
          <h2 className="text-xl font-bold text-emerald-900">✓ Your guest menu is live</h2>
          <p>{notice}</p>
          <div className="flex flex-wrap gap-3 items-center">
            <button className={primaryButton} onClick={() => void openGuestPreview()}>
              Preview your guest menu
            </button>
            <button className={button} onClick={() => setJustPublished(false)}>
              Back to setup
            </button>
          </div>
          {previewError && <p role="alert" className="text-xs">{previewError}</p>}
        </section>
      ) : notice ? (
        <p role="status" className="rounded-xl bg-emerald-50 p-4">
          {notice}
        </p>
      ) : null}
      {setupComplete && !showFullWizard ? (
        <section className={box}>
          <h2 className="text-xl font-bold">✓ Guest menu setup complete</h2>
          <p>Your menu is published with no changes waiting. Reopen this checklist only if you want to load another template or re-check publication.</p>
          <div className="flex flex-wrap gap-3">
            <button className={primaryButton} onClick={() => void openGuestPreview()}>
              Preview your guest menu
            </button>
            <button className={button} onClick={() => setShowFullWizard(true)}>
              Make changes
            </button>
          </div>
          {previewError && <p role="alert" className="text-xs">{previewError}</p>}
        </section>
      ) : (
        <>
          <section className={box}>
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h2 className="text-xl font-bold">Set up your guest menu</h2>
                <p>
                  Choose a cuisine, select whole categories, review your prices and options, then publish. Existing dishes stay intact. Menu changes are
                  shared with your restaurant apps.
                </p>
              </div>
              {setupComplete && (
                <button className={button} onClick={() => setShowFullWizard(false)}>
                  Hide checklist
                </button>
              )}
            </div>
            <ol className="flex flex-wrap gap-3">
              {['Choose template', 'Review dishes', 'Options & taxes', 'Publish review'].map((s, i) => (
                <li key={s}>
                  <button
                    className={button}
                    aria-current={step === i ? 'step' : undefined}
                    onClick={() => {
                      goToStep(i);
                      void inspect();
                    }}
                  >
                    {stepDone[i] ? '✓' : `${i + 1}.`} {s}
                  </button>
                </li>
              ))}
            </ol>
          </section>
          {step === 0 && (
        <section className={box}>
          <div className="rounded-xl border border-dashed p-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs">Already have your own dishes (added one at a time, or via CSV import)? Skip the cuisine template below.</p>
            <button className={button} onClick={() => goToStep(2)}>
              Skip to options &amp; publish
            </button>
          </div>
          <label>
            Cuisine template
            <select
              className={field}
              aria-label="Cuisine template"
              value={templateId}
              onChange={async (e) => {
                const id = e.target.value;
                if (!(await requestQrLeave())) return;
                saved.current = false;
                setTemplateId(id);
                setChosen([]);
                setPrices({});
                setReviewed(false);
              }}
            >
              <option value="">Choose a restaurant niche</option>
              {PREBUILT_MENU_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} / {t.cuisine}
                </option>
              ))}
            </select>
          </label>
          {template && (
            <>
              <p>{template.description}</p>
              <button className={button} onClick={() => setChosen(template.categories.map((_, i) => i))}>
                Select complete template
              </button>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {template.categories.map((c, i) => (
                  <label key={i} className="rounded-xl border p-3 flex items-center gap-3">
                    <input
                      type="checkbox"
                      checked={chosen.includes(i)}
                      onChange={(e) => setChosen(e.target.checked ? [...chosen, i] : chosen.filter((n) => n !== i))}
                    />
                    {c.imageUrl && <CachedImg src={c.imageUrl} apiBase={API_BASE} alt={c.name} className="w-16 h-16 rounded-lg object-cover" />}
                    <span>
                      {c.name}
                      <small className="block">{c.items.length} dishes</small>
                    </span>
                  </label>
                ))}
              </div>
              <button className={primaryButton} disabled={!chosen.length} onClick={() => goToStep(1)}>
                Review selected dishes
              </button>
            </>
          )}
        </section>
      )}
      {step === 1 && (
        <section className={box}>
          <h3 className="font-bold">Suggested prices need your review</h3>
          <p>
            Review current pricing and local tax treatment. Variant surcharges retain the template's suggested price differences and can be edited before
            publication.
          </p>
          <div className="max-h-[55vh] overflow-auto grid gap-3 sm:grid-cols-2">
            {selected
              .flatMap((c) => c.items)
              .map((item) => (
                <article key={item.sku} className="rounded-xl border p-3">
                  <div className="flex gap-3">
                    {item.imageUrl && <CachedImg src={item.imageUrl} apiBase={API_BASE} alt={item.name} className="h-20 w-20 rounded-lg object-cover" />}
                    <div>
                      <b>{item.name}</b>
                      <p className="text-xs">{item.description}</p>
                      <small>
                        {item.variants?.length || 0} variants / {item.addons?.length || 0} add-ons
                      </small>
                    </div>
                  </div>
                  <label>
                    Price for {item.name}
                    <input
                      className={field}
                      type="number"
                      min="0"
                      max="100000"
                      step=".01"
                      value={prices[item.sku] ?? item.suggestedPrice}
                      onChange={(e) => {
                        setReviewed(false);
                        setPrices({ ...prices, [item.sku]: Number(e.target.value) });
                      }}
                    />
                  </label>
                </article>
              ))}
          </div>
          <label>
            Exclusive tax percentage (confirm with your accountant)
            <input
              className={field}
              type="number"
              min="0"
              max="100"
              step=".01"
              value={tax}
              onChange={(e) => {
                setReviewed(false);
                setTax(e.target.value);
              }}
            />
          </label>
          <label className="block">
            <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> I reviewed these prices and tax settings
          </label>
          <button className={primaryButton} disabled={busy || !selected.length || !reviewed} onClick={() => void run(importDraft)}>
            Save selected template to draft
          </button>
          <p className="text-xs">If a save fails partway, retrying is safe: dishes already saved (matched by SKU or name) are skipped, not duplicated.</p>
        </section>
      )}
      {step === 2 && (
        <section className={box}>
          <h3 className="font-bold">Author options and taxes</h3>
          <p>
            Save reusable option groups here, then attach them to dishes in Menu & Availability. Use the shared dish editor to correct prices, descriptions and
            photos before publishing.
          </p>
          <button className={button} onClick={() => setOption({ name: '', required: false, options: [{ name: '', priceDelta: 0 }] })}>
            Create variants / add-ons
          </button>{' '}
          <button className={button} onClick={() => setTaxDraft({ name: '', rate: 0, inclusive: false })}>
            Create tax group
          </button>
          <a className={button} href="?tab=MENU">
            Edit dishes and attach options
          </a>
          <p className="text-xs">Opens Menu &amp; Availability. Your place in this setup is saved automatically — come back to this tab afterwards to review and publish.</p>
          <button
            className={primaryButton}
            onClick={() => {
              goToStep(3);
              void inspect();
            }}
          >
            Review publication
          </button>
        </section>
      )}
      {step === 3 && (
        <section className={box}>
          <h3 className="font-bold">Guest publication review</h3>
          <details><summary>Changes to the published menu: {review?.changes?.added?.length||0} added / {review?.changes?.updated?.length||0} updated / {review?.changes?.removed?.length||0} removed</summary>{(['added','updated','removed'] as const).map(kind=><div key={kind}><b>{kind}</b><ul>{review?.changes?.[kind]?.map((i:any)=><li key={i.id}>{i.name}</li>)}</ul></div>)}</details>
          <p>
            Published version {review?.publishedVersion || 0} / {review?.hasUnpublishedChanges ? 'Changes waiting' : 'Up to date'}. Publishing changes the
            shared restaurant menu.
          </p>
          <p>
            {preview?.items?.length || 0} visible dishes / {preview?.hidden?.length || 0} hidden dishes
          </p>
          {[...(review?.errors || []), ...(review?.warnings || [])].map((m, i) => (
            <p key={i}>{m}</p>
          ))}
          <details>
            <summary>Why dishes are hidden</summary>
            <pre className="whitespace-pre-wrap text-xs">{JSON.stringify(preview?.hidden || [], null, 2)}</pre>
          </details>
          <div className="grid gap-3 sm:grid-cols-3">
            {preview?.items?.slice(0, 12).map((i: any) => (
              <article key={i.id} className="rounded-xl border p-3">
                {i.imageUrl && <CachedImg src={i.imageUrl} apiBase={API_BASE} alt={i.name} className="w-full h-32 rounded-lg object-cover" />}
                <b>{i.name}</b>
                <p>{formatINR(i.price)}</p>
                <small>{i.options?.length || 0} option groups</small>
              </article>
            ))}
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              className={primaryButton}
              disabled={busy || !review?.hasUnpublishedChanges || !!review?.errors?.length}
              onClick={() =>
                void run(async () => {
                  await qrApi('/api/v1/menu/publish', { method: 'POST', body: JSON.stringify({ note: 'QR guided onboarding publication' }) });
                  saved.current = true;
                  clearDraft();
                  setNotice('Shared menu published. Check your table QR on a phone before opening service.');
                  setJustPublished(true);
                  setPlanRefreshToken((t) => t + 1);
                })
              }
            >
              Publish reviewed menu
            </button>
            <button className={button} onClick={() => void openGuestPreview()}>
              Preview your guest menu
            </button>
          </div>
          {previewError && <p role="alert" className="text-xs">{previewError}</p>}
        </section>
      )}
        </>
      )}
      <Modal isOpen={!!option} title="Create option group" onClose={async () => {if(!busy && await requestQrLeave())setOption(null);}}>
        {option && (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const id = crypto.randomUUID();
                await writeMany('MODIFIER_GROUP', [
                  {
                    id,
                    name: option.name,
                    isRequired: option.required,
                    minSelections: option.required ? 1 : 0,
                    maxSelections: option.required ? 1 : option.options.length,
                    options: option.options.map((o: any, i: number) => ({ id: id + '-' + i, ...o, isAvailable: true, isDefault: option.required && i === 0 }))
                  }
                ]);
                setOption(null);
                setNotice('Option group saved; attach it in the dish editor.');
              });
            }}
          >
            <label>
              Group name
              <input className={field} required maxLength={120} value={option.name} onChange={(e) => setOption({ ...option, name: e.target.value })} />
            </label>
            <label>
              <input type="checkbox" checked={option.required} onChange={(e) => setOption({ ...option, required: e.target.checked })} /> Required single choice
              (variant)
            </label>
            {option.options.map((o: any, i: number) => (
              <div className="grid grid-cols-2 gap-2" key={i}>
                <label>
                  Option {i + 1} name
                  <input
                    className={field}
                    required
                    value={o.name}
                    onChange={(e) =>
                      setOption({ ...option, options: option.options.map((v: any, n: number) => (n === i ? { ...v, name: e.target.value } : v)) })
                    }
                  />
                </label>
                <label>
                  Extra price (INR)
                  <input
                    className={field}
                    type="number"
                    min="0"
                    step=".01"
                    required
                    value={o.priceDelta}
                    onChange={(e) =>
                      setOption({ ...option, options: option.options.map((v: any, n: number) => (n === i ? { ...v, priceDelta: Number(e.target.value) } : v)) })
                    }
                  />
                </label>
              </div>
            ))}
            <button
              type="button"
              className={button}
              disabled={option.options.length >= 30}
              onClick={() => setOption({ ...option, options: [...option.options, { name: '', priceDelta: 0 }] })}
            >
              Add option
            </button>
            <button className={button} disabled={busy}>
              Save option group
            </button>{error&&<p role="alert">{error}</p>}
          </form>
        )}
      </Modal>
      <Modal isOpen={!!taxDraft} title="Create tax group" onClose={async () => {if(!busy && await requestQrLeave())setTaxDraft(null);}}>
        {taxDraft && (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const id = crypto.randomUUID(),
                  rate = Number(taxDraft.rate);
                await writeMany('TAX_GROUP', [
                  { id, name: taxDraft.name, cgstPercent: rate / 2, sgstPercent: rate / 2, igstPercent: rate, isInclusive: taxDraft.inclusive, isActive: true }
                ]);
                setTaxDraft(null);
                setNotice('Tax group saved; assign it to dishes before publication.');
              });
            }}
          >
            <label>
              Tax group name
              <input className={field} required value={taxDraft.name} onChange={(e) => setTaxDraft({ ...taxDraft, name: e.target.value })} />
            </label>
            <label>
              Tax percentage
              <input
                className={field}
                type="number"
                min="0"
                max="100"
                step=".01"
                required
                value={taxDraft.rate}
                onChange={(e) => setTaxDraft({ ...taxDraft, rate: Number(e.target.value) })}
              />
            </label>
            <label>
              <input type="checkbox" checked={taxDraft.inclusive} onChange={(e) => setTaxDraft({ ...taxDraft, inclusive: e.target.checked })} /> Price includes
              this tax
            </label>
            <button className={button} disabled={busy}>
              Save tax group
            </button>{error&&<p role="alert">{error}</p>}
          </form>
        )}
      </Modal>
      {activeAdminBranch && activeAdminBranch !== 'all' && (
        <div className="pt-4 border-t border-dashed space-y-2">
          <h3 className="font-bold">Overall QR ordering setup (separate from the steps above)</h3>
          {/* Owner audit (master prompt): "a unified single 8-step QR+Kiosk guided setup wizard".
              PlanOnboarding/onboardingStepIds already builds that exact step list (menu, publish,
              tables, staff, printer, kiosk, qr, test) for whichever products a restaurant actually
              has -- it just used to always be called with apps=['QR_ORDERING'] and all-zero
              counts here, so it silently never grew past 4 steps or reflected real setup
              progress. Passing the restaurant's real enabled products and real counts lets the
              same, already-built checklist actually become the full 8-step flow where it applies. */}
          <PlanOnboarding apps={enabledApps ?? ['QR_ORDERING']} branchId={activeAdminBranch} counts={{menu:preview?.items?.length ?? 0,tables:TableRepository.getAllTables().length,staff:StaffRepository.getAllUsers().length,printers:PrinterRepository.getAllPrinters().length,kiosks:kioskCount ?? 0}} onNavigate={page=>onNavigate?.(page==='QR_ORDERING'?'TABLES':page)} refreshToken={planRefreshToken}/>
        </div>
      )}
    </div>
  );
}
