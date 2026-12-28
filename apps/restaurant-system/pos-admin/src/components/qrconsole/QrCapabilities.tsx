import { requestQrLeave, useQrUnsavedChanges } from './useQrUnsavedChanges';
import { QrCountedStock } from "./QrCountedStock";
import { QrBranchPreferences } from "./QrBranchPreferences";
import { QrPromotions } from "./QrPromotions";
import { useEffect, useState, useRef } from "react";
import { CloudApiError, qrApi } from "../../cloud/cloudClient";
import { QrAdminApi, type QrOrderRow } from "../../cloud/qrAdminClient";
import { FeatureRequestButton } from "./FeatureRequestButton";
import './qr-capabilities.css';
import { QR_BUTTON, QR_FIELD } from './qrUi';
const base = "/api/v1/restaurant/qr/advanced";
const input = QR_FIELD;
const button = QR_BUTTON;
type Configuration = {
  version: number;
  overrideKeys: string[];
  settings: Record<string, any>;
  capabilities: Array<{ code: string; enabled: boolean; reason: string }>;
  module: { planName: string; limits: Record<string, unknown> };
  usage: { activeCodes: number; activeBranches: number };
  identity: { reason: string };
};
const toggles = [
  ["inventoryEnabled", "QR_INVENTORY_SYNC", "Counted dish stock reservations"],
  ["loyaltyEnabled", "QR_LOYALTY", "Verified customer loyalty"],
  ["groupEnabled", "QR_GROUP_ORDERING", "Shared table sessions"],
  ["multilingualEnabled", "QR_MULTILINGUAL", "Multilingual menu"],
  ["feedbackEnabled", "QR_FEEDBACK", "Private order feedback"],
  ["historyEnabled", "QR_ORDER_HISTORY", "Browser order history"],
  ["notificationsEnabled", "QR_NOTIFICATIONS", "Operational alerts"],
  ["capacityEnabled", "QR_KITCHEN_CAPACITY", "Shared kitchen workload"],
  ["promotionsEnabled", "QR_PROMOTIONS", "Coupons and menu recommendations"],
] as const;
const featureTools: Record<string,string> = {multilingualEnabled:'Translations', feedbackEnabled:'Feedback',notificationsEnabled:'Alerts',promotionsEnabled:'Promotions'};
const featureHelp: Record<typeof toggles[number][0],string> = {
  inventoryEnabled:'Reserve portions during checkout so two guests cannot buy the same last dish.',
  loyaltyEnabled:'Let verified customers earn rewards on eligible orders.',
  groupEnabled:'Let guests at one table join the same ordering session.',
  multilingualEnabled:'Let guests switch between the menu languages you prepare in Translations.',
  feedbackEnabled:'Ask guests to rate an order privately. Review replies in Feedback.',
  historyEnabled:'Let guests revisit earlier orders on the same browser.',
  notificationsEnabled:'Show staff new orders and payment updates. Choose events under Alert types.',
  capacityEnabled:'Adjust waiting times or pause new orders when the kitchen gets busy.',
  promotionsEnabled:'Offer coupons and suggest extra dishes. Manage discount codes in Promotions.',
};
const languageNames:Record<string,string> = {en:'English',hi:'Hindi',gu:'Gujarati',mr:'Marathi',ta:'Tamil',te:'Telugu',bn:'Bengali',kn:'Kannada',ml:'Malayalam',pa:'Punjabi',ur:'Urdu',
  // Owner audit (QR Translations, Group D): "Another language" only accepted a raw ISO code
  // (e.g. "fr"), which assumes an owner already knows one. This larger name catalog is what the
  // searchable picker below resolves a typed language name against; a raw code still works too.
  or:'Odia',as:'Assamese',sd:'Sindhi',ks:'Kashmiri',sa:'Sanskrit',ne:'Nepali',si:'Sinhala',
  fr:'French',de:'German',es:'Spanish',it:'Italian',pt:'Portuguese',nl:'Dutch',ru:'Russian',
  zh:'Chinese',ja:'Japanese',ko:'Korean',ar:'Arabic',th:'Thai',vi:'Vietnamese',id:'Indonesian',
  ms:'Malay',tr:'Turkish',fa:'Persian',he:'Hebrew',pl:'Polish',sw:'Swahili'};
const labels: Record<string, string> = {
  QR_RESTAURANT_PAGE: 'Restaurant website & mobile page builder',
  QR_GROUP_ORDERING: "Shared ordering",
  QR_SPLIT_PAYMENT: "Split counter collections",
  QR_LOYALTY: "Loyalty",
  QR_MULTI_BRANCH: "Branch administration",
  QR_USAGE_LIMITS: "Advanced quotas",
  QR_ACCESSIBILITY: "Presentation preferences",
  QR_INVENTORY_SYNC: "Inventory controls",
  QR_SERVICE_REQUESTS: "Service requests",
  QR_SCHEDULED_PICKUP: "Scheduled pickup",
  QR_MENU_ANALYTICS: "Menu analytics",
  QR_BRANDING: "Customer branding",
  QR_RESERVATIONS: 'Table reservations',
  QR_LOCATIONS: 'Restaurant branch locations',
};

export function QrCapabilities({
  showToast,
  section: requestedSection,
  hideNavigation = false,
  onOpenSettings,
  onOpenTool,
}: {
  showToast: (message: string) => void;
  section?: string;
  hideNavigation?: boolean;
  onOpenSettings?: () => void;
  onOpenTool?: (section:string) => void;
}) {
  const [data, setData] = useState<Configuration | null>(null),
    [changes, setChanges] = useState<Record<string, any>>({}),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [section, setSection] = useState(requestedSection || "Settings");
  useEffect(() => {
    if (requestedSection) {
      setSection(requestedSection);
      setError("");
    }
  }, [requestedSection]);
  const [preview, setPreview] = useState<{
    items: Array<{ id: string; name: string }>;
    categories: Array<{ id: string; name: string }>;
  }>({ items: [], categories: [] });
  const [menuError, setMenuError] = useState(''), [menuLoading, setMenuLoading] = useState(true), [reportLoading, setReportLoading] = useState(false), [reportError, setReportError] = useState(''), [ledgerLoading, setLedgerLoading] = useState(false), [ledgerError, setLedgerError] = useState('');
  const ledgerRequest = useRef(0);
  const [ledgerRevision, setLedgerRevision] = useState(0);
  const [dishQuery,setDishQuery]=useState("");
  const [languageCode,setLanguageCode]=useState("");
  const [locale, setLocale] = useState("hi"),
    [entity, setEntity] = useState("items"),
    [itemId, setItemId] = useState(""),
    [name, setName] = useState(""),
    [description, setDescription] = useState("");
  const [feedbackFrom, setFeedbackFrom] = useState(""),
    [feedbackTo, setFeedbackTo] = useState(""),
    [feedbackRating, setFeedbackRating] = useState("");
  const feedbackPath = () =>
    base +
    "/feedback?" +
    new URLSearchParams({
      ...(feedbackFrom ? { from: feedbackFrom } : {}),
      ...(feedbackTo ? { to: feedbackTo } : {}),
      ...(feedbackRating ? { rating: feedbackRating } : {}),
    });
  const [orderSearch,setOrderSearch]=useState(new URLSearchParams(location.search).get('order')||''),[orderCursor,setOrderCursor]=useState(''),[orderNext,setOrderNext]=useState<string|null>(null);
  const [feedback, setFeedback] = useState<any>(null),
    [alerts, setAlerts] = useState<any>(null),
    [orders, setOrders] = useState<QrOrderRow[]>([]),
    [selected, setSelected] = useState(new URLSearchParams(location.search).get("order")||""),
    [ledger, setLedger] = useState<any>(null),
    [amount, setAmount] = useState(""),
    [refundAmount, setRefundAmount] = useState(""),
    [refundReason, setRefundReason] = useState("");
  // Keep a failed request's allocation reference until its outcome is known.
  const allocationAttempt = useRef<{ identity: string; key: string } | null>(
    null,
  );
  const attemptKey = (kind: string, amount: number, reason = "") => {
    const identity = JSON.stringify([selected, kind, amount, reason]);
    if (allocationAttempt.current?.identity !== identity)
      allocationAttempt.current = { identity, key: crypto.randomUUID() };
    return allocationAttempt.current.key;
  };
  const [translationBaseline,setTranslationBaseline]=useState({name:'',description:''});
  const [stickyTop, setStickyTop] = useState(0);
  useEffect(() => {
    const header = document.querySelector('.qr-admin-header');
    if (!header) return;
    const measure = () => setStickyTop(header.getBoundingClientRect().height + 8);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  const pendingChanges = Object.fromEntries(Object.entries(changes).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(data?.settings[key])));
  const translationDirty = section === 'Translations' && (name !== translationBaseline.name || description !== translationBaseline.description);
  const dirty = Object.keys(pendingChanges).length > 0 || translationDirty;
  useQrUnsavedChanges(dirty);
  const discard = () => { setChanges({}); setName(translationBaseline.name); setDescription(translationBaseline.description); setError(''); };
  const reload = async () => {
    const c = await qrApi<Configuration>(base);
    setData(c);
    setChanges({});
  };
  useEffect(() => {
    const t = { ...data?.settings, ...changes }.translations?.[locale]?.[
      entity
    ]?.[itemId];
    setName(t?.name ?? "");
    setDescription(t?.description ?? "");
    setTranslationBaseline({name:t?.name??'',description:t?.description??''});
  }, [locale, entity, itemId, data?.settings]);
  useEffect(() => {
    let active = true;
    qrApi<Configuration>(base)
      .then(c => { if (active) setData(c); })
      .catch((e) => {
        if (active) setError(e.message);
      });
    QrAdminApi.menuPreview().then(m => { if (active) setPreview(m); }).catch(e => { if (active) setMenuError(e.message); }).finally(() => { if (active) setMenuLoading(false); });
    return () => {
      active = false;
    };
  }, []);
  const licensed = (code: string) =>
    data?.capabilities.some((c) => c.code === code && c.enabled) ?? false;
  const settings = { ...data?.settings, ...changes };
  const accessReason = (code: string) => {
    const reason = data?.capabilities.find(c => c.code === code)?.reason;
    return reason === 'PRODUCT_UNAVAILABLE' ? 'Not currently available from the platform. Ask Super Admin to review its release status.' : reason === 'NOT_INCLUDED' ? 'Not included for this restaurant or branch. Request access below.' : 'QR access needs attention. Ask Super Admin to review this branch and subscription.';
  };
  const requestAccess = (code: string, label: string) => data?.capabilities.find(c => c.code === code)?.reason === 'NOT_INCLUDED' ? <FeatureRequestButton featureCode={code} featureLabel={label} onCheckAccess={reload} /> : null;
  const run = async (fn: () => Promise<unknown>, message?: string) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      if (message) showToast(message);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = () => run(async () => {
    if (!data) return;
    if (translationDirty && (!itemId || !name.trim())) throw new Error('Select a menu record and enter its translated name before saving.');
    const next = { ...pendingChanges, ...(translationDirty ? { translations: { [locale]: { [entity]: { [itemId]: { name: name.trim(), description } } } } } : {}) };
    await qrApi(base, { method: 'PUT', body: JSON.stringify({ changes: next, version: data.version }) });
    await reload();
  }, 'QR changes saved');
  const refreshAccess = async () => {
    if (dirty && !(await requestQrLeave())) return;
    await run(reload);
  };
  const loadPreview = async () => {
    setMenuLoading(true); setMenuError('');
    try { setPreview(await QrAdminApi.menuPreview()); }
    catch (e) { setMenuError((e as Error).message); }
    finally { setMenuLoading(false); }
  };
  useEffect(() => {
    if (section !== 'Collections' || !data) return;
    const id = ++ledgerRequest.current;
    setLedger(null); setLedgerError(''); setAmount(''); setRefundAmount(''); setRefundReason('');
    if (!selected) { setLedgerLoading(false); return; }
    setLedgerLoading(true);
    qrApi(base + `/orders/${encodeURIComponent(selected)}/ledger`).then(result => { if (id === ledgerRequest.current) setLedger(result); }).catch(e => { if (id === ledgerRequest.current) setLedgerError(e.message); }).finally(() => { if (id === ledgerRequest.current) setLedgerLoading(false); });
    return () => { ++ledgerRequest.current; };
  }, [section, selected, !!data, ledgerRevision]);
  useEffect(() => {
    if (!data) return;
    let active = true;
    const fetch = async () => {
      if (active) setReportLoading(true);
      try {
        if (section === "Feedback" && licensed("QR_FEEDBACK")) {
          const r = await qrApi(base + "/feedback");
          if (active) setFeedback(r);
        }
        if (section === "Alerts" && licensed("QR_NOTIFICATIONS")) {
          const r = await qrApi(base + "/notifications");
          if (active) setAlerts(r);
        }
        if (section === "Collections") {
          const r = await QrAdminApi.orderPage({view:'ALL',search:orderSearch,cursor:orderCursor});
          if (active){setOrders(r.rows);setOrderNext(r.nextCursor);}
        }
        if (active) setReportError('');
      } catch (e) {
        if (active) { setReportError((e as Error).message); setFeedback(null); setAlerts(null); setOrders([]); setOrderNext(null); }
      } finally {
        if (active) setReportLoading(false);
      }
    };
    void fetch();
    const t =
      section === "Alerts"
        ? setInterval(() => {
            if (!document.hidden) void fetch();
          }, 10000)
        : undefined;
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [section, data,orderSearch,orderCursor]);
  if (!data)
    return (
      <section className="rounded-2xl border bg-white p-5"><p role={error ? 'alert' : 'status'}>{error || "Loading licensed QR capabilities..."}</p>{error && <button className={button + ' mt-3'} disabled={busy} onClick={() => void run(reload)}>{busy ? 'Retrying…' : 'Try again'}</button>}</section>
    );
  const entities = entity === "items" ? preview.items : preview.categories;
  const text = settings.translations?.[locale]?.[entity]?.[itemId];
  const sectionFlag = ({ Translations: 'multilingualEnabled', Promotions: 'promotionsEnabled', Feedback: 'feedbackEnabled', Alerts: 'notificationsEnabled' } as Record<string, string>)[section];
  const sectionToggle = toggles.find(t => t[0] === sectionFlag);
  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-jaman-border bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold">{section === 'Settings' ? 'Feature controls' : section}</h2>
          <details className="text-sm">
            <summary className="cursor-pointer">{data.module.planName} &middot; Access details</summary>
            <p>{data.usage.activeCodes} active QR codes across {data.usage.activeBranches} branches</p>
            <button type="button" className="qr-btn secondary mt-2" disabled={busy} onClick={() => void refreshAccess()}>Refresh access & saved settings</button>
          </details>
        </div>
        {!hideNavigation && (
          <div className="mt-4 flex flex-wrap gap-2">
            {[
              "Settings",
              "Translations",
              "Promotions",
              "Feedback",
              "Alerts",
              "Collections",
              "License",
            ].map((s) => (
              <button
                key={s}
                className={
                  section === s
                    ? button
                    : "rounded-xl border px-4 py-2.5 text-sm"
                }
                onClick={async () => {
                  if (s === section || !(await requestQrLeave())) return;
                  setChanges({});
                  setName(translationBaseline.name);
                  setDescription(translationBaseline.description);
                  setSection(s);
                  setError("");
                }}
              >
                {s}
              </button>
            ))}
          </div>
        )}
      </div>
      {(error || reportError) && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700"
        >
          {error || reportError}
        </p>
      )}
      {['Settings', 'Translations'].includes(section) && (menuError || menuLoading) && <section className="rounded-xl border bg-white p-4 text-sm" aria-label="Menu choices status"><p role={menuError ? 'alert' : 'status'}>{menuError ? `Menu choices could not load: ${menuError}. Other advanced features are still available.` : 'Loading menu choices…'}</p>{menuError && <button className="qr-btn secondary mt-2" disabled={menuLoading} onClick={() => void loadPreview()}>Retry menu choices</button>}</section>}
      {sectionFlag && sectionToggle && licensed(sectionToggle[1]) && !settings[sectionFlag] && <section className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm" aria-label="Guest feature status"><strong>{sectionToggle[2]} is off</strong><p className="mt-1">Open Feature controls, switch on <b>{sectionToggle[2]}</b> and save changes.</p><button type="button" className="qr-btn secondary mt-3" onClick={async () => { if (hideNavigation && onOpenSettings) onOpenSettings(); else if (await requestQrLeave()) { discard(); setSection('Settings'); } }}>Open Feature controls</button></section>}
      {(section === 'Settings' || section === 'Translations' && licensed('QR_MULTILINGUAL')) && (
        <section className="qr-capabilities-save" style={{ top: stickyTop }} aria-label="Save advanced QR changes">
          <div role="status"><strong>{dirty ? 'You have unsaved changes' : 'All changes saved'}</strong><p>{section === 'Translations' ? 'Save language settings and the translation you are editing before switching tools.' : 'Save these preferences for the current branch scope before switching tools.'}</p></div>
          <div><button type="button" className="qr-btn secondary" disabled={busy || !dirty} onClick={discard}>Discard changes</button><button type="button" className={button} disabled={busy || !dirty} onClick={() => void save()}>{busy ? 'Saving…' : 'Save changes'}</button></div>
        </section>
      )}
      {section === "Settings" && (
        <div className="rounded-2xl border border-jaman-border bg-white p-5">
          <fieldset disabled={busy}>
          <h3 className="font-bold">Features for this branch</h3>
          <p className="mt-1 text-sm text-slate-500">
            Only changed settings become local overrides.{" "}
            {data.overrideKeys.length
              ? `Branch preferences: ${data.overrideKeys.map(key => toggles.find(t => t[0] === key)?.[2] ?? key.replace(/([A-Z])/g, ' $1').toLowerCase()).join(", ")}`
              : "Settings follow restaurant defaults."}
          </p>
          {toggles.every(([, cap]) => !licensed(cap)) ? (
            // None of these are on this restaurant's plan at all — a grid of 9 near-identical
            // "not included, request it" cards was dead weight with nothing actually usable on
            // the page. One summary with a compact request-list reads in a glance instead.
            <div className="my-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4">
              <p className="text-sm font-bold text-jaman-navy">
                Guest engagement add-ons aren't included in your current plan
              </p>
              <p className="mt-1 text-xs text-slate-500">
                These are optional, sold separately by Super Admin. Request the ones you want — each
                raises a support ticket and nothing on your plan changes until it's approved.
              </p>
              <ul className="mt-3 divide-y divide-slate-200">
                {toggles.map(([flag, cap, label]) => (
                  <li key={flag} className="py-2.5">
                    <p className="text-sm font-semibold text-slate-700">{label}</p>
                    {requestAccess(cap, label)}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="my-4 grid gap-3 sm:grid-cols-2">
              {toggles.map(([flag, cap, label]) => (
                <article
                  key={flag}
                  className="rounded-xl border p-4 text-sm"
                >
                  <label className="flex items-center justify-between gap-3">
                  <span>
                    <b>{label}</b>
                    <span className="block mt-1 text-sm text-slate-600">{featureHelp[flag]}</span>
                    <small className="mt-1 block text-slate-500">
                      {licensed(cap)
                        ? "Included in your license"
                        : accessReason(cap)}
                    </small>
                  </span>
                  <input
                    type="checkbox" role="switch" className="qg-switch"
                    disabled={busy || !licensed(cap)}
                    checked={!!settings[flag]}
                    onChange={(e) =>
                      setChanges({ ...changes, [flag]: e.target.checked })
                    }
                  />
                  </label>
                  {licensed(cap) ? <p className="mt-2 text-xs text-slate-500">{settings[flag] ? flag in pendingChanges ? 'Will turn on after saving' : 'Saved preference: on' : flag in pendingChanges ? 'Will turn off after saving' : 'Saved preference: off'}</p> : requestAccess(cap, label)}
                  {licensed(cap) && featureTools[flag] && onOpenTool && <button type="button" className="qr-btn secondary mt-2" disabled={busy} onClick={()=>onOpenTool(featureTools[flag])}>Open {featureTools[flag]}</button>}
                </article>
              ))}
            </div>
          )}
          {licensed('QR_GROUP_ORDERING') && <fieldset className="my-4 grid gap-3 sm:grid-cols-2" disabled={busy}><legend className="font-bold">Shared table limits</legend><label className="text-sm">Maximum guests per session<input className={input} type="number" min="2" max="30" value={settings.maxGuests} onChange={e => setChanges({ ...changes, maxGuests: Number(e.target.value) })} /></label><label className="text-sm">Session duration (minutes)<input className={input} type="number" min="10" max="240" value={settings.sessionMinutes} onChange={e => setChanges({ ...changes, sessionMinutes: Number(e.target.value) })} /></label></fieldset>}
          {licensed("QR_KITCHEN_CAPACITY") && (
            <details className="my-5"><summary className="cursor-pointer font-bold">Advanced workload estimates</summary><fieldset>

              <p className="text-sm text-slate-500">
                Counts unfinished dish quantities across POS, Captain, Kiosk and
                QR in this branch. No accepted order is automatically cancelled.
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                {[
                  [
                    "workloadLimit",
                    "Pause new orders at this many unfinished dishes (0 for no limit)",
                  ],
                  ["busyAtWorkload", "Show longer waits at this many unfinished dishes (0 to disable)"],
                  ["busyExtraMinutes", "Extra minutes when busy"],
                ].map(([key, label]) => (
                  <label key={key} className="text-xs">
                    {label}
                    <input
                      type="number"
                      min="0"
                      max={key === "busyExtraMinutes" ? 180 : 10000}
                      value={settings[key]}
                      className={input}
                      onChange={(e) =>
                        setChanges({
                          ...changes,
                          [key]: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            </fieldset></details>
          )}
          {licensed("QR_PROMOTIONS") && (
            <fieldset className="mt-4">
              <legend className="font-bold">Recommended dishes</legend>
              <p className="text-sm">Guests can add these suggestions to their order. {(settings.recommendationIds??[]).length} of 20 selected.</p>
              <input type="search" className={input} aria-label="Search recommended dishes" placeholder="Search dishes" value={dishQuery} onChange={e=>setDishQuery(e.target.value)}/>
              <div className="qg-picks">
                {preview.items.filter(i=>i.name.toLowerCase().includes(dishQuery.trim().toLowerCase())).map(i=>{
                  const ids:string[]=settings.recommendationIds??[];
                  const checked=ids.includes(i.id);
                  return <label key={i.id}><input type="checkbox" checked={checked} disabled={!checked && ids.length>=20}
                    onChange={()=>setChanges({...changes,recommendationIds:checked?ids.filter(id=>id!==i.id):[...ids,i.id]})}/>{i.name}</label>;
                })}
                {!preview.items.some(i=>i.name.toLowerCase().includes(dishQuery.trim().toLowerCase())) && <p>No matching dishes. Check the menu or clear your search.</p>}
              </div>
            </fieldset>
          )}
          {licensed("QR_NOTIFICATIONS") && (
            <fieldset className="my-4">
              <legend className="font-bold">Alert types</legend>
              <div className="mt-2 flex flex-wrap gap-3">
                {[
                  "NEW_ORDER",
                  "CASH_DUE",
                  "PAYMENT_COLLECTED",
                  "PAYMENT_PENDING",
                  "CANCELLED",
                  "REFUND",
                ].map((type) => (
                  <label key={type} className="text-xs">
                    <input
                      type="checkbox"
                      checked={settings.notificationTypes?.includes(type)}
                      onChange={(e) =>
                        setChanges({
                          ...changes,
                          notificationTypes: e.target.checked
                            ? [...settings.notificationTypes, type]
                            : settings.notificationTypes.filter(
                                (t: string) => t !== type,
                              ),
                        })
                      }
                    />{" "}
                    {type.charAt(0)+type.slice(1).toLowerCase().replaceAll("_"," ")}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <button
            className={button}
            disabled={busy || !dirty}
            onClick={() => void save()}
          >
            Save changes
          </button>
          {licensed("QR_INVENTORY_SYNC") && (
            <QrCountedStock showToast={showToast} />
          )}
          {licensed("QR_MULTI_BRANCH") && (
            <QrBranchPreferences
              changes={pendingChanges}
              version={data.version}
              overrideKeys={data.overrideKeys}
              reload={reload}
              showToast={showToast}
            />
          )}
          </fieldset>
        </div>
      )}
      {section === "Translations" && (
        <div className="rounded-2xl border bg-white p-5">
          <h3 className="font-bold">Menu translations</h3>
          {!licensed("QR_MULTILINGUAL") ? (
            <div className="mt-3 text-sm">
              <p>
                Multilingual menu management is not included. Contact your
                platform administrator.
              </p>
              <FeatureRequestButton
                featureCode="QR_MULTILINGUAL"
                featureLabel="Multilingual menu"
                onCheckAccess={reload}
              />
            </div>
          ) : (
            <fieldset disabled={busy}>
              <div className="my-4 grid gap-4 sm:grid-cols-2">
                <fieldset>
                  <legend className="font-bold">Guest languages</legend>
                  <p className="text-sm">Change the default before removing it. Save your choices before translating dishes.</p>
                  <div className="qg-picks">
                    {[...new Set<string>([...(settings.languages??[]),...Object.keys(languageNames)])].map(code=>{
                      const langs:string[]=settings.languages??[];
                      const checked=langs.includes(code);
                      return <label key={code}><input type="checkbox" checked={checked}
                        disabled={code===settings.defaultLanguage || (!checked && langs.length>=20)}
                        onChange={()=>setChanges({...changes,languages:checked?langs.filter(l=>l!==code):[...langs,code]})}/>
                        {languageNames[code]??code}</label>;
                    })}
                  </div>
                  <details><summary>Another language</summary>
                    {/* Searchable by language name (e.g. "French"), not just a raw ISO code --
                        the datalist resolves a typed name to its code; a raw 2-letter code
                        still works for a language not in this catalog. */}
                    <input className={input} list="qr-language-search-options" value={languageCode}
                      placeholder="Search a language, e.g. French" aria-label="Search for a language to add"
                      onChange={e=>setLanguageCode(e.target.value.trim())}/>
                    <datalist id="qr-language-search-options">
                      {Object.entries(languageNames).filter(([code])=>!settings.languages?.includes(code)).map(([code,name])=>(
                        <option key={code} value={name}/>
                      ))}
                    </datalist>
                    {(() => {
                      const typed = languageCode.toLowerCase();
                      const matchedCode = Object.entries(languageNames).find(([,name])=>name.toLowerCase()===typed)?.[0];
                      const resolvedCode = matchedCode || (/^[a-z]{2}(-[A-Z]{2})?$/.test(languageCode) ? languageCode : '');
                      const canAdd = !!resolvedCode && !settings.languages?.includes(resolvedCode) && (settings.languages?.length??0)<20;
                      return <button className="qr-btn secondary" disabled={!canAdd}
                        onClick={()=>{setChanges({...changes,languages:[...(settings.languages??[]),resolvedCode]});setLanguageCode('');}}>Add language</button>;
                    })()}
                  </details>
                </fieldset>
                <label className="text-sm">
                  Default language
                  <select
                    className={input}
                    value={settings.defaultLanguage}
                    onChange={(e) =>
                      setChanges({
                        ...changes,
                        defaultLanguage: e.target.value,
                      })
                    }
                  >
                    {settings.languages?.map((l: string) => (
                      <option key={l} value={l}>{languageNames[l]??l}</option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="text-xs text-slate-500">
                Guests see the original menu wherever a translation is missing. Translating a dish keeps its price unchanged.
              </p>
              {/* Coverage before publishing: the single trailing sentence further down only ever
                  described the one language/field combination currently open for editing, so an
                  owner had to click through every language one at a time to find what was still
                  missing. This covers every enabled language, both names and descriptions, up front. */}
              {!!settings.languages?.length && (
                <div className="my-4 rounded-xl border border-jaman-border bg-slate-50 p-3">
                  <p className="text-xs font-bold text-slate-700 mb-2">
                    Translation coverage by language
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {settings.languages.map((lang: string) => {
                      const itemNames = preview.items.filter(
                        (i) => settings.translations?.[lang]?.items?.[i.id]?.name,
                      ).length;
                      const itemDescriptions = preview.items.filter(
                        (i) => settings.translations?.[lang]?.items?.[i.id]?.description,
                      ).length;
                      const categoryNames = preview.categories.filter(
                        (c) => settings.translations?.[lang]?.categories?.[c.id]?.name,
                      ).length;
                      const complete =
                        itemNames === preview.items.length &&
                        categoryNames === preview.categories.length;
                      return (
                        <div
                          key={lang}
                          className={`rounded-lg border p-2.5 text-xs ${
                            complete
                              ? "border-emerald-200 bg-emerald-50"
                              : "border-amber-200 bg-amber-50"
                          }`}
                        >
                          <b className="uppercase">{lang}</b>
                          {lang === settings.defaultLanguage ? " (default)" : ""}
                          <div className="mt-0.5 text-slate-600">
                            {itemNames}/{preview.items.length} dish names ·{" "}
                            {itemDescriptions}/{preview.items.length} descriptions
                          </div>
                          <div className="text-slate-600">
                            {categoryNames}/{preview.categories.length} category names
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="my-4 grid gap-3 sm:grid-cols-3">
                <label className="text-xs">
                  Language
                  <select
                    aria-label="Language"
                    className={input}
                    value={locale}
                    onChange={async (e) => {
                      const value = e.target.value;
                      if (await requestQrLeave()) { discard(); setLocale(value); }
                    }}
                  >
                    {[
                      ...new Set([
                        "en",
                        "hi",
                        "gu",
                        ...(settings.languages ?? []),
                      ]),
                    ].map((l) => (
                      <option key={l} value={l}>{languageNames[l]??l}</option>
                    ))}
                  </select>
                </label>
                <label className="text-xs">
                  Content
                  <select
                    aria-label="Content"
                    className={input}
                    value={entity}
                    onChange={async (e) => {
                      const value = e.target.value;
                      if (!(await requestQrLeave())) return;
                      discard();
                      setEntity(value);
                      setItemId("");
                    }}
                  >
                    <option value="items">Dishes</option>
                    <option value="categories">Categories</option>
                  </select>
                </label>
                <label className="text-xs">
                  Menu record
                  <select
                    aria-label="Menu record"
                    className={input}
                    value={itemId}
                    onChange={async (e) => {
                      const value = e.target.value;
                      if (!(await requestQrLeave())) return;
                      discard();
                      setItemId(value);
                      const t =
                        settings.translations?.[locale]?.[entity]?.[
                          value
                        ];
                      setName(t?.name ?? "");
                      setDescription(t?.description ?? "");
                    }}
                  >
                    <option value="">Select...</option>
                    {entities.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="text-sm">
                Translated name
                <input
                  className={input}
                  maxLength={160}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="mt-3 block text-sm">
                Description
                <textarea
                  className={input}
                  maxLength={1000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
              <p className="my-3 text-xs text-slate-500">
                {text
                  ? "Translation exists. Saving replaces this text."
                  : "Translation missing; the customer sees the original name."}{" "}
                {
                  preview.items.filter(
                    (i) => settings.translations?.[locale]?.items?.[i.id],
                  ).length
                }
                /{preview.items.length} dish names translated in {locale}.
              </p>
              <button
                className={button}
                disabled={busy || !dirty}
                onClick={() => void save()}
              >
                Save translations & language settings
              </button>
            </fieldset>
          )}
        </div>
      )}
      {section === "Promotions" &&
        (licensed("QR_PROMOTIONS") ? (
          <QrPromotions showToast={showToast} />
        ) : (
          <div className="rounded-2xl border bg-white p-5">
            <p>Promotions are not included in this license.</p>
            <FeatureRequestButton
              featureCode="QR_PROMOTIONS"
              featureLabel="Promotions"
              onCheckAccess={reload}
            />
          </div>
        ))}
      {section === "Feedback" && (
        <div className="rounded-2xl border bg-white p-5">
          <h3 className="font-bold">Verified private feedback</h3>
          <p className="mt-2 text-sm text-slate-500">These filters only change this report. Use Filter feedback to apply them; nothing needs saving.</p>
          {licensed("QR_FEEDBACK") && (
            <div className="mt-3 flex flex-wrap gap-3 items-end">
              <label className="text-xs">
                From (restaurant date)
                <input
                  className={input}
                  type="date"
                  value={feedbackFrom}
                  onChange={(e) => setFeedbackFrom(e.target.value)}
                />
              </label>
              <label className="text-xs">
                To (restaurant date)
                <input
                  className={input}
                  type="date"
                  value={feedbackTo}
                  onChange={(e) => setFeedbackTo(e.target.value)}
                />
              </label>
              <label className="text-xs">
                Rating
                <select
                  aria-label="Feedback rating"
                  className={input}
                  value={feedbackRating}
                  onChange={(e) => setFeedbackRating(e.target.value)}
                >
                  <option value="">All ratings</option>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n} stars
                    </option>
                  ))}
                </select>
              </label>
              <button
                className={button}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    if (feedbackFrom && feedbackTo && feedbackFrom > feedbackTo) throw Error('Choose a To date on or after the From date.');
                    setReportError('');
                    setFeedback(null);
                    setFeedback(await qrApi(feedbackPath()));
                  })
                }
              >
                Filter feedback
              </button>
              {feedback && !error && !reportError && (
                <button
                  className={button}
                  onClick={() => {
                    const cell = (v: unknown) => {
                      let text = String(v ?? "");
                      if (/^[\s]*[=+@-]/.test(text)) text = "'" + text;
                      return '"' + text.replaceAll('"', '""') + '"';
                    };
                    const csv = [
                      ["Order", "Branch", "Rating", "Comment", "Date"],
                      ...feedback.feedback.map((r: any) => [
                        r.orderNumber || r.orderId,
                        r.branchId,
                        r.rating,
                        r.comment,
                        r.createdAt,
                      ]),
                    ]
                      .map((row) => row.map(cell).join(","))
                      .join("\r\n");
                    const url = URL.createObjectURL(
                        new Blob(["\ufeff" + csv], {
                          type: "text/csv;charset=utf-8",
                        }),
                      ),
                      link = document.createElement("a");
                    link.href = url;
                    link.download = "qr-verified-feedback.csv";
                    link.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                >
                  Export feedback CSV
                </button>
              )}
            </div>
          )}
          {!licensed("QR_FEEDBACK") ? (
            <div className="mt-3">
              <p>Feedback is not included in this license.</p>
              <FeatureRequestButton
                featureCode="QR_FEEDBACK"
                featureLabel="Private order feedback"
                onCheckAccess={reload}
              />
            </div>
          ) : feedback && !error && !reportError ? (
            <>
              <p className="my-3">
                Average {feedback.average?.toFixed(1) ?? "—"} / 5 ·{" "}
                {feedback.total} responses (most recent 500)
              </p>
              {feedback.distribution.map((r: any) => (
                <div key={r.rating} className="flex items-center gap-3 text-sm my-2">
                  <span className="w-16">{r.rating} {r.rating===1?'star':'stars'}</span>
                  <progress className="w-full max-w-md accent-brand" aria-label={r.rating+' star responses'} max={Math.max(1,feedback.total)} value={r.count}/>
                  <strong>{r.count}</strong>
                </div>
              ))}
              {!feedback.total && <p className="text-sm">No responses for these filters. Try a wider date range or choose All ratings.</p>}
              {feedback.feedback.map((r: any) => (
                <article key={r.id} className="mt-4 rounded-xl border p-4">
                  <b>{r.rating}/5</b>
                  <p className="my-1 text-sm whitespace-pre-wrap">
                    {r.comment || "No comment"}
                  </p>
                  <small>{new Date(r.createdAt).toLocaleString()}</small>
                </article>
              ))}
            </>
          ) : (
            <p className="mt-3 text-slate-500">
              {/* Owner audit (Feedback wording): the fallback text and "responses." used to be
                  two separate JSX children on their own lines, so React rendered them with no
                  space between -- "...to see verifiedresponses." One string fixes it. */}
              {reportLoading || busy ? 'Loading feedback…' : 'Choose a date range and click Filter feedback to see verified responses.'}
            </p>
          )}
        </div>
      )}
      {section === "Alerts" && (
        <div className="rounded-2xl border bg-white p-5">
          <h3 className="font-bold">Order and payment alerts</h3>
          <p className="mt-1 text-sm text-slate-500">
            See recent orders and payment updates here. Closing this page keeps your alerts.
          </p>
          {!licensed("QR_NOTIFICATIONS") ? (
            <div className="mt-3"><p>{accessReason('QR_NOTIFICATIONS')}</p>{requestAccess('QR_NOTIFICATIONS', 'Operational alerts')}</div>
          ) : reportLoading && !alerts ? <p role="status">Loading operational alerts…</p> : reportError ? <p>Refresh access & saved settings above to retry this report.</p>
           : alerts?.enabled ? (
            <>
              {alerts.quiet && <p>Quiet hours are active.</p>}
              {alerts.alerts.map((a: any) => (
                <article
                  key={a.id}
                  className="mt-3 rounded-xl border p-4 text-sm"
                >
                  <b>
                    {a.type.replaceAll("_", " ")} · {a.orderNumber}
                  </b>
                  <p>{new Date(a.at).toLocaleString()}</p>
                </article>
              ))}
              {!alerts.alerts.length && (
                <p className="mt-3">No alerts in the last 24 hours.</p>
              )}
            </>
          ) : (
            <div className="mt-3">
              <p>Operational alerts are off. Turn them on under Feature controls to start receiving updates here.</p>
              {/* Owner audit (QR workspace Group D · Alerts): this used to be instruction text
                  only, with no direct link to the exact switch. */}
              {onOpenTool && (
                <button type="button" className={button + ' mt-2'} onClick={() => onOpenTool('Settings')}>
                  Open Feature controls
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {section === "Collections" && (
        <div className="rounded-2xl border bg-white p-5">
          <h3 className="font-bold">
            Payments and collections
          </h3>
          <label className="block text-sm">Find order, table or customer<input disabled={busy} className={input} value={orderSearch} onChange={e=>{setOrderSearch(e.target.value);setOrderCursor('');}} /></label><div className="flex flex-wrap gap-3"><button className={button} disabled={busy || reportLoading || !orderCursor} onClick={()=>setOrderCursor('')}>Newest orders</button><button className={button} disabled={busy || reportLoading || !orderNext} onClick={()=>setOrderCursor(orderNext||'')}>Older orders</button></div>
          {reportLoading ? <p role="status">Loading orders…</p> : !reportError && !orders.length && <p>No QR orders match this search.</p>}
          <label className="mt-3 block text-sm">
            QR order
            <select
              aria-label="QR order"
              className={input}
              value={selected}
              disabled={busy}
              onChange={(e) => {
                const id = e.target.value;
                setSelected(id);
                setLedger(null);
              }}
            >
              <option value="">Select order...</option>
              {selected && !orders.some(o => o.id === selected) && <option value={selected}>Selected order · {selected}</option>}
              {orders.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.orderNumber ?? o.id} / {o.table || 'Counter'} / {new Date(o.placedAt).toLocaleDateString()} / Remaining {((o.balance?.outstandingPaise??0)/100).toFixed(2)}
                </option>
              ))}
            </select>
          </label>
          {ledgerLoading && <p role="status">Loading selected order payments…</p>}
          {ledgerError && <p role="alert" className="mt-3 text-rose-700">{ledgerError}</p>}
          {selected && <button type="button" className="qr-btn secondary mt-3" disabled={busy || ledgerLoading} onClick={() => { setError(''); setLedgerRevision(v => v + 1); }}>Refresh selected order payments</button>}
          {ledger && (
            <>
              <div className="my-4 flex flex-wrap gap-5 text-sm">
                <b>Total bill ₹{(ledger.totalPaise / 100).toFixed(2)}</b>
                <b>Collected ₹{(ledger.collectedPaise / 100).toFixed(2)}</b>
                <b>Remaining ₹{(ledger.outstandingPaise / 100).toFixed(2)}</b>
                <b>Refunded ₹{(ledger.refundedPaise / 100).toFixed(2)}</b>
              </div>
              {ledger.entries.map((entry: any) => (
                <p
                  key={entry.id}
                  className="my-2 rounded-xl border p-3 text-sm"
                >
                  {entry.kind} · {entry.method} · ₹
                  {(entry.amount / 100).toFixed(2)} ·{" "}
                  {new Date(entry.createdAt).toLocaleString()}
                </p>
              ))}
              {ledger.netCollectedPaise > 0 &&
                orders.find((o) => o.id === selected)?.paymentMethod ===
                  "CASH_AT_COUNTER" && (
                  <fieldset className="my-4 rounded-xl border border-rose-100 p-4">
                    <legend className="text-sm font-bold">
                      Record cash returned to the customer
                    </legend>
                    <label className="block text-sm">
                      Amount refunded (₹)
                      <input
                        className={input}
                        type="number"
                        min="0.01"
                        max={ledger.netCollectedPaise / 100}
                        step="0.01"
                        value={refundAmount}
                        onChange={(e) => setRefundAmount(e.target.value)}
                      />
                    </label>
                    <label className="mt-2 block text-sm">
                      Reason
                      <input
                        className={input}
                        maxLength={300}
                        value={refundReason}
                        onChange={(e) => setRefundReason(e.target.value)}
                      />
                    </label>
                    <p className="my-2 text-xs text-slate-500">
                      Requires current owner or manager sign-in. This records
                      physical cash returned; it does not call an online
                      gateway.
                    </p>
                    <button
                      className={button}
                      disabled={
                        busy ||
                        !(Number(refundAmount) > 0) ||
                        refundReason.trim().length < 3
                      }
                      onClick={() =>
                        void run(async () => {
                          const current = (await QrAdminApi.orderPage({search:selected,view:'ALL'})).rows.find(
                            (o) => o.id === selected,
                          );
                          if (!current) throw Error("Order unavailable");
                          await qrApi(
                            base +
                              `/orders/${encodeURIComponent(selected)}/refund-cash`,
                            {
                              method: "POST",
                              body: JSON.stringify({
                                amountPaise: Math.round(
                                  Number(refundAmount) * 100,
                                ),
                                version: current.version,
                                idempotencyKey: attemptKey(
                                  "refund",
                                  Math.round(Number(refundAmount) * 100),
                                  refundReason.trim(),
                                ),
                                reason: refundReason.trim(),
                              }),
                            },
                          );
                          setLedger(
                            await qrApi(
                              base +
                                `/orders/${encodeURIComponent(selected)}/ledger`,
                            ),
                          );
                          const page = await QrAdminApi.orderPage({ view: 'ALL', search: orderSearch, cursor: orderCursor }); setOrders(page.rows); setOrderNext(page.nextCursor);
                          allocationAttempt.current = null;
                          setRefundAmount("");
                          setRefundReason("");
                        }, "Cash refund recorded")
                      }
                    >
                      Confirm cash has been refunded
                    </button>
                  </fieldset>
                )}
              {ledger.attempts.map((attempt: any) => (
                <p key={attempt.id} className="my-2 text-xs text-slate-500">
                  Gateway attempt: {attempt.status} · ₹
                  {(attempt.amount / 100).toFixed(2)}
                </p>
              ))}
              {licensed("QR_SPLIT_PAYMENT") &&
                ledger.outstandingPaise > 0 &&
                orders.find((o) => o.id === selected)?.paymentMethod ===
                  "CASH_AT_COUNTER" && (
                  <div className="mt-4">
                    <label className="text-sm">
                      Cash physically received (₹)
                      <input
                        className={input}
                        type="number"
                        min="0.01"
                        max={ledger.outstandingPaise / 100}
                        step="0.01"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                      />
                    </label>
                    <p className="my-2 text-xs text-slate-500">
                      Only confirm money you have received. Partial collection
                      keeps the remaining balance open.
                    </p>
                    <button
                      className={button}
                      disabled={busy || !(Number(amount) > 0)}
                      onClick={() =>
                        void run(async () => {
                          const current = (await QrAdminApi.orderPage({search:selected,view:'ALL'})).rows.find(
                            (o) => o.id === selected,
                          );
                          if (!current)
                            throw Error("Order no longer available");
                          await qrApi(
                            base +
                              `/orders/${encodeURIComponent(selected)}/cash`,
                            {
                              method: "POST",
                              body: JSON.stringify({
                                amountPaise: Math.round(Number(amount) * 100),
                                version: current.version,
                                idempotencyKey: attemptKey(
                                  "collect",
                                  Math.round(Number(amount) * 100),
                                ),
                              }),
                            },
                          );
                          setLedger(
                            await qrApi(
                              base +
                                `/orders/${encodeURIComponent(selected)}/ledger`,
                            ),
                          );
                          const page = await QrAdminApi.orderPage({ view: 'ALL', search: orderSearch, cursor: orderCursor }); setOrders(page.rows); setOrderNext(page.nextCursor);
                          allocationAttempt.current = null;
                          setAmount("");
                        }, "Cash collection recorded")
                      }
                    >
                      Record cash received
                    </button>
                  </div>
                )}
            </>
          )}
        </div>
      )}
      {section === "License" && (
        <div className="rounded-2xl border bg-white p-5">
          <h3 className="font-bold">Licensed capabilities and limits</h3>
          {/* Owner audit (QR workspace Group D · License): a flat grid mostly saying "Included"
              buried the handful of actually-blocked capabilities. Blocked ones now lead. */}
          {data.capabilities.some((c) => !c.enabled) && (
            <p className="mt-1 text-sm font-bold text-amber-800">
              {data.capabilities.filter((c) => !c.enabled).length} capabilit{data.capabilities.filter((c) => !c.enabled).length === 1 ? 'y' : 'ies'} blocked — see below for who can resolve it.
            </p>
          )}
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {[...data.capabilities].sort((a, b) => Number(a.enabled) - Number(b.enabled)).map((c) => (
              <div key={c.code} className="rounded-xl border p-3 text-sm">
                <b>
                  {labels[c.code] ??
                    toggles.find((t) => t[1] === c.code)?.[2] ??
                    c.code}
                </b>
                <p className="mt-1 text-slate-500">
                  {c.enabled ? "Included" : accessReason(c.code)}
                </p>
                {!c.enabled && requestAccess(c.code, labels[c.code] ?? toggles.find(t => t[1] === c.code)?.[2] ?? c.code.replaceAll('_', ' '))}
              </div>
            ))}
          </div>
          <p className="mt-4 text-sm text-slate-500">{data.identity.reason}</p>
          <dl className="mt-3 text-xs">
            {Object.entries(data.module.limits)
              .filter(([k, v]) => k.startsWith("qr") && typeof v === "number")
              .map(([k, v]) => (
                <div key={k} className="flex justify-between border-b py-2">
                  <dt>
                    {k
                      .replace(/^qr/, "")
                      .replace(/([A-Z])/g, " $1")
                      .trim()}
                  </dt>
                  <dd>{String(v)}</dd>
                </div>
              ))}
          </dl>
        </div>
      )}
    </div>
  );
}
