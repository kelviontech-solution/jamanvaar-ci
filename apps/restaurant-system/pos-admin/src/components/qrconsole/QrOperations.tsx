import {formatRestaurantDate} from '@jamanvaar/utils';
import { useQrUnsavedChanges } from './useQrUnsavedChanges';
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Award,
  CalendarDays,
  CheckCircle2,
  CircleAlert,
  ClipboardCheck,
  Clock,
  Layers,
  PieChart,
  RefreshCw,
  TrendingUp,
} from "lucide-react";
import { QrServiceInbox } from "@jamanvaar/ui";
import { CloudApiError, qrApi } from "../../cloud/cloudClient";
import { QrAdminApi, type QrReservationRow } from "../../cloud/qrAdminClient";
import { FeatureRequestButton } from "./FeatureRequestButton";
import { QR_BUTTON, QR_FIELD } from './qrUi';
const base = "/api/v1/restaurant/qr/operations";
export const qrRequestsApi = async <T,>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> =>
  qrApi<T>(base + path, {
    method,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const box = "rounded-2xl border border-jaman-border bg-white p-5 space-y-4";
const field = QR_FIELD;
const button = QR_BUTTON;
type SetupCheck = {id:string; label:string; ready:boolean; required:boolean; action:string; tab:string};
type SetupReport = {checks:SetupCheck[]; scope:string};
const checkHelp:Record<string,[string,string,string]> = {
  branch:['Choose an active branch','Select an active branch in the header. Contact the owner if none are available.','SUPPORT'],
  origin:['Connect the public ordering address','Ask platform support to configure the address printed on guest codes.','SUPPORT'],
  license:['Confirm QR access','Ask the platform administrator to grant QR access for this restaurant.','SUPPORT'],
  routing:['Check where orders go','Confirm the branch and QR access before staff begin receiving orders.','SUPPORT'],
  codes:['Check your codes','Create a table or menu code and review which branch it opens.','TABLES'],
  payment:['Choose how guests pay','Turn on cash or finish setting up online payments.','PAYMENTS'],
  ordering:['Turn on ordering','Enable ordering when staff are ready to receive guest orders.','SETTINGS'],
};
export function QrSetupHealth({navigate,guide=false}: {guide?:boolean; navigate:(tab:string)=>void}) {
  const [data,setData]=useState<SetupReport>();
  const [error,setError]=useState('');
  const [revision,reload]=useState(0);
  useEffect(()=>{
    let active=true;
    setError('');
    setData(undefined);
    qrRequestsApi<SetupReport>('/health').then(result=>{if(active)setData(result);})
      .catch(()=>{if(active)setError('Could not check this branch. Check your connection and try again.');});
    return ()=>{active=false;};
  },[revision]);
  const required=data?.checks.filter(c=>c.required) ?? [];
  const missing=required.filter(c=>!c.ready);
  const optional=data?.checks.filter(c=>!c.required && !c.ready) ?? [];
  const done=required.length-missing.length;
  const next=missing[0];
  const describe=(c:SetupCheck)=>checkHelp[c.id] ?? [c.label,c.action,c.tab];
  return <section className="qr-health-card" aria-label="Ordering readiness">
    <div className="qr-health-title">
      <div><ClipboardCheck size={24}/><h2 className="text-lg font-bold">Ordering setup</h2></div>
      {!guide && <button className="qr-btn secondary" onClick={()=>navigate('SETUP')}>Open setup guide</button>}
    </div>
    {error ? <p role="alert">{error}</p> : !data ? <p role="status">Checking this branch...</p> : <>
      <p role="status">{data.scope.includes('defaults')?'Restaurant defaults. Check each branch separately.':data.scope} &middot; {done} of {required.length} required checks passed</p>
      <div className="qr-health-progress"><span style={{width:done/Math.max(required.length,1)*100+'%'}}/></div>
      {next ? <div className="qg-next">
        <CircleAlert size={20}/><div><strong>{describe(next)[0]}</strong><p>{describe(next)[1]}</p></div>
        <button className="qr-btn" onClick={()=>navigate(describe(next)[2])}>{describe(next)[2]==='SUPPORT'?'Get help':'Continue'}</button>
      </div> : <p>Configuration checks passed. Scan a printed code and confirm the branch, menu and table before service. Submitted orders are real.</p>}
      <details><summary className="cursor-pointer font-bold">All checks ({missing.length} required and {optional.length} optional remaining)</summary>
        <ul className="qr-health-grid">{[...missing,...optional,...required.filter(c=>c.ready)].map(c=>
          <li key={c.id} className={c.ready?'':'needs-action'}>
            {c.ready?<CheckCircle2 size={17}/>:<CircleAlert size={17}/>}
            <div><strong>{c.id==='routing'?'Order destination':c.label}</strong>
              <small>{c.ready?'Passed':c.required?'Needs attention':'Optional'}</small>
              {!c.ready&&<><p>{describe(c)[1]}</p><button onClick={()=>navigate(describe(c)[2])}>{describe(c)[2]==='SUPPORT'?'Contact support':'Review settings'}</button></>}
            </div>
          </li>)}</ul>
      </details>
    </>}
    <button className="qr-btn secondary" disabled={!data&&!error} onClick={()=>reload(n=>n+1)}><RefreshCw size={14}/>Check again</button>
  </section>;
}
export function QrServiceOperations() {
  return (
    <div className="space-y-5">
      <QrServiceInbox api={qrRequestsApi} />
      <OperationsSettings mode="service" />
    </div>
  );
}
export function QrPickupOperations() {
  return <OperationsSettings mode="pickup" />;
}
const RESERVATION_FILTERS = ["PENDING", "CONFIRMED", "SEATED", "ALL"] as const;
export function QrReservationsInbox() {
  const [rows, setRows] = useState<QrReservationRow[] | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState<string | null>(null),
    [checking, setChecking] = useState(false),
    [access, setAccess] = useState<CloudApiError['details']>(),
    [filter, setFilter] = useState<(typeof RESERVATION_FILTERS)[number]>("PENDING");
  const request = useRef(0);
  const load = async () => {
    const id = ++request.current;
    setChecking(true);
    try {
      const result = await QrAdminApi.reservations();
      if (id !== request.current) return;
      setRows(result);
      setError("");
      setAccess(undefined);
    } catch (e) {
      if (id !== request.current) return;
      setRows(null);
      setError((e as Error).message);
      setAccess(e instanceof CloudApiError ? e.details : undefined);
    } finally {
      if (id === request.current) setChecking(false);
    }
  };
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 20000);
    return () => { ++request.current; clearInterval(t); };
  }, []);
  const act = async (id: string, status: QrReservationRow["status"]) => {
    setBusy(id);
    try {
      await QrAdminApi.reservationAction(id, status);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  if (!rows) {
    const locked = access?.code === 'QR_FEATURE_NOT_LICENSED' || error.includes("not included in the current license");
    const canRequest = access?.reason === 'NOT_INCLUDED' || !access && error.includes("not included in the current license");
    return (
      <section className={box}>
        <h2 className="text-xl font-bold">Table reservations</h2>
        {error ? <div className={locked ? "rounded-xl bg-amber-50 p-3 text-sm text-amber-900" : "rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"}>
          <h3 className="font-bold">{locked ? 'Reservations access needs attention' : 'Could not load reservations'}</h3>
          <p role="alert">{error}</p>
          {canRequest && <>
            <p className="mt-2">Super Admin can open this feature-request ticket and choose “Enable feature & resolve request”. Once approved, check access again here.</p>
            <FeatureRequestButton featureCode="QR_RESERVATIONS" featureLabel="Table reservations" />
          </>}
        </div> : <p role="status">Loading reservations…</p>}
        <button type="button" className={button} disabled={checking} onClick={() => void load()}>{checking ? 'Checking access…' : locked ? 'Check access again' : 'Try again'}</button>
      </section>
    );
  }
  const visible = rows.filter((r) => filter === "ALL" || r.status === filter);
  return (
    <section className={box}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold">Table reservations</h2>
        <button disabled={checking || !!busy} className="rounded-xl border px-3 py-2 text-xs font-bold flex items-center gap-1.5 disabled:opacity-40" onClick={() => void load()}>
          <RefreshCw size={14} /> {checking ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <p className="text-sm text-slate-600">Requests a guest sends from the restaurant website. Confirm, decline, mark seated or cancel.</p>
      {error && (
        <p role="alert" className="text-rose-700">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {RESERVATION_FILTERS.map((f) => (
          <button
            key={f}
            className={f === filter ? button : "rounded-xl border px-3 py-2 text-xs font-bold"}
            onClick={() => setFilter(f)}
          >
            {f === "ALL" ? "All" : f[0] + f.slice(1).toLowerCase()} ({f === "ALL" ? rows.length : rows.filter((r) => r.status === f).length})
          </button>
        ))}
      </div>
      {!visible.length && <p className="text-sm text-slate-500">No reservations here.</p>}
      {visible.map((r) => (
        <div key={r.id} className="rounded-xl border p-4 text-sm space-y-2">
          <div className="flex flex-wrap justify-between gap-2">
            <b>{r.name}</b>
            <span className="text-xs text-slate-500">
              {new Date(r.date + "T" + r.time).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
            </span>
          </div>
          <p>
            {r.guests} guests ·{" "}
            <a className="underline" href={"tel:" + r.phone}>
              {r.phone}
            </a>
          </p>
          {r.note && <p className="text-slate-600">{r.note}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-jaman-ivory px-3 py-1 text-xs font-bold">{r.status}</span>
            {r.status === "PENDING" && (
              <>
                <button className={button} disabled={busy === r.id} onClick={() => void act(r.id, "CONFIRMED")}>
                  Confirm
                </button>
                <button className="rounded-xl border px-3 py-2 text-xs font-bold" disabled={busy === r.id} onClick={() => void act(r.id, "DECLINED")}>
                  Decline
                </button>
              </>
            )}
            {r.status === "CONFIRMED" && (
              <>
                <button className={button} disabled={busy === r.id} onClick={() => void act(r.id, "SEATED")}>
                  Mark seated
                </button>
                <button className="rounded-xl border px-3 py-2 text-xs font-bold" disabled={busy === r.id} onClick={() => void act(r.id, "CANCELLED")}>
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
function OperationsSettings({ mode }: { mode: "service" | "pickup" }) {
  const [data, setData] = useState<any>(null),
    [draft, setDraft] = useState<any>({}),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const load = async () => {
    try {
      const r = await qrRequestsApi<any>("");
      setData(r);
      setDraft(r.settings);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void load();
  }, [mode]);
  const dirty = !!data && JSON.stringify(draft) !== JSON.stringify(data.settings);
  useQrUnsavedChanges(dirty);
  const licensed = data?.capabilities.capabilities.some(
    (c: any) =>
      c.code ===
        (mode === "service" ? "QR_SERVICE_REQUESTS" : "QR_SCHEDULED_PICKUP") &&
      c.enabled,
  );
  const set = (k: string, v: unknown) =>
    setDraft((s: any) => ({ ...s, [k]: v }));
  const keys =
    mode === "service"
      ? [
          "serviceEnabled",
          "requestTypes",
          "serviceCooldownSeconds",
          "overdueMinutes",
          "requestExpiryMinutes",
          "quietHours",
        ]
      : [
          "pickupEnabled",
          "asapEnabled",
          "leadMinutes",
          "cutoffMinutes",
          "slotMinutes",
          "slotCapacity",
          "pickupDays",
          "pickupHours",
          "closedDates",
          "pickupInstructions",
        ];
  const save = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const changes = Object.fromEntries(
        keys
          .filter(
            (k) =>
              JSON.stringify(draft[k]) !== JSON.stringify(data.settings[k]),
          )
          .map((k) => [k, draft[k]]),
      );
      if (!Object.keys(changes).length) {
        setNotice("No changes to save.");
        return;
      }
      await qrRequestsApi("", "PUT", { changes, version: data.version });
      setNotice(
        "Settings saved. Customer pages use these settings on their next refresh.",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!data) return <p>{error || "Loading operational settings…"}</p>;
  const number = (key: string, label: string, min: number, max: number) => (
    <label className="text-sm">
      {label}
      <input
        className={field}
        type="number"
        min={min}
        max={max}
        value={draft[key]}
        onChange={(e) => set(key, Number(e.target.value))}
      />
    </label>
  );
  return (
    <section className={box}>
      <h2 className={mode === "service" ? "text-xl font-bold" : "sr-only"}>
        {mode === "service" ? "Service request settings" : "Pickup scheduling"}
      </h2>
      {!licensed && (
        <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          <p>
            This optional feature is not licensed. Ask your platform
            administrator to enable it.
          </p>
          <FeatureRequestButton
            featureCode={
              mode === "service" ? "QR_SERVICE_REQUESTS" : "QR_SCHEDULED_PICKUP"
            }
            featureLabel={
              mode === "service" ? "Service requests" : "Scheduled pickup"
            }
          />
        </div>
      )}
      {/* Owner audit (Group A · Service Requests, Group F · Pickup Scheduling): cooldown/expiry/
          escalation fields (service) and numeric slots/hours (pickup) showed immediately, even
          with the feature off and the queue empty. Collapse them behind a disclosure, open by
          default only once the feature is enabled or there's an unsaved edit in progress. */}
      {licensed && (
      <details open={!!draft[mode === 'service' ? 'serviceEnabled' : 'pickupEnabled'] || dirty}>
        <summary className="cursor-pointer font-bold">{mode === 'service' ? 'Manage requests' : 'Advanced settings'}</summary>
      <fieldset disabled={busy} className="space-y-4 disabled:opacity-60 mt-3">
        {mode === "service" ? (
          <>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.serviceEnabled}
                onChange={(e) => set("serviceEnabled", e.target.checked)}
              />
              Enable customer table requests
            </label>
            <div className="grid gap-3 sm:grid-cols-3">
              {number(
                "serviceCooldownSeconds",
                "Table cooldown (seconds)",
                15,
                600,
              )}
              {number("overdueMinutes", "Overdue after (minutes)", 1, 120)}
              {number(
                "requestExpiryMinutes",
                "Expire after (minutes)",
                10,
                240,
              )}
            </div>
            <h3 className="font-bold">Request buttons</h3>
            {draft.requestTypes.map((t: any, i: number) => (
              <div className="flex items-center gap-2" key={t.id}>
                <input
                  aria-label={`Enable ${t.label}`}
                  type="checkbox"
                  checked={t.enabled}
                  onChange={(e) =>
                    set(
                      "requestTypes",
                      draft.requestTypes.map((r: any, n: number) =>
                        n === i ? { ...r, enabled: e.target.checked } : r,
                      ),
                    )
                  }
                />
                <input
                  className={field}
                  aria-label={`Label for ${t.id}`}
                  maxLength={60}
                  value={t.label}
                  onChange={(e) =>
                    set(
                      "requestTypes",
                      draft.requestTypes.map((r: any, n: number) =>
                        n === i ? { ...r, label: e.target.value } : r,
                      ),
                    )
                  }
                />
                <button
                  type="button"
                  onClick={() =>
                    set(
                      "requestTypes",
                      draft.requestTypes.filter((_: any, n: number) => n !== i),
                    )
                  }
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              className={button}
              onClick={() =>
                set("requestTypes", [
                  ...draft.requestTypes,
                  {
                    id:
                      "CUSTOM_" + crypto.randomUUID().slice(0, 8).toUpperCase(),
                    label: "New request",
                    enabled: true,
                  },
                ])
              }
            >
              Add request type
            </button>
            <p className="text-sm text-slate-600">
              Requests remain in the inbox through quiet hours; staff can
              recover them after reconnecting. Alerts here are visual, with no
              external messages or alarm sounds.
            </p>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={!!draft.quietHours}
                onChange={(e) =>
                  set(
                    "quietHours",
                    e.target.checked ? { start: "22:00", end: "08:00" } : null,
                  )
                }
              />
              Quiet hours
            </label>
            {draft.quietHours && (
              <div className="flex gap-3">
                <label>
                  From
                  <input
                    type="time"
                    className={field}
                    value={draft.quietHours.start}
                    onChange={(e) =>
                      set("quietHours", {
                        ...draft.quietHours,
                        start: e.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  To
                  <input
                    type="time"
                    className={field}
                    value={draft.quietHours.end}
                    onChange={(e) =>
                      set("quietHours", {
                        ...draft.quietHours,
                        end: e.target.value,
                      })
                    }
                  />
                </label>
              </div>
            )}
          </>
        ) : (
          <>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.pickupEnabled}
                onChange={(e) => set("pickupEnabled", e.target.checked)}
              />
              Enable scheduled takeaway pickup
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.asapEnabled}
                onChange={(e) => set("asapEnabled", e.target.checked)}
              />
              Allow ASAP takeaway
            </label>
            <p className="text-sm text-slate-600">
              Available on menu-only QR codes for takeaway. Table QR orders stay
              dine-in. Times use the restaurant timezone and also respect
              ordering hours. Pending online orders reserve capacity until
              safely cancelled; payment failures never free a slot while a
              payment could still succeed.
            </p>
            <div className="grid gap-3 sm:grid-cols-3">
              {number(
                "leadMinutes",
                "Minimum preparation lead (minutes)",
                5,
                240,
              )}
              {number("cutoffMinutes", "Booking cutoff (minutes)", 0, 240)}
              {number("slotMinutes", "Slot interval (minutes)", 10, 120)}
              {number("slotCapacity", "Orders per slot", 1, 500)}
              {number("pickupDays", "Booking horizon (days)", 1, 7)}
            </div>
            <h3 className="font-bold">Pickup hours</h3>
            {draft.pickupHours.map((h: any, i: number) => (
              <div key={i} className="flex flex-wrap gap-2">
                <select
                  aria-label="Pickup day"
                  className={field + " !w-auto"}
                  value={h.day}
                  onChange={(e) =>
                    set(
                      "pickupHours",
                      draft.pickupHours.map((r: any, n: number) =>
                        n === i ? { ...r, day: Number(e.target.value) } : r,
                      ),
                    )
                  }
                >
                  {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(
                    (d, n) => (
                      <option value={n} key={d}>
                        {d}
                      </option>
                    ),
                  )}
                </select>
                {(["open", "close"] as const).map((k) => (
                  <input
                    aria-label={`Pickup ${k} ${i}`}
                    key={k}
                    type="time"
                    className={field + " !w-auto"}
                    value={h[k]}
                    onChange={(e) =>
                      set(
                        "pickupHours",
                        draft.pickupHours.map((r: any, n: number) =>
                          n === i ? { ...r, [k]: e.target.value } : r,
                        ),
                      )
                    }
                  />
                ))}
                <button
                  onClick={() =>
                    set(
                      "pickupHours",
                      draft.pickupHours.filter((_: any, n: number) => i !== n),
                    )
                  }
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              className={button}
              onClick={() =>
                set("pickupHours", [
                  ...draft.pickupHours,
                  { day: 1, open: "10:00", close: "22:00" },
                ])
              }
            >
              Add hours
            </button>
            <label className="block text-sm">
              Closed dates (one YYYY-MM-DD per line)
              <textarea
                className={field}
                value={draft.closedDates.join("\n")}
                onChange={(e) =>
                  set("closedDates", e.target.value.split("\n").filter(Boolean))
                }
              />
            </label>
            <label className="block text-sm">
              Pickup instructions
              <textarea
                className={field}
                maxLength={300}
                value={draft.pickupInstructions}
                onChange={(e) => set("pickupInstructions", e.target.value)}
              />
            </label>
          </>
        )}
        <button className={button} disabled={busy} onClick={() => void save()}>
          {busy ? "Saving…" : "Save settings"}
        </button>
      </fieldset>
      </details>
      )}
      {error && (
        <p role="alert" className="text-rose-700">
          {error}
        </p>
      )}
      <p role="status" className="text-emerald-700">
        {notice}
      </p>
    </section>
  );
}
/** "landingSessions" -> "Landing sessions". Shared by the funnel and anywhere else a raw funnel/API key needs a readable label. */
function splitLabel(key: string) {
  return key.charAt(0).toUpperCase() + key.slice(1).replace(/([A-Z])/g, ' $1').toLowerCase();
}

/**
 * The guest journey as a shrinking set of bars, each indexed to the top of funnel (first stage =
 * 100% width) so the drop-off at every step reads at a glance -- the flat 2x4 number grid this
 * replaced had the same numbers but no sense of where guests were actually being lost.
 */
function FunnelChart({ funnel }: { funnel: Record<string, number> }) {
  const entries = Object.entries(funnel);
  const top = entries[0]?.[1] || 0;
  return (
    <div className="rounded-xl border bg-white p-4 shadow-sm">
      <h3 className="flex items-center gap-1.5 font-bold text-jaman-navy">
        <TrendingUp size={16} className="text-brand" /> Guest journey funnel
      </h3>
      <div className="mt-3 space-y-3">
        {entries.map(([k, v], i) => {
          const pct = top ? (v / top) * 100 : 0;
          const prevValue = i > 0 ? (entries[i - 1][1] as number) : null;
          const dropPct = prevValue ? Math.round(((prevValue - v) / prevValue) * 100) : null;
          return (
            <div key={k}>
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="font-semibold text-jaman-navy">{splitLabel(k)}</span>
                <span className="font-mono text-xs text-slate-500">
                  {v}
                  {dropPct !== null && dropPct !== 0 && <span className="ml-1.5 text-amber-700">-{dropPct}%</span>}
                </span>
              </div>
              <div className="mt-1 h-2.5 w-full rounded-full bg-slate-100" title={`${splitLabel(k)}: ${v} (${pct.toFixed(0)}% of ${splitLabel(entries[0]?.[0] ?? '')})`}>
                <div className="h-2.5 rounded-full bg-brand" style={{ width: `${v > 0 ? Math.max(pct, 2) : 0}%` }} />
              </div>
            </div>
          );
        })}
      </div>
      {top < 5 && (
        <p className="mt-3 text-xs text-amber-700">Too few sessions in this range to draw a reliable trend from these percentages.</p>
      )}
    </div>
  );
}

/** A ranked list of bars for one metric across categories/modes -- single brand hue since it's one series, magnitude only. */
function BarBreakdown({ title, icon, rows }: { title: string; icon?: ReactNode; rows: Array<{ label: string; detail: string; value: number }> }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="rounded-xl border bg-white p-4 shadow-sm">
      <h3 className="flex items-center gap-1.5 font-bold text-jaman-navy">
        {icon}
        {title}
      </h3>
      {rows.length ? (
        <div className="mt-3 space-y-2.5">
          {rows.map((r) => (
            <div key={r.label}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
                <span className="font-medium text-jaman-navy">{r.label}</span>
                <span className="text-xs text-slate-500">{r.detail}</span>
              </div>
              <div className="mt-1 h-2 w-full rounded-full bg-slate-100" title={`${r.label}: ${r.detail}`}>
                <div className="h-2 rounded-full bg-brand/70" style={{ width: `${(r.value / max) * 100}%` }} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-sm text-slate-500">No activity yet.</p>
      )}
    </div>
  );
}

/**
 * A thin single-series bar chart (daily trend, hourly distribution) with a native-tooltip hover
 * layer and a collapsible table fallback -- the dataviz accessibility non-negotiable for any
 * chart that isn't already fully direct-labeled.
 */
function TrendBars({ title, icon, rows, periodLabel }: { title: string; icon?: ReactNode; rows: Array<{ label: string; orders: number; valuePaise?: number }>; periodLabel: string }) {
  const max = Math.max(1, ...rows.map((r) => r.orders));
  const hasValue = rows.some((r) => r.valuePaise != null);
  return (
    <div className="rounded-xl border bg-white p-4 shadow-sm">
      <h3 className="flex items-center gap-1.5 font-bold text-jaman-navy">
        {icon}
        {title}
      </h3>
      {rows.length ? (
        <>
          <div className="mt-4 flex h-28 items-end gap-1">
            {rows.map((r) => (
              <div
                key={r.label}
                className="flex h-full flex-1 flex-col items-end justify-end"
                title={`${r.label}: ${r.orders} order${r.orders === 1 ? '' : 's'}${r.valuePaise != null ? ` · \u20B9${(r.valuePaise / 100).toLocaleString('en-IN')}` : ''}`}
              >
                <div className="w-full rounded-t-[3px] bg-brand" style={{ height: `${r.orders > 0 ? Math.max((r.orders / max) * 100, 4) : 0}%` }} />
              </div>
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[10px] text-slate-400">
            <span>{rows[0]?.label}</span>
            {rows.length > 1 && <span>{rows[rows.length - 1]?.label}</span>}
          </div>
          <details className="mt-2">
            <summary className="cursor-pointer text-xs font-semibold text-slate-500">View as table</summary>
            <table className="mt-2 w-full text-left text-xs">
              <thead>
                <tr>
                  <th className="p-1.5">{periodLabel}</th>
                  <th className="p-1.5">Orders</th>
                  {hasValue && <th className="p-1.5">Order value</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.label} className="border-t">
                    <td className="p-1.5">{r.label}</td>
                    <td className="p-1.5">{r.orders}</td>
                    {hasValue && <td className="p-1.5">{r.valuePaise != null ? `\u20B9${(r.valuePaise / 100).toLocaleString('en-IN')}` : '—'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      ) : (
        <p className="mt-2 text-sm text-slate-500">No activity yet.</p>
      )}
    </div>
  );
}

/** The one number owners actually ask about ("are guests who open the menu actually ordering?") as a hero ring, not a sentence buried below a table. */
function ConversionRing({ percent, denominator }: { percent: number; denominator: number }) {
  const r = 42, circumference = 2 * Math.PI * r, clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border bg-jaman-ivory p-4 text-center shadow-sm">
      <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
        <TrendingUp size={14} /> Menu-view to order conversion
      </span>
      <div className="relative mt-3 h-28 w-28">
        <svg viewBox="0 0 100 100" className="h-28 w-28 -rotate-90">
          <circle cx="50" cy="50" r={r} fill="none" stroke="#EBE6DD" strokeWidth="10" />
          <circle
            cx="50" cy="50" r={r} fill="none" stroke="#BF540F" strokeWidth="10" strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference - (clamped / 100) * circumference}
          />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <b className="text-2xl text-jaman-navy">{percent.toFixed(1)}%</b>
        </div>
      </div>
      <p className="mt-3 text-xs text-slate-500">Of {denominator} menu views. Repeated orders can push this over 100%.</p>
    </div>
  );
}

/** Ranked by net collections (not just views) -- the actual answer to "which item is going nice." */
function TopDishes({ items }: { items: Array<{ id: string; name: string; netCollectedPaise: number }> }) {
  const top = [...items].sort((a, b) => b.netCollectedPaise - a.netCollectedPaise).filter((i) => i.netCollectedPaise > 0).slice(0, 3);
  if (!top.length) return null;
  const max = top[0].netCollectedPaise;
  const medal = ['#F59E0B', '#94A3B8', '#B45309'];
  return (
    <div className="rounded-xl border bg-white p-4 shadow-sm">
      <h3 className="flex items-center gap-1.5 font-bold text-jaman-navy">
        <Award size={16} className="text-amber-500" /> Top performing dishes
      </h3>
      <div className="mt-3 space-y-3">
        {top.map((i, n) => (
          <div key={i.id}>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="flex items-center gap-2 font-semibold text-jaman-navy">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white" style={{ background: medal[n] }}>
                  {n + 1}
                </span>
                {i.name}
              </span>
              <span className="whitespace-nowrap text-xs text-slate-500">₹{(i.netCollectedPaise / 100).toLocaleString('en-IN')} net</span>
            </div>
            <div className="mt-1 h-2 w-full rounded-full bg-slate-100">
              <div className="h-2 rounded-full bg-brand" style={{ width: `${(i.netCollectedPaise / max) * 100}%` }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function QrMenuPerformance() {
  // Owner audit (QR workspace Group B): this page defaulted to today-only, a different default
  // range than Analytics' 7-day window right next to it, for no apparent reason — matched here.
  const today = formatRestaurantDate(new Date(),'ISO_DATE'),
    [from, setFrom] = useState(formatRestaurantDate(new Date(Date.now() - 6 * 86400000), 'ISO_DATE')), [to, setTo] = useState(today),
    [data, setData] = useState<any>(null), [error, setError] = useState(''),
    [locked,setLocked]=useState(false),[busy,setBusy]=useState(false),[access,setAccess]=useState<{planName?:string|null;reason?:string;entitlementKey?:string}|null>(null);
  const load = async () => {
    setBusy(true);setError('');
    try{const result=await qrRequestsApi<any>(`/analytics?from=${from}&to=${to}`);setData(result);setLocked(false);setAccess(null);}
    catch(error){setData(null);setError(error instanceof Error?error.message:'Could not load menu performance.');setLocked(error instanceof CloudApiError && (error.details?.code==='QR_FEATURE_NOT_LICENSED'||(error.status===403&&error.message.includes('not included in the current license'))));setAccess(error instanceof CloudApiError?error.details??null:null);}
    finally{setBusy(false);}
  };
  useEffect(() => {void load();}, []);
  const csv = () => {
    const cell = (v: unknown) =>
      '"' +
      String(v ?? "")
        .replace(/^[=+@\t\r-]/, "'$&")
        .replaceAll('"', '""') +
      '"';
    const rows = [
      [
        "Dish",
        "Category",
        "Detail opens / quick-add views",
        "Add sessions",
        "Ordered quantity",
        "Ordered value (paise)",
        "Discount (paise)",
        "Orders containing dish",
        "Collected (paise)",
        "Refunded (paise)",
        "Net collected (paise)",
      ],
      ...data.items.map((i: any) => [
        i.name,
        i.category,
        i.views,
        i.adds,
        i.orderedQuantity,
        i.orderedValuePaise,
        i.discountPaise,
        i.orderCount,
        i.collectedPaise,
        i.refundedPaise,
        i.netCollectedPaise,
      ]),
    ];
    const a = document.createElement("a"),
      url = URL.createObjectURL(
        new Blob(
          ["\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n")],
          { type: "text/csv;charset=utf-8" },
        ),
      );
    a.href = url;
    a.download = `qr-menu-performance-${from}-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <section className={box}>
      <h2 className="sr-only">Menu performance</h2>
      {locked ? (
        <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          <h3 className="font-bold">Menu Performance access needs attention</h3>
          <p>{error}</p>
          {access?.planName&&<p className="mt-2">Current plan: <strong>{access.planName}</strong></p>}
          <p className="mt-2">Super Admin can open this restaurant's purchased plan and include Menu Performance, or choose QR Complete. Individual restaurant and branch restrictions must also allow it.</p>
          <button className={button+" mt-3 mr-3"} disabled={busy} onClick={()=>void load()}>{busy?'Checking access...':'Check access again'}</button>
          <FeatureRequestButton
            featureCode="QR_MENU_ANALYTICS"
            featureLabel="Menu analytics"
          />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-3">
            <label>
              From
              <input
                className={field}
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
            <label>
              To
              <input
                className={field}
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
            <button className={button} disabled={busy} onClick={() => void load()}>
              {busy?'Loading...':'Apply dates'}
            </button>
            {data && (
              <button className={button} onClick={csv}>
                Export CSV
              </button>
            )}
          </div>
          {error && (
            <div role="alert" className="text-rose-700">
              <p>{error}</p>
            </div>
          )}
        </>
      )}
      {data && (
        <>
          <p className="text-sm text-slate-600">
            {data.dateBasis}. Uses the currently selected admin branch.
          </p>
          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_260px]">
            <FunnelChart funnel={data.funnel} />
            <ConversionRing percent={data.conversion.percent} denominator={data.conversion.denominator} />
          </div>
          <TopDishes items={data.items} />
          {(() => {
            const maxViews = Math.max(1, ...data.items.map((i: any) => i.views));
            const maxNet = Math.max(1, ...data.items.map((i: any) => i.netCollectedPaise));
            const topDish = data.items.reduce((top: any, i: any) => (!top || i.netCollectedPaise > top.netCollectedPaise ? i : top), null);
            return (
              <div className="overflow-x-auto rounded-xl border bg-white shadow-sm">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="bg-slate-50">
                      {["Dish", "Views", "Adds", "Quantity", "Orders / discount", "Net collections"].map((t) => (
                        <th className="p-3" key={t}>
                          {t}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((i: any) => (
                      <tr className="border-t" key={i.id}>
                        <td className="p-3">
                          {i.name}
                          {topDish && i.id === topDish.id && i.netCollectedPaise > 0 && (
                            <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">Top seller</span>
                          )}
                          <small className="block text-slate-500">{i.category}</small>
                        </td>
                        <td className="p-3">
                          <div className="flex items-center gap-2">
                            <span className="w-6 tabular-nums">{i.views}</span>
                            <span className="h-1.5 w-12 rounded-full bg-slate-100" title={`${i.views} views`}>
                              <span className="block h-1.5 rounded-full bg-brand/60" style={{ width: `${(i.views / maxViews) * 100}%` }} />
                            </span>
                          </div>
                        </td>
                        <td className="p-3">{i.adds}</td>
                        <td className="p-3">{i.orderedQuantity}</td>
                        <td className="p-3">
                          {i.orderCount} / ₹{(i.discountPaise / 100).toLocaleString("en-IN")}
                        </td>
                        <td className="p-3">
                          <div className="flex items-center gap-2">
                            <span className="tabular-nums">₹{(i.netCollectedPaise / 100).toLocaleString("en-IN")}</span>
                            <span className="h-1.5 w-12 rounded-full bg-slate-100" title={`₹${(i.netCollectedPaise / 100).toLocaleString("en-IN")} net collected`}>
                              <span className="block h-1.5 rounded-full bg-brand/60" style={{ width: `${(i.netCollectedPaise / maxNet) * 100}%` }} />
                            </span>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })()}
          <div className="grid gap-4 md:grid-cols-2">
            <BarBreakdown
              title="Sales by category"
              icon={<PieChart size={16} className="text-brand" />}
              rows={data.byCategory.map((r: any) => ({
                label: r.category,
                detail: `${r.quantity} units · ₹${(r.netCollectedPaise / 100).toLocaleString("en-IN")} net collected`,
                value: r.netCollectedPaise
              }))}
            />
            <BarBreakdown
              title="Ordering modes"
              icon={<Layers size={16} className="text-brand" />}
              rows={data.byMode.map((r: any) => ({
                label: r.label,
                detail: `${r.orders} orders · ₹${(r.valuePaise / 100).toLocaleString("en-IN")} order value`,
                value: r.valuePaise
              }))}
            />
            <TrendBars title="Daily order trend (restaurant time)" icon={<CalendarDays size={16} className="text-brand" />} rows={data.trend} periodLabel="Day" />
            <TrendBars title="Orders by hour (restaurant time)" icon={<Clock size={16} className="text-brand" />} rows={data.byHour} periodLabel="Hour" />
          </div>
          <p className="text-sm text-amber-900">{data.costCoverage.message}</p>
          <p className="text-xs text-slate-500">{data.definitions}</p>
          <h3 className="font-bold">Service request activity</h3>
          <p className="text-sm">
            {Object.entries(data.requestCounts)
              .map(([k, v]) => `${k}: ${v}`)
              .join(" · ")}
          </p>
          {!data.items.length && <p>No item activity in this date range.</p>}
        </>
      )}
    </section>
  );
}
export function QrBrandStudio() {
  const [draft, setDraft] = useState<any>(null),
    [original, setOriginal] = useState<any>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [images, setImages] = useState<any>({}),
    [previewStage, setPreviewStage] = useState("MENU"),
    [previewSize, setPreviewSize] = useState("MOBILE"),
    [busy, setBusy] = useState(false),
    [licensed, setLicensed] = useState(false),
    // Q04: a capability-fetch outage used to look identical to "not included in this
    // license" — setLicensed(false) is the initial value AND what a network failure left
    // behind, since the .catch() swallowed the error with no trace. Tracked separately so
    // the message (and a retry) can tell an outage apart from a real plan restriction.
    [capabilityCheckFailed, setCapabilityCheckFailed] = useState(false);
  useQrUnsavedChanges(!!original && (JSON.stringify(original) !== JSON.stringify(draft) || Object.keys(images).length > 0));
  const loadCapability = () => {
    setCapabilityCheckFailed(false);
    return qrRequestsApi<any>("")
      .then((r) =>
        setLicensed(
          r.capabilities.capabilities.some(
            (c: any) => c.code === "QR_BRANDING" && c.enabled,
          ),
        ),
      )
      .catch(() => setCapabilityCheckFailed(true));
  };
  useEffect(() => {
    QrAdminApi.branding()
      .then(r => {setDraft(r);setOriginal(r);})
      .catch((e) => setError(e.message));
    void loadCapability();
  }, []);
  const set = (k: string, v: unknown) =>
    setDraft((d: any) => ({ ...d, [k]: v }));
  const upload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    key: string,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (
      !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
      file.size > 1400000
    ) {
      setError("Choose PNG, JPEG or WebP under 1.4 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () =>
      setImages((p: any) => ({ ...p, [key]: reader.result }));
    reader.readAsDataURL(file);
  };
  const save = async (reset = false) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const body = reset
        ? { reset: true }
        : {
            ...Object.fromEntries(
              [
                "welcomeTitle",
                "welcomeMessage",
                "footerMessage",
                "orderButtonLabel",
                "accentColor",
                ...(licensed
                  ? ["backgroundColor", "layout", "contactMessage"]
                  : []),
              ].map((k) => [
                k,
                draft[k] ??
                  (k === "backgroundColor"
                    ? "#FAF8F3"
                    : k === "layout"
                      ? "CARDS"
                      : ""),
              ]),
            ),
            ...images,
          };
      const r = await qrApi<any>("/api/v1/restaurant/qr/branding", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      setDraft(r);
      setOriginal(r);
      setImages({});
      setNotice(
        reset
          ? "Branding reset."
          : "Branding saved. Refresh a customer page to see the change.",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!draft) return <p>{error || "Loading branding…"}</p>;
  const accent = draft.accentColor || "#c2570c";
  const channels = accent
    .slice(1)
    .match(/.{2}/g)
    ?.map((v: string) => parseInt(v, 16)) || [194, 87, 12];
  const brightAccent =
    channels[0] * 0.299 + channels[1] * 0.587 + channels[2] * 0.114 > 160;
  return (
    <section className={box}>
      <h2 className="text-xl font-bold">Customer page branding</h2>
      <p className="text-sm text-slate-600">
        Preview your words, images and palette before saving. Your live guest
        page keeps the restaurant and table identity supplied by the QR code.
      </p>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          {[
            ["welcomeTitle", "Welcome heading", 80],
            ["welcomeMessage", "Welcome message", 300],
            ["footerMessage", "Footer message", 300],
            ["orderButtonLabel", "Order button label", 30],
          ].map(([k, l, max]) => (
            <label key={k} className="block text-sm">
              {l}
              <input
                className={field}
                maxLength={Number(max)}
                value={draft[k] ?? ""}
                onChange={(e) => set(String(k), e.target.value)}
              />
            </label>
          ))}
          <label className="block text-sm">
            Accent colour
            <input
              className={field}
              type="color"
              value={accent}
              onChange={(e) => set("accentColor", e.target.value)}
            />
          </label>
          <label className="block text-sm">
            Restaurant logo
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className={field}
              onChange={(e) => void upload(e, "logo")}
            />
          </label>
          <button
            className="rounded-xl border px-4 py-2 text-sm"
            onClick={() => setImages((p: any) => ({ ...p, logo: null }))}
          >
            Use default logo
          </button>
          <fieldset
            disabled={!licensed}
            className="space-y-3 rounded-xl border border-jaman-border bg-slate-50 p-4"
          >
            <legend className="px-1 font-bold">
              Optional advanced branding
            </legend>
            {capabilityCheckFailed ? (
              <p className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
                Couldn't check your license for this feature.{" "}
                <button type="button" className="font-bold underline" onClick={() => void loadCapability()}>
                  Retry
                </button>
              </p>
            ) : !licensed && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                QR Branding is not included in this license.
              </p>
            )}
            <label className="block text-sm">
              Cover image
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className={field}
                onChange={(e) => void upload(e, "cover")}
              />
            </label>
            <button
              className="rounded-xl border px-4 py-2 text-sm"
              onClick={() => setImages((p: any) => ({ ...p, cover: null }))}
            >
              Use menu cover
            </button>
            <label className="block text-sm">
              Light background
              <input
                type="color"
                className={field}
                value={draft.backgroundColor || "#FAF8F3"}
                onChange={(e) => set("backgroundColor", e.target.value)}
              />
            </label>
            <label className="block text-sm">
              Menu presentation
              <select
                aria-label="Menu presentation"
                className={field}
                value={draft.layout || "CARDS"}
                onChange={(e) => set("layout", e.target.value)}
              >
                <option value="CARDS">Image cards</option>
                <option value="COMPACT">Compact list</option>
              </select>
            </label>
            <label className="block text-sm">
              Contact / assistance message
              <input
                className={field}
                maxLength={160}
                value={draft.contactMessage || ""}
                onChange={(e) => set("contactMessage", e.target.value)}
              />
            </label>
          </fieldset>
          <div className="flex flex-wrap gap-3">
            <button
              disabled={busy}
              className={button}
              onClick={() => void save()}
            >
              Save branding
            </button>
            <button
              className="rounded-xl border px-4 py-2 text-sm"
              disabled={busy}
              onClick={() =>
                void QrAdminApi.branding()
                  .then((r) => {
                    setDraft(r);
                    setOriginal(r);
                    setImages({});
                    setNotice("Unsaved changes discarded.");
                  })
                  .catch((e) => setError(e.message))
              }
            >
              Discard changes
            </button>
            {licensed && (
              <button
                disabled={busy}
                className="rounded-xl border px-4 py-2 text-sm"
                onClick={() => void save(true)}
              >
                Reset defaults
              </button>
            )}
          </div>
        </div>
        <div>
          <p className="mb-3 text-xs font-bold text-slate-500">
            STYLE PREVIEW · SAMPLE DATA · NO LIVE ORDER
          </p>
          <div className="mb-3 flex flex-wrap gap-2">
            <select
              aria-label="Preview screen"
              className={field}
              value={previewStage}
              onChange={(e) => setPreviewStage(e.target.value)}
            >
              <option value="MENU">Menu</option>
              <option value="CART">Cart</option>
              <option value="CHECKOUT">Checkout</option>
            </select>
            <select
              aria-label="Preview device"
              className={field}
              value={previewSize}
              onChange={(e) => setPreviewSize(e.target.value)}
            >
              <option value="MOBILE">Mobile</option>
              <option value="DESKTOP">Desktop</option>
            </select>
          </div>
          <div
            className={`mx-auto ${previewSize === "MOBILE" ? "max-w-sm" : "w-full"} overflow-hidden rounded-[28px] border-4 border-slate-800 shadow-lg`}
            style={{
              background: draft.backgroundColor || "#FAF8F3",
              color: "#0b253a",
            }}
          >
            <header className="flex items-center gap-3 bg-white p-4">
              <img
                className="h-12 w-20 object-contain"
                src={
                  images.logo === null
                    ? `${location.pathname.startsWith("/qr/") ? "/qr/" : "/restaurant-admin/"}assets/branding/jamanvaar-logo.png`
                    : images.logo ||
                      draft.logoUrl ||
                      `${location.pathname.startsWith("/qr/") ? "/qr/" : "/restaurant-admin/"}assets/branding/jamanvaar-logo.png`
                }
                alt="Preview logo"
              />
              <div>
                <b>{draft.welcomeTitle || "Your restaurant"}</b>
                <small className="block">Main branch · Table 1</small>
              </div>
            </header>
            {images.cover !== null && (images.cover || draft.coverUrl) && (
              <img
                className="h-32 w-full object-cover"
                src={
                  images.cover === null ? "" : images.cover || draft.coverUrl
                }
                alt="Preview cover"
              />
            )}
            <div className="p-5">
              <span
                className="text-xs font-bold"
                style={{ color: brightAccent ? "#0b253a" : accent }}
              >
                FRESH FROM OUR KITCHEN
              </span>
              <h3 className="my-3 text-2xl font-bold">
                {draft.welcomeTitle ? (
                  draft.welcomeTitle
                ) : (
                  <>
                    Good food.
                    <br />
                    Great company.
                  </>
                )}
              </h3>
              <p className="text-sm">
                {draft.welcomeMessage ||
                  "Pick your favourites, make them yours, and let us take care of the rest."}
              </p>
              <div className="mt-4 rounded-2xl bg-white p-4">
                <h4 className="mb-2 font-bold">
                  {previewStage === "MENU"
                    ? "Our menu"
                    : previewStage === "CART"
                      ? "Your cart"
                      : "Checkout"}
                </h4>
                <b>Sample Gujarati Thali</b>
                <p className="text-sm">Shaak, dal, rice and rotli</p>
                <p className="mt-3 font-bold">₹299</p>
                {previewStage !== "MENU" && (
                  <p className="mt-3 text-sm">
                    1 meal · Subtotal ₹299 · Total ₹299
                  </p>
                )}
                {previewStage === "CHECKOUT" && (
                  <p className="mt-3 text-sm">
                    Pay at counter · Sample preview
                  </p>
                )}
              </div>
              <button
                disabled
                className="mt-5 w-full rounded-xl p-3 font-bold"
                style={{
                  background: accent,
                  color: brightAccent ? "#0b253a" : "#fff",
                }}
              >
                {draft.orderButtonLabel || "Place order"} · ₹299
              </button>
              <p className="mt-4 text-sm">{draft.contactMessage}</p>
              <p className="mt-4 text-center text-xs">{draft.footerMessage}</p>
            </div>
          </div>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-rose-700">
          {error}
        </p>
      )}
      <p role="status" className="text-emerald-700">
        {notice}
      </p>
      <p className="text-xs text-slate-500">
        Custom domains require verified DNS ownership, TLS and routing setup by
        the platform administrator. Customer links currently use the configured
        platform domain.
      </p>
    </section>
  );
}
