import React, { useState, useEffect, useMemo, useRef } from 'react';
import { db, kdsDb, KOTRepository, AuditRepository, KeyValueStore, setKitchenPriority } from '@jamanvaar/database';
import { DeviceGate, getAssignedStation, lanMeshSync, SyncOutboxEngine, EndpointResolver } from '@jamanvaar/sync';
import { KOTRecord, KOTStatus, KOTItem } from '@jamanvaar/types';
import { KdsTicketCard } from './KdsTicketCard';
import { loadKitchenDisplay, saveKitchenDisplay } from './displayPreferences';
import { useStaffLanguage } from '@jamanvaar/ui';
import { KitchenStationRepository } from '@jamanvaar/database';
import { KdsExpoBoard } from './KdsExpoBoard';
import { KdsSettingsDrawer } from './KdsSettingsDrawer';
import { KdsAllDayPanel } from './KdsAllDayPanel';
import { buildExpoBoard, connectionLevel, effectiveItemStatus, liveItems, orderProgress, prepMinutes, prepSummary, sortForKitchen, ticketAge, matchesKitchenSearch, ticketsForStation, needsCancellationAcknowledgement } from './kdsLogic';
import { Platform } from '@jamanvaar/api';
import { activateKdsDevice, deviceFetch, isKdsDeviceConnected, reportAiQueryNow, CloudApiError } from './cloud/cloudClient';
import {
  JamanAiAssistantModal, useAiAccess,
  NotificationToastContainer,
  JAMANVAARStartup,
  EmptyState,
  ActivationWelcomeScreen,
  JAMANVAAR_LOGOS,
  printThermalKotTicket, Modal, OrderActivityView, type CanonicalOrderActivity
} from '@jamanvaar/ui';
import { SessionPersistence, EntitlementService, startTerminalIdleLock } from '@jamanvaar/business';
import { sound } from '@jamanvaar/ui';
import { useKdsDeviceSync } from './hooks/useKdsDeviceSync';
import { useKdsLanMesh } from './hooks/useKdsLanMesh';
import { KdsActivationScreen } from './components/auth/KdsActivationScreen';
import { KdsSignInScreen } from './components/auth/KdsSignInScreen';
import { ChefHat, UtensilsCrossed, CheckCheck, WifiOff, Search, X, Sparkles, ArrowRight, Settings, ClipboardList } from 'lucide-react';

const loadOrderActivity = async (id: string): Promise<CanonicalOrderActivity> => {const r=await deviceFetch(`/api/v1/orders/sync/${encodeURIComponent(id)}/activity`);if(!r.ok)throw new Error('Activity unavailable');return r.json();};
/** Who took the order: a table order from the Captain app is the waiter's, anything else was rung up by a cashier (BUG-157). */
function kotTakenByLabel(kot: KOTRecord): string {
  const order = db.orders.find((o) => o.id === kot.orderId);
  return order?.source_type === 'CAPTAIN' || order?.captainName ? 'Captain' : 'Cashier';
}

/**
 * B2-020: the ticket chip printed the raw `OrderType` enum verbatim ("DINE_IN"), and a fake/test
 * ticket with no table read the contradictory "Takeaway • DINE_IN" (the "Takeaway" half was a
 * hardcoded guess from a missing table number, not the order's own real type). Always show a real
 * friendly label for the order's own `orderType`, not a guess.
 */
const ORDER_TYPE_LABEL: Record<string, string> = {
  DINE_IN: 'Dine In',
  TAKEAWAY: 'Takeaway',
  DELIVERY: 'Delivery',
  TOKEN: 'Token',
  TOKEN_QR: 'Token (QR)',
  QR_TABLE: 'QR Table',
  KIOSK: 'Kiosk',
  PICKUP: 'Pickup',
  ONLINE: 'Online',
  COMPLIMENTARY: 'Complimentary'
};

export const App: React.FC = () => {
  const ai = useAiAccess();
  const {t:staffText} = useStaffLanguage();
  const [display, setDisplay] = useState(() => loadKitchenDisplay('ALL'));
  const [displayError, setDisplayError] = useState('');
  const [assistantOpen, setAssistantOpen] = useState(false);
  // Bugs #2/#4: Staff Practice and "Display & station timing" used to live inline in/under the
  // header (a floating popover and a page-pushing <details> block). One gear-icon drawer now holds
  // both, plus language, switch-station, fullscreen and sound -- it opens over nothing and never
  // changes the board's own layout.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [allDayOpen, setAllDayOpen] = useState(false);
  const [captainServicePolicy, setCaptainServicePolicy] = useState(() => DeviceGate.getState().captainHandlesService);
  useEffect(() => DeviceGate.subscribe(() => setCaptainServicePolicy(DeviceGate.getState().captainHandlesService)), []);
  const [kots, setKots] = useState<KOTRecord[]>(kdsDb.kots);

  // A Kiosk order paid cash-at-counter never belongs on this screen: its ticket is a printed slip handed
  // straight to the kitchen, not a digital one here (see kiosk-user's proceedToConfirmation, the only
  // other place this split is made). Online/UPI kiosk orders, and every POS/Captain order, show here as
  // before -- this only ever hides the one specific combination, nothing else.
  const visibleKots = useMemo(
    () => kots.filter((k) => !(k.orderType === 'KIOSK' && db.orders.find((o) => o.id === k.orderId)?.paymentMethod === 'CASH_AT_COUNTER')),
    [kots, db.orders]
  );

  // A new ticket needs an audible cue: cooks are not watching the screen. Tickets normally arrive from the cloud (a Captain
  // tablet or POS on another device), not over the same-browser mesh, so the cue follows the ticket list itself. One beep
  // per batch of tickets not seen before; what was already on screen at start-up stays quiet.
  const seenKotIds = useRef<Set<string> | null>(null);
  useEffect(() => {
    const ids = new Set(visibleKots.map((k) => k.id));
    const seen = seenKotIds.current;
    seenKotIds.current = ids;
    if (seen === null) return;
    if (visibleKots.some((k) => !seen.has(k.id) && k.status !== 'READY' && k.status !== 'SERVED' && k.status !== 'CANCELLED')) sound.play('kot');
  }, [visibleKots]);

  // A cancelled dish or ticket is an alarm, not a silent disappearance: it stays on screen in red until a cook dismisses it,
  // and it makes a different (warning) sound the moment it arrives.
  const DISMISSED_KEY = 'jamanvaar_kds_dismissed_cancelled';
  const [dismissed, setDismissed] = useState<Set<string>>(() => {
    try {
      return new Set<string>(JSON.parse(KeyValueStore.get(DISMISSED_KEY) || '[]'));
    } catch {
      return new Set<string>();
    }
  });
  const dismissCancelled = (kot: KOTRecord) => {
    setDismissed((prev) => {
      const next = new Set(prev).add(kot.id);
      try {
        KeyValueStore.set(DISMISSED_KEY, JSON.stringify([...next].slice(-200)));
      } catch {
        // Storage unavailable: the ticket stays dismissed until the screen reloads.
      }
      return next;
    });
  };
  const seenCancelled = useRef<Set<string> | null>(null);
  useEffect(() => {
    const now = new Set<string>();
    visibleKots.forEach((k) => {
      if (k.status === 'CANCELLED') now.add(k.id);
      k.items?.forEach((i) => { if (i.status === 'CANCELLED') now.add(`${k.id}:${i.id}`); });
    });
    const before = seenCancelled.current;
    seenCancelled.current = now;
    if (before === null) return;
    if ([...now].some((id) => !before.has(id))) sound.play('warning');
  }, [visibleKots]);

  // Is this screen still hearing from the server? Shown in the header and, when it is not, as a bar across the top.
  const startedAt = useRef(Date.now());
  const [conn, setConn] = useState<{ level: ReturnType<typeof connectionLevel>; ageSec: number | null }>({ level: 'ok', ageSec: null });
  const [undo, setUndo] = useState<{ text: string; run?: () => void } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const offerUndo = (text: string, run?: () => void) => {
    setUndo({ text, run });
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndo(null), 7000);
  };

  // A smaller logo on a phone-sized screen so the header does not eat the tickets' space.

  // A kitchen screen must never go to sleep mid-service (display port: wake lock in a browser, native in a shell).
  useEffect(() => {
    Platform.display.keepAwake(true);
    return () => Platform.display.keepAwake(false);
  }, []);

  // Device activation gate — same activation-key flow as POS/POS-admin.
  // Without a device token this terminal has no way to reach cloud/api at
  // all, so it stays on LAN-mesh-only visibility until activated.
  const [isDeviceActivated, setIsDeviceActivated] = useState<boolean>(() => isKdsDeviceConnected());
  const [activationCode, setActivationCode] = useState('');
  const [activationError, setActivationError] = useState('');
  const [isActivating, setIsActivating] = useState(false);
  // Only true right after THIS activation succeeds — a one-time
  // orientation screen, not a persistent state.
  const [activityOrderId, setActivityOrderId] = useState<string | null>(null);
  const [showActivationWelcome, setShowActivationWelcome] = useState(false);

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsActivating(true);
    setActivationError('');
    try {
      await activateKdsDevice(activationCode);
      setIsDeviceActivated(true);
      setShowActivationWelcome(true);
    } catch (err) {
      setActivationError(err instanceof CloudApiError ? err.message : "Could not complete activation. Check this device's internet connection and try again.");
    } finally {
      setIsActivating(false);
    }
  };

  useKdsDeviceSync(isDeviceActivated);

  // KDS Authentication State — restored from persisted session
  const _kdsSession = SessionPersistence.load('kds');
  const [isKdsLoggedIn, setIsKdsLoggedIn] = useState<boolean>(_kdsSession !== null);
  const [kdsStationSelection, setKdsStationSelection] = useState(
    getAssignedStation() || _kdsSession?.stationName || 'ALL'
  );
  // Initialize active station from session (so KDS resumes on correct station after refresh)
  const [selectedStation, setSelectedStation] = useState<string>(
    getAssignedStation() || _kdsSession?.stationName || 'ALL'
  );
  // A station assigned by Restaurant Admin wins over what was picked on this screen, and follows a change made later.
  useEffect(() => {
    const follow = () => {
      const assigned = getAssignedStation();
      if (assigned) { setKdsStationSelection(assigned); setSelectedStation(assigned); }
    };
    follow();
    const t = setInterval(follow, 5000);
    return () => clearInterval(t);
  }, []);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PREPARING' | 'READY' | 'SERVED' | 'EXPO'>('ALL');
  useEffect(() => {setDisplay(loadKitchenDisplay(selectedStation));setDisplayError('');},[selectedStation]);
  const updateDisplay = (partial: Partial<typeof display>) => {
    try {const next = {...display,...partial};saveKitchenDisplay(selectedStation,next);setDisplay(next);setDisplayError('');}
    catch(e) {setDisplayError(e instanceof Error ? e.message : 'Could not save display settings.');}
  };
  const [ticketSearch, setTicketSearch] = useState('');
  const sortMode = display.ticketOrder;
  const [currentTime, setCurrentTime] = useState<string>(
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );

  // Real-time Clock Timer for elapsed calculations
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      );
      const since = EndpointResolver.msSinceLastContact();
      const level = connectionLevel(since, typeof navigator === 'undefined' ? true : navigator.onLine !== false, Date.now() - startedAt.current);
      setConn((prev) => (prev.level === level && prev.ageSec === (since === null ? null : Math.floor(since / 1000)) ? prev : { level, ageSec: since === null ? null : Math.floor(since / 1000) }));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useKdsLanMesh(setKots);

  // The kitchen stations are the ones this restaurant really uses: every station named on a dish in the menu (Restaurant Admin > Menu),
  // plus any a live ticket already carries. Nothing is hard-coded, so a new station added to a dish appears here by itself.
  const kitchenStations = useMemo(() => {
    const seen = new Map<string, string>();
    const add = (name?: string) => {
      const t = (KitchenStationRepository.resolve(name || '')?.name || name || '').trim();
      if (t && t.toUpperCase() !== 'ALL' && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
    };
    KitchenStationRepository.list().forEach(station => add(station.name));
    db.menuItems.forEach((m) => add(m.kitchenStation));
    kots.forEach((k) => { add(k.station); k.items?.forEach((it) => add(it.kitchenStation)); });
    add(getAssignedStation() || undefined);
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kots, db.menuItems.length]);
  const stationChoices = useMemo(() => [{ id: 'ALL', label: 'All stations' }, ...kitchenStations.map((n) => ({ id: KitchenStationRepository.resolve(n)?.id || n, label: n }))], [kitchenStations]);

  // Station Filtering Logic
  const stationKots = useMemo(() => {
    return ticketsForStation(visibleKots, selectedStation);
  }, [visibleKots, selectedStation]);

  // Derived KPI Counts (Station Aware)
  const activePreparingCount = useMemo(() => {
    return stationKots.filter(
      (k) => k.status === 'PREPARING' || k.status === 'PENDING' || k.status === 'ACCEPTED' || (k.status as any) === 'COOKING'
    ).length;
  }, [stationKots]);

  const readyPickupCount = useMemo(() => {
    return stationKots.filter((k) => k.status === 'READY').length;
  }, [stationKots]);

  const servedCount = useMemo(() => {
    return stationKots.filter((k) => k.status === 'SERVED').length;
  }, [stationKots]);

  // Cancellation stays visible until acknowledged; ticket creation age cannot suppress a new cancellation.
  const cancelledAlert = (k: KOTRecord) => needsCancellationAcknowledgement(k, dismissed);
  const alertCount = useMemo(() => stationKots.filter(cancelledAlert).length,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [stationKots, dismissed]);

  // What is on screen for the chosen tab: cooking tickets oldest first (the one waiting longest is on top), then ready ones.
  const filteredKots = useMemo(() => {
    const searched = stationKots.filter(k => matchesKitchenSearch(k, ticketSearch));
    if (statusFilter === 'SERVED') {
      return searched
        .filter((k) => k.status === 'SERVED')
        .sort((a, b) => new Date(b.servedAt ?? b.createdAt).getTime() - new Date(a.servedAt ?? a.createdAt).getTime())
        .slice(0, 60);
    }
    const picked = searched.filter((kot) => {
      if (kot.status === 'CANCELLED') return statusFilter !== 'READY' && cancelledAlert(kot);
      if (statusFilter === 'ALL') return kot.status !== 'SERVED';
      if (statusFilter === 'PREPARING') {
        return kot.status === 'PREPARING' || kot.status === 'PENDING' || kot.status === 'ACCEPTED' || (kot.status as any) === 'COOKING';
      }
      return kot.status === statusFilter;
    });
    return sortForKitchen(picked, id => sortMode === 'PRIORITY' ? db.orders.find(o => o.id === id)?.kitchenPriority : undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stationKots, statusFilter, dismissed, ticketSearch, sortMode]);

  // A table order is only truly "served" once a captain has physically delivered it — the kitchen marking
  // it served itself (while the plate may still be sitting at the pass going cold) is exactly the gap that
  // put Captain's own "Food Ready for Delivery" queue there in the first place. This only applies when the
  // restaurant actually has the Captain app (a paid add-on): without it, nobody else can ever mark a dine-in
  // ticket served, so the kitchen keeps that ability rather than stranding every table order at "Ready" forever.
  const captainHandlesService = captainServicePolicy ?? EntitlementService.checkCaptainAppAccess().allowed;

  const toCook = useMemo(() => prepSummary(stationKots), [stationKots]);
  const prepTimeOf = useMemo(() => {
    const byId = new Map(db.menuItems.map((m) => [m.id, m.prepTimeMinutes] as const));
    return (id: string) => byId.get(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db.menuItems.length]);

  // Order aging intelligence: a ticket going from "on time" to "late" is a real kitchen event even
  // though no order data changed -- only time passing made it true. Alerts once per ticket the
  // moment it first crosses into late, using the same debounce shape as the cancellation alarm
  // above (a Set of ids already alerted), piggybacking on the clock tick already running for the
  // on-screen timers rather than polling separately.
  const seenLate = useRef<Set<string>>(new Set());
  useEffect(() => {
    const stillActive = new Set(stationKots.filter((k) => k.status !== 'READY' && k.status !== 'SERVED' && k.status !== 'CANCELLED').map((k) => k.id));
    for (const id of seenLate.current) if (!stillActive.has(id)) seenLate.current.delete(id);
    let newlyLate = false;
    for (const kot of stationKots) {
      if (kot.status === 'READY' || kot.status === 'SERVED' || kot.status === 'CANCELLED') continue;
      const late = ticketAge(kot, Date.now(), prepMinutes(kot, prepTimeOf, display)).level === 'late';
      if (late && !seenLate.current.has(kot.id)) { seenLate.current.add(kot.id); newlyLate = true; }
    }
    if (newlyLate) sound.play('warning');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTime]);

  // The person at the screen, for the audit trail (it used to say "Head Chef" for everyone).
  const chefName = () => SessionPersistence.load('kds')?.fullName || 'Kitchen';
  const logKitchen = (action: string, details: string) => AuditRepository.log({ action, category: 'ORDER', details, username: chefName() });
  const changePriority = (kot: KOTRecord, priority: 'NORMAL' | 'URGENT') => {
    if (!setKitchenPriority(kot.orderId, priority)) return;
    logKitchen('KITCHEN_PRIORITY_CHANGED', `Order #${kot.orderNumber}: ${priority} priority`);
    SyncOutboxEngine.flush();
  };
  const reprintKot = (kot: KOTRecord) => {
    printThermalKotTicket(kot, '80mm', { reprint: true });
    logKitchen('KOT_REPRINTED', `Reprint KOT #${kot.kotNumber} for token #${kot.tokenNumber}`);
    offerUndo(`Reprint opened for #${kot.tokenNumber}. Choose your kitchen printer.`);
  };
  // Every change is pushed at once so the Captain and the counter see it within a second.
  const commit = () => {
    kdsDb.notify();
    setKots([...kdsDb.kots]);
    SyncOutboxEngine.flush();
  };
  const announceReady = (kot: KOTRecord) =>
    lanMeshSync.broadcast('FOOD_READY', {
      tableNumber: kot.tableNumber,
      kotId: kot.id,
      kotNumber: kot.kotNumber,
      orderId: kot.orderId,
      orderNumber: kot.orderNumber,
      items: kot.items,
      dishName: kot.items?.[0]?.name,
      quantity: kot.items?.[0]?.quantity,
      station: kot.station
    });

  // Ticket-level change (start cooking, served). Ready and undo go through the dish-level functions below.
  const updateStatus = (kotId: string, nextStatus: KOTStatus) => {
    const targetKot = kdsDb.kots.find((k) => k.id === kotId);
    if (!targetKot) return;
    if (nextStatus === 'SERVED') targetKot.printed = true;
    KOTRepository.updateKOTStatus(kotId, nextStatus);
    commit();
    logKitchen(`KOT_${nextStatus}`, `KOT #${targetKot.kotNumber} status updated to ${nextStatus} on KDS`);
    lanMeshSync.broadcast('KOT_STATUS_CHANGED', { kotId: targetKot.id, status: nextStatus });
    if (nextStatus === 'READY') announceReady(targetKot);
    else if (nextStatus === 'SERVED') {
      lanMeshSync.broadcast('ORDER_SERVED', { tableNumber: targetKot.tableNumber, kotId: targetKot.id, kotNumber: targetKot.kotNumber });
      offerUndo(`Ticket #${targetKot.tokenNumber} served`, () => recallTicket(targetKot));
    }
  };

  const setDish = (kot: KOTRecord, item: KOTItem, next: 'PREPARING' | 'READY'): boolean => {
    const live = kdsDb.kots.find((k) => k.id === kot.id);
    if (!live || !KOTRepository.setItemStatus(kot.id, item.id, next)) return false;
    logKitchen(next === 'READY' ? 'KOT_ITEM_READY' : 'KOT_ITEM_UNDONE', `${item.quantity} x ${item.name} on KOT #${kot.kotNumber} ${next === 'READY' ? 'marked ready' : 'put back to cooking'}`);
    lanMeshSync.broadcast('KOT_STATUS_CHANGED', { kotId: kot.id, status: live.status });
    if (next === 'READY' && live.status === 'READY') announceReady(live);
    commit();
    return true;
  };

  // One tap on a dish: cooking -> ready, ready -> back to cooking. The ticket becomes ready by itself with its last dish.
  const toggleDish = (kot: KOTRecord, item: KOTItem) => {
    const next = effectiveItemStatus(kot, item) === 'READY' ? 'PREPARING' : 'READY';
    if (!setDish(kot, item, next)) return;
    if (next === 'READY') offerUndo(`${item.name} ready`, () => { setDish(kot, item, 'PREPARING'); setUndo(null); });
  };

  const markAllReady = (kot: KOTRecord) => {
    const live = kdsDb.kots.find((k) => k.id === kot.id);
    if (!live) return;
    let moved = 0;
    liveItems(live).forEach((i) => {
      if (effectiveItemStatus(live, i) !== 'READY' && effectiveItemStatus(live, i) !== 'SERVED' && KOTRepository.setItemStatus(kot.id, i.id, 'READY')) moved += 1;
    });
    if (moved === 0) KOTRepository.updateKOTStatus(kot.id, 'READY');
    logKitchen('KOT_READY', `KOT #${live.kotNumber} marked ready on KDS`);
    lanMeshSync.broadcast('KOT_STATUS_CHANGED', { kotId: live.id, status: 'READY' });
    announceReady(live);
    commit();
    offerUndo(`Ticket #${live.tokenNumber} ready`, () => recallTicket(live));
  };

  function recallTicket(kot: KOTRecord) {
    if (KOTRepository.recallKot(kot.id)) {
      logKitchen('KOT_RECALLED', `KOT #${kot.kotNumber} brought back to cooking on KDS`);
      lanMeshSync.broadcast('KOT_STATUS_CHANGED', { kotId: kot.id, status: 'PREPARING' });
      commit();
      setUndo(null);
    } else {
      offerUndo('This ticket cannot be brought back: the order is already settled.');
    }
  }

  // The pass looks at every station, whichever one this screen is set to.
  const expoBoard = useMemo(
    () => {
      const matching = new Set(visibleKots.filter(k => matchesKitchenSearch(k, ticketSearch)).map(k => k.orderId));
      return buildExpoBoard(visibleKots.filter(k => matching.has(k.orderId)), Date.now(), prepTimeOf, id => sortMode === 'PRIORITY' ? db.orders.find(o => o.id === id)?.kitchenPriority : undefined);
    },
    // currentTime ticks every second, which keeps each order's age moving
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleKots, currentTime, prepTimeOf, ticketSearch, sortMode]
  );

  const serveOrder = (order: { orderId: string; tableNumber?: string; tokenNumber: string; ticketIds: string[] }) => {
    const served: KOTRecord[] = [];
    for (const id of order.ticketIds) {
      const t = kdsDb.kots.find((k) => k.id === id);
      if (!t) continue;
      t.printed = true;
      KOTRepository.updateKOTStatus(id, 'SERVED');
      lanMeshSync.broadcast('KOT_STATUS_CHANGED', { kotId: t.id, status: 'SERVED' });
      lanMeshSync.broadcast('ORDER_SERVED', { tableNumber: t.tableNumber, kotId: t.id, kotNumber: t.kotNumber });
      served.push(t);
    }
    if (served.length === 0) return;
    logKitchen('KOT_SERVED', `Order #${served[0].orderNumber} sent out from the pass (${served.length} ticket${served.length === 1 ? '' : 's'})`);
    commit();
    offerUndo(`${order.tableNumber ? `Table ${order.tableNumber}` : `Token ${order.tokenNumber}`} sent out`, () => { served.forEach((t) => KOTRepository.recallKot(t.id)); commit(); setUndo(null); });
  };

  const retryNow = () => {
    void SyncOutboxEngine.processOutbox({ ignoreBackoff: true });
    void SyncOutboxEngine.catchUpFromCloud();
  };

  const stationName = selectedStation === 'ALL' ? 'All stations' : KitchenStationRepository.resolve(selectedStation)?.name || selectedStation;

  const handleKdsLogout = () => {
    setIsKdsLoggedIn(false);
    SessionPersistence.clear('kds');
  };

  // Staff PIN again only after 2 hours with nobody using the kitchen screen (startTerminalIdleLock).
  useEffect(() => (isKdsLoggedIn ? startTerminalIdleLock('kds', () => { setIsKdsLoggedIn(false); SessionPersistence.clear('kds'); }) : undefined), [isKdsLoggedIn]);

  // Device activation gate — this terminal has no cloud identity until an
  // activation code is redeemed. Runs before the PIN-login screen below,
  // mirroring POS's activation-before-staff-login order.
  if (!isDeviceActivated) {
    return (
      <KdsActivationScreen
        activationCode={activationCode}
        setActivationCode={setActivationCode}
        activationError={activationError}
        isActivating={isActivating}
        onSubmit={handleActivate}
      />
    );
  }

  if (showActivationWelcome) {
    return (
      <ActivationWelcomeScreen
        appName="Kitchen Display"
        tips={[
          'Pick your station (or "All") on the next screen.',
          'Real orders sent from POS, Captain, or Kiosk appear here automatically — nothing to configure.',
          'Mark a ticket Ready or Served with one tap once it\'s cooking.'
        ]}
        onContinue={() => setShowActivationWelcome(false)}
      />
    );
  }

  // =========================================================================
  // 1. KDS AUTHENTICATION & STATION LOCK SCREEN
  // =========================================================================
  if (!isKdsLoggedIn) {
    return (
      <KdsSignInScreen
        kitchenStations={kitchenStations}
        stationChoices={stationChoices}
        kdsStationSelection={kdsStationSelection}
        setKdsStationSelection={setKdsStationSelection}
        onLoggedIn={(stationName) => {
          setSelectedStation(stationName);
          setIsKdsLoggedIn(true);
        }}
      />
    );
  }

  // =========================================================================
  // 2. KDS MAIN OPERATIONS WORKSPACE
  // =========================================================================
  const nowMs = Date.now();
  const tabs = [
    { id: 'ALL', label: 'ACTIVE', short: 'Active', count: activePreparingCount + readyPickupCount + alertCount, icon: UtensilsCrossed },
    { id: 'SERVED', label: 'SERVED', short: 'Served', count: servedCount, icon: CheckCheck },
    { id: 'EXPO', label: 'EXPO (PASS)', short: 'Pass', count: expoBoard.length, icon: ArrowRight }
  ] as const;

  const renderTicket = (kot: KOTRecord) => {
    const cashier = kot.cashierName ? `${kotTakenByLabel(kot)}: ${kot.cashierName}` : null;
    return (
      <KdsTicketCard
        key={kot.id}
        kot={kot}
        age={ticketAge(kot, nowMs, prepMinutes(kot, prepTimeOf, display))}
        progress={orderProgress(kdsDb.kots, kot.orderId)}
        orderTypeLabel={ORDER_TYPE_LABEL[kot.orderType] || kot.orderType}
        takenBy={cashier}
        onToggleDish={toggleDish}
        onStart={(k) => updateStatus(k.id, 'PREPARING')}
        onAllReady={markAllReady}
        onServe={(k) => updateStatus(k.id, 'SERVED')}
        captainHandlesService={captainHandlesService}
        onRecall={recallTicket}
        onDismiss={dismissCancelled}
        showDetails={display.showTicketDetails}
        showStation={selectedStation === 'ALL' && kitchenStations.length > 1}
        priority={db.orders.find(o => o.id === kot.orderId)?.kitchenPriority || 'NORMAL'}
        onPriority={changePriority}
        onReprint={reprintKot}
        onActivity={kot=>setActivityOrderId(kot.orderId)}
      />
    );
  };
  const isNew = (k: KOTRecord) => k.status === 'PENDING' || k.status === 'ACCEPTED';
  const flow = [
    { id: 'NEW', title: staffText('New'), hint: staffText('Tap Start Cooking'), empty: staffText('No new orders'), kots: filteredKots.filter(isNew) },
    { id: 'COOKING', title: staffText('Cooking'), hint: staffText('Tap each dish when it is done'), empty: staffText('Nothing cooking'), kots: filteredKots.filter((k) => !isNew(k) && k.status !== 'READY') },
    { id: 'READY', title: staffText('Ready'), hint: captainHandlesService ? staffText('Captain serves tables, you hand over parcels') : staffText('Serve or hand over, then tap the button'), empty: staffText('Nothing ready yet'), kots: filteredKots.filter((k) => k.status === 'READY') }
  ];

  return (
    <JAMANVAARStartup appName="Kitchen Display (KDS)" appType="KDS" subtitle="Kitchen Production & Expediter System">
      <div data-jv-workspace="kds" className="h-dvh bg-jaman-cream text-jaman-navy flex flex-col select-none font-sans overflow-hidden">
      <h1 className="sr-only">Kitchen display: tickets</h1>
        {/* CONNECTION BAR: shown only when this screen has stopped hearing from the server */}
        {conn.level !== 'ok' && (
          <div
            role="alert"
            data-testid="kds-connection-bar"
            className={`shrink-0 px-3 sm:px-6 py-2 text-xs sm:text-sm font-black flex items-center justify-between gap-3 ${conn.level === 'lost' ? 'bg-rose-600 text-white' : 'bg-amber-400 text-amber-950'}`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <WifiOff className="w-4 h-4 shrink-0" />
              <span className="min-w-0">
                {conn.level === 'lost' ? 'Connection lost: new orders may be delayed. Reconnecting…' : 'Slow connection: orders may arrive late.'}
                {conn.ageSec !== null && <span className="opacity-90 font-bold"> Last update {conn.ageSec}s ago.</span>}
              </span>
            </span>
            <button type="button" onClick={retryNow} className="shrink-0 px-3 py-1.5 rounded-xl bg-white/20 hover:bg-white/30 font-black text-xs cursor-pointer">
              Retry now
            </button>
          </div>
        )}

        <JamanAiAssistantModal isOpen={assistantOpen} onClose={() => setAssistantOpen(false)} app="KDS" userRole="CHEF" posContext="KOT" onPerformAction={() => { setStatusFilter("ALL"); setTicketSearch(""); }} onQueryExecuted={(intent, _query, ms) => void reportAiQueryNow(intent, ms ?? 0)} />

        <KdsSettingsDrawer
          isOpen={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          stationName={stationName}
          onSwitchStation={() => { setSettingsOpen(false); handleKdsLogout(); }}
          display={display}
          onUpdateDisplay={updateDisplay}
          displayError={displayError}
          captainHandlesService={captainHandlesService}
        />

        {/* One slim bar: status tabs, search, all-day totals, connection and settings. Everything else lives in Settings. */}
        <header className="bg-white border-b border-jaman-border px-3 sm:px-4 py-2 flex flex-wrap items-center gap-2 shrink-0 z-10">
          <div className="shrink-0">
            <img src={JAMANVAAR_LOGOS.horizontal} alt="JAMANVAAR" className="h-7 sm:h-9 w-auto" />
          </div>

          <div className="flex items-center gap-1 overflow-x-auto max-w-full bg-jaman-cream border border-jaman-border rounded-xl p-1" role="tablist">
            {tabs.map((tab) => {
              const isSelected = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setStatusFilter(tab.id as any)}
                  className={`min-h-[44px] px-3 rounded-lg text-sm font-bold flex items-center gap-2 shrink-0 cursor-pointer transition-colors ${
                    isSelected ? 'bg-jaman-navy text-white' : 'text-slate-600 hover:bg-white hover:text-jaman-navy'
                  }`}
                >
                  <span className="sm:hidden">{tab.short}</span>
                  <span className="hidden sm:inline-block lowercase first-letter:uppercase">{staffText(tab.label)}</span>
                  <span className={`min-w-[1.5rem] px-1.5 rounded-md text-xs font-mono font-bold text-center ${isSelected ? 'bg-white/20 text-white' : 'bg-white border border-jaman-border text-slate-600'}`}>{tab.count}</span>
                </button>
              );
            })}
          </div>

          <div className="relative order-last w-full lg:order-none lg:w-auto lg:flex-1 lg:max-w-xs">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
            <input aria-label="Search kitchen tickets" value={ticketSearch} onChange={e => setTicketSearch(e.target.value)} placeholder="Search token, table or dish" className="w-full min-h-[44px] pl-9 pr-10 rounded-xl border border-jaman-border text-sm bg-white focus:border-jaman-saffron focus:outline-none" />
            {ticketSearch && <button aria-label="Clear ticket search" onClick={() => setTicketSearch('')} className="absolute right-0 top-0 min-h-[44px] w-10 flex justify-center items-center"><X className="w-4 h-4" /></button>}
          </div>
          {ticketSearch && <span className="text-xs text-slate-500" role="status">{statusFilter === 'EXPO' ? expoBoard.length + ' orders' : filteredKots.length + ' tickets'} found</span>}

          <div className="ml-auto flex items-center gap-2 shrink-0">
            {toCook.length > 0 && (
              <button type="button" onClick={() => setAllDayOpen(true)} className="min-h-[44px] px-3 rounded-xl border border-jaman-border text-sm font-bold bg-white text-jaman-navy hover:bg-jaman-cream flex items-center gap-1.5 cursor-pointer">
                <ClipboardList className="w-4 h-4" /> <span className="hidden md:inline">All day</span> ({toCook.reduce((sum, d) => sum + d.qty, 0)})
              </button>
            )}
            <div
              data-testid="kds-live-pill"
              data-level={conn.level}
              className={`min-h-[44px] px-3 rounded-xl text-xs font-bold flex items-center gap-2 border ${
                conn.level === 'ok' ? 'bg-white border-jaman-border text-jaman-navy' : conn.level === 'slow' ? 'bg-amber-50 border-amber-300 text-amber-900' : 'bg-rose-50 border-rose-300 text-rose-800'
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${conn.level === 'ok' ? 'bg-emerald-500' : conn.level === 'slow' ? 'bg-amber-500' : 'bg-rose-500'}`} />
              <span className="hidden xl:inline">{conn.level === 'ok' ? 'Live' : conn.level === 'slow' ? 'Slow' : 'Offline'}</span>
              {display.showClock && <span className="hidden md:inline font-mono">{currentTime}</span>}
            </div>
            {ai.showButton(db.restaurant?.showJamanAI !== false) && (
              <button type="button" aria-label="Open JAMAN AI Kitchen Intelligence" title="JAMAN AI" onClick={() => setAssistantOpen(true)} className="min-h-11 min-w-11 rounded-xl border border-jaman-border flex items-center justify-center text-jaman-saffronText bg-white hover:bg-jaman-cream cursor-pointer">
                <Sparkles className="w-5 h-5" />
              </button>
            )}
            <button
              type="button"
              aria-label="Kitchen display settings"
              onClick={() => setSettingsOpen(true)}
              className="min-h-11 min-w-11 rounded-xl border border-jaman-border flex items-center justify-center text-jaman-navy bg-white hover:bg-jaman-cream cursor-pointer"
            >
              <Settings className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* Station choice only matters when there is more than one station. */}
        {kitchenStations.length > 1 && (
          <nav aria-label="Kitchen station" className="bg-white border-b border-jaman-border px-3 sm:px-4 py-1.5 shrink-0 flex items-center gap-1.5 overflow-x-auto">
            {stationChoices.map((st) => (
              <button
                key={st.id}
                aria-label={`Kitchen station ${st.label}`}
                type="button"
                onClick={() => setSelectedStation(st.id)}
                className={`px-3 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer shrink-0 border ${
                  selectedStation === st.id || KitchenStationRepository.resolve(selectedStation)?.id === st.id ? 'bg-jaman-navy text-white border-jaman-navy' : 'text-slate-600 border-jaman-border hover:bg-jaman-cream'
                }`}
              >
                {st.label}
              </button>
            ))}
          </nav>
        )}

        <KdsAllDayPanel isOpen={allDayOpen} onClose={() => setAllDayOpen(false)} dishes={toCook} stationName={stationName} />
        {display.showToCook && (statusFilter === 'ALL' || statusFilter === 'PREPARING') && toCook.length > 0 && (
          <div className="bg-white border-b border-jaman-border px-3 sm:px-4 py-1.5 shrink-0 flex items-center gap-2 overflow-x-auto" aria-label="Dishes still to cook" data-testid="kds-to-cook">
            {toCook.map((d) => (
              <span key={d.name} className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1 text-xs font-bold text-amber-900">
                <span className="font-mono text-sm">{d.qty}×</span>
                {d.name}
              </span>
            ))}
          </div>
        )}

        {/* TICKETS */}
        <main data-testid="kds-board" className="kds-board flex-1 p-2 overflow-y-auto min-h-0 min-w-0">
          <div className={`kds-grid kds-density-${display.density} gap-2 mx-auto items-start`} style={{'--kds-min-card-width':display.density === 'compact' ? '200px' : display.density === 'tv' ? '400px' : '232px'} as React.CSSProperties}>
            {statusFilter === 'EXPO' && <KdsExpoBoard orders={expoBoard} orderTypeLabel={(t) => ORDER_TYPE_LABEL[t] || t} onServeOrder={serveOrder} captainHandlesService={captainHandlesService} />}

            {statusFilter !== 'EXPO' && statusFilter !== 'ALL' && filteredKots.map(renderTicket)}

            {/* Active view: the kitchen's flow, left to right. A ticket moves along when its button is tapped. */}
            {statusFilter === 'ALL' && !(ticketSearch && filteredKots.length === 0) && (
              <div className="col-span-full flex flex-col md:flex-row gap-2 items-start">
                {flow.filter((col) => col.id !== 'NEW' || col.kots.length > 0).map((col, index) => (
                  <section key={col.id} aria-label={col.title} className="w-full min-w-0 md:basis-0" style={{ flexGrow: col.kots.length > 1 ? 2 : 1 }}>
                    <h2 className="flex items-center gap-2 pb-1.5 mb-1.5 border-b-2 border-jaman-navy/20">
                      <span className="w-6 h-6 shrink-0 rounded-full bg-jaman-navy text-white text-xs font-bold flex items-center justify-center" aria-hidden="true">{index + 1}</span>
                      <span className="text-base font-black">{col.title}</span>
                      <span className="text-sm font-bold text-slate-500">{col.kots.length}</span>
                      <span className="ml-auto text-xs font-semibold text-slate-500 text-right">{col.hint}</span>
                    </h2>
                    <div className="grid gap-2 items-start" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, var(--kds-min-card-width, 232px)), 1fr))' }}>
                      {col.kots.map(renderTicket)}
                      {col.kots.length === 0 && <p className="col-span-full rounded-lg border border-dashed border-jaman-border py-6 text-center text-sm text-slate-500">{col.empty}</p>}
                    </div>
                  </section>
                ))}
              </div>
            )}

            <Modal isOpen={!!activityOrderId} onClose={()=>setActivityOrderId(null)} title="Order history">{db.orders.find(o=>o.id===activityOrderId) ? <OrderActivityView order={db.orders.find(o=>o.id===activityOrderId)!} loadActivity={loadOrderActivity}/> : <p>Order details have not arrived on this screen yet. Refresh sync and try again.</p>}</Modal>
            {statusFilter !== 'EXPO' && (statusFilter !== 'ALL' || ticketSearch) && filteredKots.length === 0 && (
              <div className="col-span-full">
                <EmptyState
                  icon={<ChefHat className="w-8 h-8" />}
                  title={ticketSearch ? 'No matching tickets' : statusFilter === 'SERVED' ? 'Nothing served yet' : 'All clear'}
                  description={ticketSearch ? 'Try a token, table or dish name.' : statusFilter === 'SERVED' ? 'Served tickets can be brought back from here.' : 'New orders appear here on their own.'}
                />
              </div>
            )}
          </div>
        </main>

        {/* UNDO / NOTICE */}
        {undo && (
          <div role="status" data-testid="kds-undo" className="shrink-0 bg-jaman-navy text-white px-4 py-2 flex items-center justify-center gap-3 text-sm font-bold">
            <span className="min-w-0 break-words">{undo.text}</span>
            {undo.run && (
              <button type="button" onClick={() => { undo.run?.(); setUndo(null); }} className="shrink-0 px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 font-black text-xs uppercase cursor-pointer">
                Undo
              </button>
            )}
            <button type="button" onClick={() => setUndo(null)} aria-label="Dismiss" className="shrink-0 text-white/70 hover:text-white cursor-pointer">×</button>
          </div>
        )}

        {/* Real-time Push Notifications for Kitchen Staff */}
        <NotificationToastContainer role="KDS" />
      </div>
    </JAMANVAARStartup>
  );
};

export default App;
