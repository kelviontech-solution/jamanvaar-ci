import { RestaurantSetupFlow, type LaunchStatus } from './RestaurantSetupFlow';
import { OwnerHandover } from './OwnerHandover';
import { BranchAccessWorkspace } from '../Branches/BranchAccessWorkspace';
import { RESTAURANT_ADMIN_URL, KIOSK_ADMIN_URL } from '../../lib/appUrls';
import { RefreshButton } from '../../components/RefreshButton';
import { CopyButton } from '../../components/CopyButton';
import { DataBackup } from './DataBackup';
import { RestaurantSalesPanel } from './RestaurantSalesPanel';
import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type {
  AuditLogPage,
  RestaurantDetail,
  Invoice,
  RestaurantDiagnostics,
  Plan,
  Backup,
  RestaurantReport,
  PlatformPayment,
  PlatformPaymentPage
} from '../../api/types';
import { ENTITLEMENT_LABELS, type EntitlementKey } from '../../api/types';
import { describeDevice, seatUsage, type SeatPreview } from './deviceSeats';
import { APP_CODES, APP_CODE_LABELS, type AppCode, type ApplicationEntitlement, type FeatureCatalog, type RestaurantModulePricing } from '../../api/types';
import {
  Badge,
  Button,
  Card,
  ConfirmModal,
  EmptyState,
  FilterTabs,
  Modal,
  SkeletonCard,
  SkeletonTable,
  statusTone
} from '../../components/ui';
import { formatAuditEvent } from '../../lib/auditFormatter';
import { relativeTime } from '../../lib/relativeTime';
import { exportRowsToCsv } from '../../lib/csvExport';
import { formatIndianPhone } from '../../lib/formatPhone';
import '../../components/shared.css';
import './restaurants.css';
import { parseMenuCsv, type MenuCsvEntity } from '../../lib/menuCsv';
import { EditRestaurantModal } from './EditRestaurantModal';
import { CreateBranchModal } from '../Branches/CreateBranchModal';
import { GenerateActivationKeyModal } from '../ActivationKeys/GenerateActivationKeyModal';
import { AssignSubscriptionModal } from '../Subscriptions/AssignSubscriptionModal';
import { ChangePlanModal } from '../Subscriptions/ChangePlanModal';
import { ExtendSubscriptionModal } from '../Subscriptions/ExtendSubscriptionModal';
import { LicenseCertificatePanel } from './LicenseCertificatePanel';
import { useAuth } from '../../auth/AuthContext';
import type { Area } from '../../auth/access';
import {
  Store,
  Users,
  Building2,
  Repeat,
  Package,
  ShieldCheck,
  Laptop2,
  Receipt,
  FileText,
  LifeBuoy,
  CheckCircle2,
  AlertTriangle,
  Send,
  Plus,
  RefreshCw,
  UserRound,
  Mail,
  Phone,
  KeyRound,
  Copy,
  Database,
  BarChart3,
  Lock,
  Unlock,
  Download,
  Eye,
  Check,
  ShieldAlert,
  Activity,
  HardDrive,
  Grid3x3,
  Power,
  PowerOff,
  Wallet,
  Upload,
  Utensils
} from 'lucide-react';
import { planBilled, planFee } from '../../utils/planFee';

/** A kiosk/POS Staff Mode PIN holder (STAFF_USER) -- never the hash, just who exists. */
interface StaffUser {
  id: string;
  fullName: string;
  roleId: string | null;
  isActive: boolean;
  updatedAt: string;
}

/** Mirrors entity-authority.ts's TERMINAL_ROLES ids on the cloud/api side. */
const STAFF_ROLE_LABELS: Record<string, string> = {
  'role-super-admin': 'Super Admin',
  'role-manager': 'Manager',
  'role-cashier': 'Cashier',
  'role-captain': 'Captain',
  'role-chef': 'Chef'
};

/** Mirrors the Device.type enum — plain names for the Support & Diagnostics fleet breakdown. */
const DEVICE_TYPE_LABELS: Record<string, string> = {
  POS: 'POS Terminal',
  POS_ADMIN: 'POS Admin',
  KDS: 'Kitchen Display',
  KIOSK: 'Self-Order Kiosk',
  KIOSK_ADMIN: 'Kiosk Admin',
  CAPTAIN: 'Captain App'
};

/** formatAuditEvent's badgeTone values don't line up 1:1 with the typed Badge component's
 *  BadgeTone (it has no 'info'/'danger'), so the Support & Diagnostics timeline dot is colored
 *  directly instead of going through <Badge>. */
const AUDIT_DOT_COLORS: Record<string, string> = {
  success: '#10b981',
  warning: '#f59e0b',
  danger: '#ef4444',
  info: 'var(--jv-accent)',
  gold: 'var(--jv-gold)',
  neutral: 'var(--jv-text-light)'
};

type Tab =
  | 'overview'
  | 'handover'
  | 'branch-access'
  | 'owner'
  | 'branches'
  | 'subscription'
  | 'applications'
  | 'plan'
  | 'entitlements'
  | 'devices'
  | 'billing'
  | 'payments'
  | 'reports'
  | 'activity'
  | 'support'
  | 'backups'
  | 'menu';

const TABS: Array<{ key: Tab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'overview', label: 'Overview', icon: Store },
  { key: 'owner', label: 'Owner & Users', icon: Users },
  { key: 'handover', label: 'Owner handover', icon: CheckCircle2 },
  { key: 'branch-access', label: 'Branch access', icon: Building2 },
  { key: 'branches', label: 'Branches', icon: Building2 },
  { key: 'subscription', label: 'Subscription', icon: Repeat },
  // Previously the only place any application appeared was as a static,
  // read-only pill on the Feature Entitlements tab (and only if the plan's
  // JSON happened to have a matching boolean — Kiosk/Kiosk Admin never did).
  // This is the real per-application enable/disable + device-count tab.
  { key: 'applications', label: 'Products & access', icon: Grid3x3 },
  { key: 'plan', label: 'Plan Quotas', icon: Package },
  { key: 'entitlements', label: 'Feature Entitlements', icon: ShieldCheck },
  { key: 'devices', label: 'Devices & Keys', icon: Laptop2 },
  { key: 'billing', label: 'Billing & Invoices', icon: Receipt },
  { key: 'payments', label: 'Payments', icon: Wallet },
  { key: 'activity', label: 'Audit Logs', icon: FileText },
  { key: 'support', label: 'Support & Diagnostics', icon: LifeBuoy },
  { key: 'backups', label: 'Data Backup', icon: Database },
  { key: 'reports', label: 'Sales & Analytics', icon: BarChart3 },
  { key: 'menu', label: 'Menu', icon: Utensils }
];

// B2-052 item 3: a tab not listed here is core restaurant info (overview/owner/branches)
// and stays visible to anyone who can open this page at all. A tab listed here is hidden
// entirely — not just its content refused — from a role that can't even read that area,
// so e.g. Finance never sees "Devices & Keys" or "Backup & Recovery" in the tab bar.
const TAB_AREA: Partial<Record<Tab, Area>> = {
  subscription: 'subscriptions',
  applications: 'ops',
  plan: 'subscriptions',
  entitlements: 'subscriptions',
  devices: 'devices',
  billing: 'billing',
  payments: 'billing',
  reports: 'reports',
  activity: 'audit',
  support: 'support',
  backups: 'ops',
  menu: 'catalog'
};

export function formatDeviceTypeLabel(type: string): string {
  switch (type) {
    case 'ANY':
    case 'POS_ADMIN':
      return 'RESTAURANT ADMIN CONSOLE';
    case 'POS':
      return 'BILLING COUNTER POS';
    case 'CAPTAIN':
      return 'CAPTAIN ORDER TABLET';
    case 'KDS':
      return 'KITCHEN DISPLAY (KDS)';
    case 'KIOSK':
      return 'SELF-ORDER KIOSK';
    case 'KIOSK_ADMIN':
      return 'KIOSK ADMIN CONSOLE';
    default:
      return `${type} TERMINAL`;
  }
}

// Page-local, not added to the shared statusTone() in components/ui.tsx —
// that function's SUCCESS-shaped strings only recognize 'PAID'/'VERIFIED'
// as success-like, and widening it would silently change badge colors on
// every other page that already calls it.
// security-audit: a payment stuck CREATED/PENDING/AUTHORIZED (the customer abandoned checkout, or
// the webhook never arrived) stayed indistinguishable from one genuinely still in progress,
// forever -- nothing here changes its stored status (that's a real payment/order-state change,
// left for a deliberate decision elsewhere); this only flags it so it's visible as needing a look.
const STALE_PENDING_AFTER_MS = 24 * 60 * 60 * 1000;
function isStalePending(p: PlatformPayment): boolean {
  return ['CREATED', 'PENDING', 'AUTHORIZED'].includes(p.status) && Date.now() - new Date(p.createdAt).getTime() > STALE_PENDING_AFTER_MS;
}

function paymentStatusTone(status: PlatformPayment['status']): 'success' | 'warning' | 'error' | 'neutral' {
  switch (status) {
    case 'SUCCESS':
      return 'success';
    case 'FAILED':
    case 'USER_DROPPED':
    case 'CANCELLED':
      return 'error';
    case 'PENDING':
    case 'CREATED':
    case 'AUTHORIZED':
    case 'REFUND_PENDING':
    case 'PARTIALLY_REFUNDED':
      return 'warning';
    case 'REFUNDED':
    default:
      return 'neutral';
  }
}

export function RestaurantDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <RestaurantWorkspace key={id} />;
}

function RestaurantWorkspace() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { can } = useAuth();
  // B2-052 item 2: these gate every write-triggering button on this page (disabled, not
  // hidden — the label still explains what the action is, same as the rest of this app's
  // read-only banners). The server already refuses the request either way; this stops a
  // Read-Only/Support/Ops user from ever seeing the confirmation dialog open in the first place.
  const canWriteRestaurants = can('restaurants', 'write');
  const canWriteDevices = can('devices', 'write');
  const canWriteOps = can('ops', 'write');
  const canWriteCatalog = can('catalog', 'write');
  const canWriteSubscriptions = can('subscriptions', 'write');
  // security-audit: an activation code is masked in this page's two key lists until the operator
  // deliberately reveals it; reveal and copy are each logged (see ActivationKeysListPage, which
  // has the same pattern).
  const [revealedKeyIds, setRevealedKeyIds] = useState<Set<string>>(new Set());
  const logKeyCodeAccess = (ids: string[], action: 'REVEALED' | 'COPIED') => {
    if (ids.length === 0) return;
    api.post('/api/v1/activation-keys/code-access-log', { ids, action }).catch(() => {});
  };
  const revealKeyCode = (id: string) => {
    logKeyCodeAccess([id], 'REVEALED');
    setRevealedKeyIds((prev) => new Set(prev).add(id));
  };
  const [restaurant, setRestaurant] = useState<RestaurantDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // B2-052 item 3: hide a tab entirely once its area is unreadable for this role.
  const visibleTabs = TABS.filter((t) => {
    const area = TAB_AREA[t.key];
    return !area || can(area, 'read');
  });
  // The open tab lives in the URL (?tab=backups), so a notification or a shared link lands on the exact section.
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const tab: Tab = visibleTabs.some((t) => t.key === requestedTab) ? (requestedTab as Tab) : 'overview';
  const setTab = useCallback(
    (next: Tab) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          if (next === 'overview') params.delete('tab');
          else params.set('tab', next);
          return params;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );
  const [workflowRevision,setWorkflowRevision]=useState(0);
  const [launchStatus,setLaunchStatus] = useState<LaunchStatus>();
  const requestedBranch=searchParams.get('branchId');
  const selectedBranch=requestedBranch ? restaurant?.branches.find(b=>b.id===requestedBranch && b.status==='ACTIVE') : restaurant?.branches.find(b=>b.status==='ACTIVE');
  const branchId=selectedBranch?.id ?? '';
  useEffect(()=>{if(branchId && requestedBranch!==branchId)setSearchParams(prev=>{const params=new URLSearchParams(prev);params.set('branchId',branchId);return params;},{replace:true});},[branchId,requestedBranch,setSearchParams]);
  const accessTabs:Tab[]=['applications','subscription','plan','entitlements','branch-access'];
  const accessActive=accessTabs.includes(tab);
  const accessEntry=visibleTabs.find(t=>accessTabs.includes(t.key));
  const openSetup=useCallback((next:Tab,ownerTask?:string)=>setSearchParams(prev=>{const params=new URLSearchParams(prev);params.set('tab',next);if(ownerTask)params.set('ownerTask',ownerTask);else params.delete('ownerTask');return params;}),[setSearchParams]);
  const [modal, setModal] = useState<'edit' | 'branch' | 'activation' | 'subscription' | 'extend' | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Secondary tab data
  const [activity, setActivity] = useState<AuditLogPage | null>(null);
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [payments, setPayments] = useState<PlatformPaymentPage | null>(null);
  const [paymentsStatusFilter, setPaymentsStatusFilter] = useState<PlatformPayment['status'] | 'ALL'>('ALL');
  const [paymentsPage, setPaymentsPage] = useState(1);
  const [expandedPaymentId, setExpandedPaymentId] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<RestaurantDiagnostics | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const refreshDiagnostics = () => {
    setDiagnosticsLoading(true);
    setDiagnosticsError(null);
    api
      .get<RestaurantDiagnostics>(`/api/v1/support/diagnostics/${id}`)
      .then(setDiagnostics)
      .catch((err) => setDiagnosticsError(err instanceof ApiError ? err.message : 'Failed to load diagnostics'))
      .finally(() => setDiagnosticsLoading(false));
  };
  const [backups, setBackups] = useState<Backup[] | null>(null);
  // B2-052: a 403 (Finance has no Backup & Recovery access) was silently swallowed into an empty
  // array, rendering as "Backup history (0) ... No backups recorded" - a
  // refusal that looks exactly like a restaurant that genuinely has zero backups, for a role that
  // is allowed to see this page but not this data. Same honest-error pattern already used for
  // Support & Diagnostics (`diagnosticsError` above) - the actual server message, not a fake zero.
  const [backupsError, setBackupsError] = useState<string | null>(null);
  const [reportsData, setReportsData] = useState<RestaurantReport | null>(null);
  const [reportsLoading, setReportsLoading] = useState(false);
  const [appEntitlements, setAppEntitlements] = useState<ApplicationEntitlement[] | null>(null);
  // Seat use per product, as the server's activation gate counts it. Null while loading; a missing entry means it could not be read.
  const [seatPreviews, setSeatPreviews] = useState<SeatPreview[] | null>(null);
  const [modulesPricing, setModulesPricing] = useState<RestaurantModulePricing | null>(null);
  const [savingAppCode, setSavingAppCode] = useState<AppCode | null>(null);
  const [impactPrompt, setImpactPrompt] = useState<{ appCode: AppCode; message: string } | null>(null);
  const [featureCatalog, setFeatureCatalog] = useState<FeatureCatalog | null>(null);

  // Kiosk/POS Staff Mode PIN state -- STAFF_USER records (local-first, 4-digit PIN), a different
  // system from restaurant.users above (cloud login accounts with email+password).
  const [staffUsers, setStaffUsers] = useState<StaffUser[] | null>(null);
  const [resettingStaffPinFor, setResettingStaffPinFor] = useState<string | null>(null);
  const [staffPinResetResult, setStaffPinResetResult] = useState<{ staffName: string; issuedPin: string; emailSent: boolean; ownerEmail: string | null } | null>(null);

  // Password reset modal state
  const [resetPasswordUser, setResetPasswordUser] = useState<{ id: string; name: string; email: string } | null>(null);
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [resetPasswordReason, setResetPasswordReason] = useState('');
  const [resettingPassword, setResettingPassword] = useState(false);
  const [resetPasswordError, setResetPasswordError] = useState<string | null>(null);

  // Backup & Recovery state
  const [triggeringBackup, setTriggeringBackup] = useState(false);
  const [verifyingBackupId, setVerifyingBackupId] = useState<string | null>(null);
  const [restoringBackupId, setRestoringBackupId] = useState<string | null>(null);
  const [restorePreview, setRestorePreview] = useState<any | null>(null);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);

  // Menu tab state (BUG-014/015)
  const [menu, setMenu] = useState<{ categories: Array<{ externalId: string; payload: any }>; items: Array<{ externalId: string; payload: any }>; selfUploadEnabled: boolean } | null>(null);
  const [menuLoading, setMenuLoading] = useState(false);
  const [menuImporting, setMenuImporting] = useState(false);
  const [menuPermissionSaving, setMenuPermissionSaving] = useState(false);
  const menuCsvInputRef = React.useRef<HTMLInputElement>(null);

  const loadMenu = useCallback(() => {
    if (!id) return;
    setMenuLoading(true);
    api
      .get<typeof menu>(`/api/v1/restaurants/${id}/menu`)
      .then(setMenu)
      .catch(() => showToast('Failed to load the menu'))
      .finally(() => setMenuLoading(false));
  }, [id]);

  const handleMenuCsvFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !id) return;
    file.text().then((text) => {
      const parsed = parseMenuCsv(text);
      if (parsed.categories.length === 0 && parsed.items.length === 0) {
        const firstErrors = parsed.errors.slice(0, 3).map((er) => 'Row ' + er.row + ': ' + er.message).join(' | ');
        showToast('Nothing valid to import.' + (firstErrors ? ' ' + firstErrors : ''));
        return;
      }
      setMenuImporting(true);
      api
        .post<{ categoriesImported: number; itemsImported: number }>(`/api/v1/restaurants/${id}/menu/import`, {
          categories: parsed.categories as MenuCsvEntity[],
          items: parsed.items as MenuCsvEntity[]
        })
        .then((res) => {
          const errNote = parsed.errors.length > 0 ? (' ' + parsed.errors.length + ' row(s) were skipped.') : '';
          showToast('Imported ' + res.itemsImported + ' dish(es) into ' + res.categoriesImported + ' categor' + (res.categoriesImported === 1 ? 'y' : 'ies') + '.' + errNote);
          loadMenu();
        })
        .catch((err) => showToast(err instanceof ApiError ? err.message : 'Menu import failed'))
        .finally(() => setMenuImporting(false));
    });
  };

  const handleDownloadMenuCsvTemplate = () => {
    const rows = [
      'Category,Item Name,SKU,Price,Dietary Type,Spice Level,Description,Image URL',
      '"Starters","Veg Spring Roll","STR-001",180,VEG,MEDIUM,"Crispy vegetable rolls",""'
    ];
    const csvText = rows.join(String.fromCharCode(10));
    const blob = new Blob([csvText], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'jamanvaar-menu-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleToggleMenuPermission = () => {
    if (!id || !menu) return;
    const next = !menu.selfUploadEnabled;
    setMenuPermissionSaving(true);
    api
      .patch<{ selfUploadEnabled: boolean }>(`/api/v1/restaurants/${id}/menu/permission`, { enabled: next })
      .then((res) => {
        setMenu((m) => (m ? { ...m, selfUploadEnabled: res.selfUploadEnabled } : m));
        showToast(res.selfUploadEnabled ? 'Restaurant Admin can upload their own menu again.' : 'Restaurant Admin can no longer upload their own menu.');
      })
      .catch(() => showToast('Failed to change the permission'))
      .finally(() => setMenuPermissionSaving(false));
  };

  // Audit log details modal
  const [selectedLog, setSelectedLog] = useState<any | null>(null);

  // Confirm Modal state for actions
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    message: React.ReactNode;
    tone?: 'danger' | 'primary';
    confirmLabel?: string;
    action: () => Promise<void>;
  } | null>(null);
  const [actionPending, setActionPending] = useState(false);
  // security-audit medium: Suspend used a generic "Confirm" button and had no reason field at
  // all -- weak for an action that immediately blocks every terminal login, backup and order sync
  // across every branch. ConfirmModal's message accepts any ReactNode, so the reason input is
  // embedded directly in it rather than changing the shared dialog component for every caller.
  const [suspendReason, setSuspendReason] = useState('');

  // Impersonate Owner: reason, pending state and the minted token (security-audit, see
  // handleImpersonateOwner above for why this is a dedicated reason-prompting modal plus a
  // readonly token panel, not a one-click window.open).
  const [impersonateModalOpen, setImpersonateModalOpen] = useState(false);
  const [impersonateReason, setImpersonateReason] = useState('');
  const [impersonating, setImpersonating] = useState(false);

  // Delete restaurant: a dedicated reason-prompting modal, same shape as impersonate above --
  // this is a soft delete (sets deletedAt; nothing is destroyed, see RestaurantsService.softDelete)
  // but it immediately hides the restaurant from every normal screen, so it still deserves its
  // own confirmation with a recorded reason, not the one-line suspend/reactivate confirm.
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [impersonationResult, setImpersonationResult] = useState<{
    accessToken: string;
    expiresAt: string;
    restaurantName: string;
    ownerEmail: string;
    ownerName: string;
  } | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const load = useCallback(() => {
    if (!id) return;
    setLoading(true);
    api
      .get<RestaurantDetail>(`/api/v1/restaurants/${id}`)
      .then((res) => {
        setRestaurant(res);setWorkflowRevision(n=>n+1);
        setError(null);
        // Invalidate the cached application list — a plan change resyncs
        // ApplicationEntitlement rows server-side (see subscriptions.service.ts
        // changePlan), so a stale cached read here would show the old set.
        setAppEntitlements(null);
        setModulesPricing(null);
      })
      .catch((err) =>
        setError(err instanceof ApiError && err.status === 404 ? 'Restaurant not found' : 'Failed to load restaurant')
      )
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(load, [load]);

  useEffect(() => {
    if (!id || tab !== 'plan') return;
    let active = true;
    setSeatPreviews(null);
    const codes = ['POS', 'POS_ADMIN', 'CAPTAIN', 'KDS', 'KIOSK', 'KIOSK_ADMIN'] as const;
    void Promise.all(codes.map((appCode) =>
      api.get<SeatPreview>(`/api/v1/activation-keys/quota-preview?restaurantId=${encodeURIComponent(id)}&appCode=${appCode}`).catch(() => ({ appCode, unknown: true as const }))
    )).then((rows) => { if (active) setSeatPreviews(rows as SeatPreview[]); });
    return () => { active = false; };
  }, [id, tab, restaurant]);

  // Lazy load tab data
  useEffect(() => {
    if (!id) return;
    if (tab === 'activity' && !activity) {
      api.get<AuditLogPage>(`/api/v1/audit-logs?restaurantId=${id}&limit=50`).then(setActivity).catch(() => {});
    }
    if (tab === 'billing' && !invoices) {
      api.get<Invoice[]>(`/api/v1/invoices?restaurantId=${id}`).then(setInvoices).catch(() => {});
    }
    if (tab === 'payments') {
      const params = new URLSearchParams({ restaurantId: id, page: String(paymentsPage), limit: '25' });
      if (paymentsStatusFilter !== 'ALL') params.set('status', paymentsStatusFilter);
      api
        .get<PlatformPaymentPage>(`/api/v1/payments?${params.toString()}`)
        .then(setPayments)
        .catch(() => setPayments({ rows: [], total: 0, page: 1, limit: 25 }));
    }
    if (tab === 'support' && !diagnostics) {
      refreshDiagnostics();
    }
    if (tab === 'backups' && !backups) {
      api.get<Backup[]>(`/api/v1/restaurants/${id}/backups`)
        .then((res) => { setBackups(res); setBackupsError(null); })
        .catch((err) => { setBackups([]); setBackupsError(err instanceof ApiError ? err.message : 'Failed to load backups'); });
    }
    if (tab === 'reports' && !reportsData) {
      setReportsLoading(true);
      api
        .get<RestaurantReport>(`/api/v1/platform/reports/restaurants/${id}`)
        .then(setReportsData)
        .catch(() => {})
        .finally(() => setReportsLoading(false));
    }
    if (tab === 'applications' && !appEntitlements) {
      api
        .get<ApplicationEntitlement[]>(`/api/v1/restaurants/${id}/applications`)
        .then(setAppEntitlements)
        .catch(() => setAppEntitlements([]));
    }
    if (tab === 'applications' && !featureCatalog) {
      // Degrades gracefully: if this call fails, category/description/source badges are just
      // omitted — the enable/disable toggles below read from appEntitlements alone and keep working.
      api.get<FeatureCatalog>('/api/v1/application-entitlements/catalog').then(setFeatureCatalog).catch(() => {});
    }
    if (tab === 'applications' && !modulesPricing) {
      // Read-only, informational: what the catalog says this restaurant's current applications
      // add up to, at today's prices. Never drives real billing (InvoicesService still bills off
      // Subscription/Plan) — degrades to nothing shown if it fails.
      api.get<RestaurantModulePricing>(`/api/v1/product-modules/restaurants/${id}/pricing`).then(setModulesPricing).catch(() => {});
    }
    if (tab === 'menu' && !menu) {
      loadMenu();
    }
    if (tab === 'owner' && !staffUsers) {
      api.get<StaffUser[]>(`/api/v1/restaurants/${id}/staff`).then(setStaffUsers).catch(() => setStaffUsers([]));
    }
  }, [tab, id, activity, invoices, diagnostics, backups, reportsData, appEntitlements, featureCatalog, modulesPricing, menu, loadMenu, paymentsStatusFilter, paymentsPage, staffUsers]);

  async function executeConfirmedAction() {
    if (!confirmAction) return;
    setActionPending(true);
    try {
      await confirmAction.action();
      setConfirmAction(null);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Action failed');
    } finally {
      setActionPending(false);
    }
  }

  function handleToggleStatus() {
    if (!restaurant) return;
    const isActivating = restaurant.status === 'SUSPENDED';
    const actionVerb = isActivating ? 'reactivate' : 'suspend';
    setSuspendReason('');
    setConfirmAction({
      title: `${isActivating ? 'Reactivate' : 'Suspend'} "${restaurant.name}"?`,
      confirmLabel: isActivating ? 'Reactivate Restaurant' : 'Suspend Restaurant',
      message: isActivating ? (
        'Reactivating this restaurant will re-enable console logins, license certificates, and POS/Captain order syncing.'
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <span style={{ color: 'var(--jv-error-text)' }}>
            Suspending will immediately block all terminal logins, cloud backups, and order routing across all branches.
          </span>
          <div className="field" style={{ margin: 0 }}>
            <label>Reason *</label>
            <input
              type="text"
              autoFocus
              value={suspendReason}
              onChange={(e) => setSuspendReason(e.target.value)}
              placeholder="e.g. Non-payment past the grace period — ticket #1234"
            />
          </div>
        </div>
      ),
      tone: isActivating ? 'primary' : 'danger',
      action: async () => {
        if (!isActivating && !suspendReason.trim()) throw new Error('A reason is required to suspend this restaurant.');
        await api.patch(`/api/v1/restaurants/${restaurant.id}/${actionVerb}`, isActivating ? undefined : { reason: suspendReason.trim() });
        showToast(`Restaurant ${isActivating ? 'reactivated' : 'suspended'}`);
        load();
      }
    });
  }

  async function handleDeleteRestaurant(e: React.FormEvent) {
    e.preventDefault();
    if (!restaurant || !deleteReason.trim()) return;
    setDeleting(true);
    try {
      await api.patch(`/api/v1/restaurants/${restaurant.id}/delete`, { reason: deleteReason.trim() });
      setDeleteModalOpen(false);
      navigate('/restaurants');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to delete restaurant');
    } finally {
      setDeleting(false);
    }
  }

  // Activation key actions (BUG-128): revoke, activate again, delete - each says what will happen.
  function handleRevokeActivationKey(keyId: string, code: string, inUse = false) {
    if (!restaurant) return;
    setConfirmAction({
      title: `Revoke Activation Key "${code}"?`,
      message: inUse
        ? 'This key is in use. Revoking it also revokes the terminal that used it, and that terminal stops working. You can bring both back with "Activate again".'
        : 'This key can no longer be used to activate a terminal. You can bring it back with "Activate again", or delete it.',
      tone: 'danger',
      action: async () => {
        await api.patch(`/api/v1/activation-keys/${keyId}/revoke`);
        showToast('Activation key revoked');
        load();
      }
    });
  }

  function handleReactivateActivationKey(keyId: string, code: string, hadTerminal: boolean) {
    if (!restaurant) return;
    setConfirmAction({
      title: `Activate Key "${code}" Again?`,
      message: hadTerminal
        ? 'This key had been used by a terminal. That terminal is switched back on and signs in again, exactly as before the revoke.'
        : 'The key becomes available to activate a terminal again. If its expiry date has passed it gets 30 more days.',
      tone: 'primary',
      action: async () => {
        await api.patch(`/api/v1/activation-keys/${keyId}/reactivate`, {});
        showToast('Activation key activated again');
        load();
      }
    });
  }

  function handleDeleteActivationKey(keyId: string, code: string) {
    if (!restaurant) return;
    setConfirmAction({
      title: `Delete Activation Key "${code}"?`,
      message: 'The key is permanently removed and its code can never be redeemed. This is recorded in the audit log. It cannot be undone.',
      tone: 'danger',
      action: async () => {
        await api.delete(`/api/v1/activation-keys/${keyId}`);
        showToast('Activation key deleted');
        load();
      }
    });
  }

  /** Revoke / Activate again / Delete for one key: what is offered depends on what state the key is in. */
  function renderKeyActions(k: { id: string; status: string; code?: string | null; codeLast4?: string | null; redeemedAt?: string | null }) {
    const label = k.code ?? `•••• ${k.codeLast4 ?? ''}`;
    return (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {(k.status === 'ACTIVE' || k.status === 'REDEEMED') && (
          <Button size="sm" variant="danger" disabled={!canWriteDevices} onClick={() => handleRevokeActivationKey(k.id, label, k.status === 'REDEEMED')}>Revoke</Button>
        )}
        {k.status === 'REVOKED' && (
          <Button size="sm" variant="primary" disabled={!canWriteDevices} onClick={() => handleReactivateActivationKey(k.id, label, !!k.redeemedAt)}>Activate again</Button>
        )}
        {k.status !== 'REDEEMED' && (
          <Button size="sm" variant="ghost" disabled={!canWriteDevices} onClick={() => handleDeleteActivationKey(k.id, label)}>Delete</Button>
        )}
      </div>
    );
  }

  function handleRevokeDevice(deviceId: string, type: string) {
    if (!restaurant) return;
    const who = describeDevice(restaurant.devices.find((d) => d.id === deviceId), restaurant.branches);
    setConfirmAction({
      title: `Revoke ${type} Terminal?`,
      message: `${who}. This terminal session will be disconnected. The cashier will be logged out and cannot operate until re-activated.`,
      tone: 'danger',
      action: async () => {
        await api.delete(`/api/v1/devices/${deviceId}`);
        showToast('Device terminal revoked');
        load();
      }
    });
  }

  function handleToggleDeviceLock(deviceId: string, currentLocked: boolean) {
    if (!restaurant) return;
    const isLocking = !currentLocked;
    setConfirmAction({
      title: `${isLocking ? 'Lock' : 'Unlock'} Terminal?`,
      message: `${describeDevice(restaurant.devices.find((d) => d.id === deviceId), restaurant.branches)}. ` + (isLocking ? (
        'Remotely locks the POS/Captain display screen. Staff will see a security lock banner and cannot ring orders until unlocked.'
      ) : (
        'Clears the security lock and restores active operation on this terminal.'
      )),
      tone: isLocking ? 'danger' : 'primary',
      action: async () => {
        await api.patch(`/api/v1/devices/${deviceId}/lock`, {
          locked: isLocking,
          reason: isLocking ? 'Remote locked from Super Admin Control Center' : undefined
        });
        showToast(`Terminal ${isLocking ? 'locked' : 'unlocked'}`);
        load();
      }
    });
  }

  async function handleResetStaffPin(staff: StaffUser) {
    if (!id) return;
    setResettingStaffPinFor(staff.id);
    setStaffPinResetResult(null);
    try {
      const res = await api.post<{ issuedPin: string; staffName: string; ownerEmail: string | null; emailSent: boolean }>(
        `/api/v1/restaurants/${id}/staff/${staff.id}/reset-pin`,
        {}
      );
      setStaffPinResetResult(res);
      showToast(res.emailSent ? `New PIN issued and emailed to ${res.ownerEmail}` : 'New PIN issued — could not email it, relay it to the owner yourself');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to reset this staff PIN');
    } finally {
      setResettingStaffPinFor(null);
    }
  }

  async function handleResetPasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!resetPasswordUser || !newPasswordInput.trim() || !resetPasswordReason.trim()) return;
    setResetPasswordError(null);
    setResettingPassword(true);
    try {
      await api.post(`/api/v1/owners/${resetPasswordUser.id}/reset-password`, {
        password: newPasswordInput.trim(),
        reason: resetPasswordReason.trim()
      });
      showToast(`Password successfully reset for ${resetPasswordUser.email}`);
      setResetPasswordUser(null);
      setNewPasswordInput('');
      setResetPasswordReason('');
      load();
    } catch (err) {
      // Shown inside the dialog: a toast appears behind it, so a rejected password looked like "nothing happened".
      setResetPasswordError(err instanceof ApiError ? err.issues?.[0]?.message || err.message : 'Failed to reset password');
    } finally {
      setResettingPassword(false);
    }
  }

  async function handleTriggerManualBackup() {
    if (!id) return;
    setTriggeringBackup(true);
    try {
      await api.post(`/api/v1/platform/backups/${id}/trigger`);
      showToast('Cloud backup snapshot triggered successfully!');
      const updatedBackups = await api.get<Backup[]>(`/api/v1/restaurants/${id}/backups`);
      setBackups(updatedBackups);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to trigger backup');
    } finally {
      setTriggeringBackup(false);
    }
  }

  async function handleVerifyBackup(backupId: string) {
    setVerifyingBackupId(backupId);
    try {
      const res = await api.post<{ verificationStatus: string; verificationNote: string }>(`/api/v1/platform/backups/${backupId}/verify`);
      showToast(`${res.verificationStatus === 'VERIFIED' ? 'Backup verified' : 'Verification failed'}. ${res.verificationNote}`);
      if (id) {
        const updated = await api.get<Backup[]>(`/api/v1/restaurants/${id}/backups`);
        setBackups(updated);
      }
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Integrity verification failed');
    } finally {
      setVerifyingBackupId(null);
    }
  }

  async function handlePreviewRestore(backupId: string) {
    setRestoringBackupId(backupId);
    try {
      const res = await api.post(`/api/v1/platform/backups/${backupId}/preview-restore`, {
        targetType: 'STAGING_PREVIEW'
      });
      setRestorePreview(res);
      showToast('Staging restore preview generated!');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to generate restore preview');
    } finally {
      setRestoringBackupId(null);
    }
  }

  /** A full, readable PDF of this restaurant's whole data snapshot -- every customer, order, staff
   *  account and menu record, not just counts. Same endpoint the fleet-wide Backups page already uses. */
  async function handleDownloadPdf(backupId: string) {
    if (!id) return;
    setDownloadingPdfId(backupId);
    try {
      const file = await api.download(`/api/v1/restaurants/${id}/backups/${backupId}/pdf`);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file.blob);
      link.download = file.filename ?? `backup-${backupId.slice(0, 8)}.pdf`;
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(link.href);
      }, 200);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to generate the PDF report');
    } finally {
      setDownloadingPdfId(null);
    }
  }

  // security-audit: this used to POST to a URL path (`/support/impersonate/${id}`) that doesn't
  // match the backend's real route (`POST /support/impersonate` with restaurantId in the body) --
  // the call always 404'd, so the flow never actually worked. It also had no confirmation step, no
  // operator-entered reason, and no permission gate (unlike every sibling action on this page), and
  // would have opened the minted owner-level bearer token embedded in a `window.open` URL query
  // string -- bookmarkable, left in browser history, and visible in any screen share. Fixed to match
  // the real API contract and to show the token the same safe way Support > Impersonate already
  // does (a readonly copyable field, never a URL), gated behind an operator-entered reason and the
  // same canWriteRestaurants check every other write action on this page uses.
  async function handleImpersonateOwner(e: React.FormEvent) {
    e.preventDefault();
    if (!restaurant || !impersonateReason.trim()) return;
    setImpersonating(true);
    try {
      const res = await api.post<{ accessToken: string; expiresAt: string; restaurantName: string; ownerEmail: string; ownerName: string }>(
        '/api/v1/support/impersonate',
        { restaurantId: restaurant.id, reason: impersonateReason.trim() }
      );
      setImpersonationResult(res);
      setImpersonateModalOpen(false);
      setImpersonateReason('');
      showToast(`Support session minted for ${res.ownerEmail}`);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Impersonation token generation failed');
    } finally {
      setImpersonating(false);
    }
  }

  if (loading && !restaurant) {
    return (
      <div>
        <div style={{ marginBottom: 20 }}><SkeletonCard rows={2} /></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
          <SkeletonCard rows={5} />
          <SkeletonCard rows={5} />
        </div>
      </div>
    );
  }

  if (error || !restaurant) {
    return (
      <div className="page-error">
        <span>{error || 'Restaurant not found'}</span>
        <Link to="/restaurants" className="btn btn-ghost btn-sm">
          Return to restaurants list
        </Link>
      </div>
    );
  }

  const owner = restaurant.users.find((u) => u.role === 'OWNER') ?? restaurant.users[0];
  const activeSub =
    restaurant.subscriptions.find(
      (s) => s.status === 'ACTIVE' || s.status === 'TRIAL'
    ) ?? restaurant.subscriptions[0];
  const effectiveTier = (activeSub?.plan.tier as 'CORE' | 'PRO') || 'CORE';
  const isPro = effectiveTier === 'PRO';
  // Phase 2/5: a restaurant may hold one active subscription per productFamily concurrently —
  // a RESTAURANT-family base plan plus a separate KIOSK-family add-on. `activeSub` above stays
  // the single "primary" one every other tab's logic keys off of (backward compatible); this is
  // every subscription currently ACTIVE or TRIAL, for the overview's combined summary.
  const allActiveSubs = restaurant.subscriptions.filter((s) => s.status === 'ACTIVE' || s.status === 'TRIAL');
  const familyLabel = (family: string | undefined) => (family === 'KIOSK' ? 'Kiosk Add-on' : 'Restaurant Plan');

  async function handleToggleApplication(appCode: AppCode, nextEnabled: boolean, acknowledgeDeviceImpact = false) {
    if (!activeSub) return;
    setSavingAppCode(appCode);
    try {
      if (nextEnabled) {
        // Granting: any one subscription enabling it is enough — listForRestaurant merges by
        // "any enabled wins" — so the primary subscription is a safe, simple target.
        await api.patch<ApplicationEntitlement>(
          `/api/v1/subscriptions/${activeSub.id}/applications/${appCode}`,
          { enabled: true, ...(acknowledgeDeviceImpact ? { acknowledgeDeviceImpact: true } : {}) }
        );
      } else {
        // Disabling must turn it off on every subscription currently granting it. Editing only
        // the "primary" subscription left the effective (merged) access unchanged whenever a
        // different subscription was the one actually granting it, while the UI announced it as
        // disabled (see application-entitlements.service.ts's listForRestaurant).
        const current = appEntitlements?.find((e) => e.appCode === appCode);
        const targets = current?.grantingSubscriptionIds?.length ? current.grantingSubscriptionIds : [activeSub.id];
        for (const subscriptionId of targets) {
          await api.patch<ApplicationEntitlement>(
            `/api/v1/subscriptions/${subscriptionId}/applications/${appCode}`,
            { enabled: false, ...(acknowledgeDeviceImpact ? { acknowledgeDeviceImpact: true } : {}) }
          );
        }
      }
      // Refetch rather than splice in the PATCH response directly: the PATCH endpoint returns the
      // raw entitlement row with no `source` field (only the GET list endpoints compute PLAN vs
      // MANUAL_OVERRIDE), so merging it in-place would silently drop this row's source badge
      // until the next full reload.
      const refreshed = await api.get<ApplicationEntitlement[]>(`/api/v1/restaurants/${id}/applications`);
      setAppEntitlements(refreshed);setWorkflowRevision(n=>n+1);
      setModulesPricing(null);
      showToast(`${APP_CODE_LABELS[appCode]} ${nextEnabled ? 'enabled' : 'disabled'} for this restaurant.`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.message.includes('acknowledgeDeviceImpact')) {
        setImpactPrompt({ appCode, message: err.message });
      } else {
        showToast(err instanceof ApiError ? err.message : `Failed to update ${APP_CODE_LABELS[appCode]}`);
      }
    } finally {
      setSavingAppCode(null);
    }
  }

  return (
    <div>
      <Link to="/restaurants" className="back-link">
        ← Back to restaurants
      </Link>

      {/* Header */}
      <div className="page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h1 className="page-title">{restaurant.name}</h1>
            <Badge tone={statusTone(restaurant.status)} pulse={restaurant.status === 'ACTIVE'}>
              {restaurant.status}
            </Badge>
            <Badge tone={isPro ? 'gold' : 'neutral'}>
              {activeSub?.plan
                ? `${activeSub.plan.name} (${planBilled(activeSub.plan)})`
                : 'No Active Plan'}
            </Badge>
            {restaurant.activationKeys.some((k) => k.status === 'ACTIVE') && (
              <span
                onClick={() => setTab('devices')}
                style={{ cursor: 'pointer' }}
                title="Click to view activation keys"
              >
                <Badge tone="accent">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <KeyRound className="w-3 h-3" />
                    {restaurant.activationKeys.filter((k) => k.status === 'ACTIVE').length} Active Key{restaurant.activationKeys.filter((k) => k.status === 'ACTIVE').length !== 1 ? 's' : ''}
                  </span>
                </Badge>
              </span>
            )}
          </div>
          <p className="page-subtitle">
            {[restaurant.city, restaurant.state, restaurant.country].filter(Boolean).join(', ')} • {restaurant.branches.length} Branch{restaurant.branches.length > 1 ? 'es' : ''} • {seatUsage(restaurant.devices).text}
          </p>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
            {restaurant.restaurantCode ? (
              <>
                <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>Restaurant ID:</span>
                <code className="mono" style={{ fontSize: 13, fontWeight: 800, color: 'var(--jv-text)' }}>{restaurant.restaurantCode}</code>
                <CopyButton text={restaurant.restaurantCode} label="Copy" title="Copy the Restaurant ID" />
              </>
            ) : (
              <Badge tone="warning">Restaurant ID not yet assigned — add a mobile number to generate one</Badge>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <Button variant="accent" onClick={() => setModal('activation')} disabled={!canWriteDevices}>
            <KeyRound className="w-4 h-4 mr-1" />
            <span>Connect a device</span>
          </Button>
          <Button variant="ghost" onClick={() => setModal('edit')} disabled={!canWriteRestaurants}>
            Edit Restaurant
          </Button>
          <Button
            variant={restaurant.status === 'ACTIVE' ? 'danger' : 'primary'}
            onClick={handleToggleStatus}
            disabled={actionPending || !canWriteRestaurants}
          >
            {restaurant.status === 'ACTIVE' ? 'Suspend Restaurant' : 'Reactivate Restaurant'}
          </Button>
          <Button variant="danger" onClick={() => { setDeleteReason(''); setDeleteModalOpen(true); }} disabled={!canWriteRestaurants}>
            Delete Restaurant
          </Button>
        </div>
      </div>

      {toast && (
        <div style={{ padding: '10px 16px', background: '#0B253A', color: '#fff', borderRadius: 8, marginBottom: 16, fontSize: 13, fontWeight: 600 }}>
          {toast}
        </div>
      )}

      <section className="branch-context" aria-label="Restaurant branch context"><strong>{restaurant.name}</strong><label>Working branch <select aria-label="Setup branch" value={branchId} onChange={e=>setSearchParams(prev=>{const params=new URLSearchParams(prev);params.set('branchId',e.target.value);return params;})}><option value="" disabled>Choose active branch</option>{restaurant.branches.filter(b=>b.status==='ACTIVE').map(b=><option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}</select></label><span className="muted">Branch access, readiness and device pairing use this branch. Purchased plans apply to the restaurant.</span></section>
      <RestaurantSetupFlow restaurantId={restaurant.id} branchId={branchId} onOpen={openSetup} onStatus={setLaunchStatus} activeTab={tab} refreshKey={workflowRevision}/>
      {requestedBranch && requestedBranch!==branchId && <p role="alert">That branch is unavailable. Choose an accessible branch above to continue.</p>}
      {/* Existing advanced controls remain available for permissioned operators. */}
      <div className="tabs" style={{ marginBottom: 20 }}>
        {accessEntry&&<button className={`tab-btn${accessActive?' active':''}`} onClick={()=>setTab(accessEntry.key)}>Products & access</button>}
        {visibleTabs.filter(t=>['overview','branches','devices','owner','handover','support','backups','reports'].includes(t.key)).map((t) => {
          const IconComponent = t.icon;
          return (
            <button
              key={t.key}
              className={`tab-btn${tab === t.key ? ' active' : ''}`}
              onClick={() => setTab(t.key)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <IconComponent className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>
      <details open={!['overview','branches','devices','owner','handover','support','backups','reports',...accessTabs].includes(tab) || undefined} style={{marginBottom:20}}>
        <summary style={{cursor:'pointer',padding:'12px 0',fontWeight:600}}>Advanced configuration, finance & history</summary>
        <div className="tabs" style={{marginTop:10,flexWrap:'wrap'}}>{visibleTabs.filter(t=>!['overview','branches','devices','owner','handover','support','backups','reports',...accessTabs].includes(t.key)).map(t=><button key={t.key} className={`tab-btn${tab===t.key?' active':''}`} onClick={()=>setTab(t.key)}>{t.label}</button>)}</div>
      </details>

      {accessActive&&<section className="access-workspace" aria-label="Products and access workspace"><h2>Products & access</h2><p>Purchased plans apply restaurant-wide. Branch access can restrict those rights; it cannot add an unpurchased product.</p><nav className="workflow-actions" aria-label="Access sections">{visibleTabs.filter(t=>accessTabs.includes(t.key)).map(t=><button key={t.key} className={`btn ${tab===t.key?'btn-primary':'btn-ghost'}`} onClick={()=>setTab(t.key)}>{({applications:'Products',subscription:'Purchased plans',plan:'Usage & limits',entitlements:'Included features','branch-access':'Branch access'} as Record<string,string>)[t.key]}</button>)}</nav></section>}
      {accessActive && <section className="detail-card" style={{padding:16,display:'flex',alignItems:'center',justifyContent:'space-between',gap:12,flexWrap:'wrap'}} aria-label="QR website and guest features"><div><strong>QR website & guest engagement</strong><p className="muted" style={{margin:'4px 0 0',fontSize:13}}>Review website, loyalty, promotions and QR capabilities together for this restaurant.</p></div><Link className="btn btn-primary" to={`/qr-ordering?restaurantId=${encodeURIComponent(restaurant.id)}&tab=entitlement`}>Manage QR features</Link></section>}
      {tab==='branch-access'&&branchId&&<BranchAccessWorkspace restaurantId={restaurant.id} branches={restaurant.branches.filter(b=>b.status==='ACTIVE')} branchId={branchId}/>}
      {tab==='handover'&&<OwnerHandover name={restaurant.name} restaurantCode={restaurant.restaurantCode} branchId={branchId} status={launchStatus} owner={owner} task={searchParams.get('ownerTask')} onOwner={()=>setTab('owner')} onDevices={()=>setTab('devices')}/>}
      {/* TAB 1: OVERVIEW */}
      {tab === 'overview' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div className="detail-grid">
            <Card className="detail-card">
              <div className="detail-card-title">Commercial &amp; Legal Profile</div>
              <dl className="detail-list">
                <dt>Restaurant ID</dt>
                <dd>
                  {restaurant.restaurantCode ? (
                    <span className="mono" style={{ fontSize: 13, fontWeight: 700 }}>{restaurant.restaurantCode}</span>
                  ) : (
                    <span className="muted">Not yet assigned</span>
                  )}
                </dd>
                <dt>Registered Mobile</dt>
                <dd>{formatIndianPhone(restaurant.mobile)}</dd>
                <dt>Legal Name</dt>
                <dd>{restaurant.legalName || '—'}</dd>
                <dt>GSTIN</dt>
                <dd className="mono">{restaurant.gstin || '—'}</dd>
                <dt>FSSAI</dt>
                <dd className="mono">{restaurant.fssaiNumber || '—'}</dd>
                <dt>Address</dt>
                <dd>{restaurant.address || '—'}</dd>
                <dt>City / State</dt>
                <dd>{[restaurant.city, restaurant.state].filter(Boolean).join(', ') || '—'}</dd>
                <dt>Timezone</dt>
                <dd>{restaurant.timezone}</dd>
                <dt>Currency</dt>
                <dd>{restaurant.currency}</dd>
                <dt>Onboarded</dt>
                <dd>{new Date(restaurant.createdAt).toLocaleDateString('en-IN')}</dd>
              </dl>
              <details style={{ marginTop: 12 }}>
                <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 700, color: 'var(--jv-text-muted)' }}>
                  Advanced / Internal IDs
                </summary>
                <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="muted" style={{ fontSize: 11 }}>Internal UUID:</span>
                  <span className="mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>{restaurant.id}</span>
                  <CopyButton text={restaurant.id} label="Copy" title="Copy the internal UUID" />
                </div>
              </details>
            </Card>

            <Card className="detail-card">
              <div className="detail-card-title">At a Glance Summary</div>
              <dl className="detail-list">
                <dt>Active Plan</dt>
                <dd>
                  <strong>{activeSub?.plan.name || 'No Active Subscription'}</strong>
                  {activeSub?.plan && <span className="muted"> ({activeSub.plan.tier})</span>}
                </dd>
                <dt>Subscription Status</dt>
                <dd>{activeSub ? <Badge tone={statusTone(activeSub.status)}>{activeSub.status}</Badge> : '—'}</dd>
                <dt>Branches</dt>
                <dd style={{ fontWeight: 700 }}>{restaurant.branches.length}</dd>
                <dt>Registered Terminals</dt>
                <dd style={{ fontWeight: 700 }}>{seatUsage(restaurant.devices).text}</dd>
                <dt>Master Owner</dt>
                <dd>{owner ? `${owner.fullName} (${owner.email})` : 'No owner on record'}</dd>
                <dt>Platform Authority</dt>
                <dd><Badge tone="success">SaaS Managed</Badge></dd>
              </dl>
            </Card>
          </div>

          {/* HARDWARE & DEVICE ACTIVATION KEYS CARD */}
          <Card style={{ padding: 22, border: '1px solid var(--jv-accent-line)', background: 'linear-gradient(180deg, #fffaf5 0%, #ffffff 100%)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div style={{ width: 28, height: 28, borderRadius: 8, background: '#ea580c', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <h3 style={{ margin: 0, fontSize: 17, fontWeight: 900, color: 'var(--jv-text)' }}>
                    Hardware &amp; Terminal Activation Keys ({restaurant.activationKeys.length})
                  </h3>
                  <Badge tone={restaurant.activationKeys.some((k) => k.status === 'ACTIVE') ? 'success' : 'neutral'}>
                    {restaurant.activationKeys.filter((k) => k.status === 'ACTIVE').length} Available to Redeem
                  </Badge>
                </div>
                <div style={{ margin: '8px 0 0 0', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13, color: 'var(--jv-text)' }}>
                  <strong>Restaurant ID</strong>
                  <code
                    className="mono"
                    style={{ fontSize: 12, background: 'var(--jv-surface-card)', border: '1px solid #FDBA74', borderRadius: 8, padding: '3px 8px', wordBreak: 'break-all', userSelect: 'all' }}
                  >
                    {restaurant.restaurantCode ?? 'Not yet assigned'}
                  </code>
                  {restaurant.restaurantCode && (
                    <CopyButton text={restaurant.restaurantCode} label="Copy ID" title="Copy the Restaurant ID" />
                  )}
                </div>
                <p style={{ margin: '6px 0 0 0', fontSize: 13, color: 'var(--jv-text-muted)' }}>
                  <strong>Kiosk Admin</strong> asks for this Restaurant ID together with the restaurant owner's login before it takes a key. <strong>Captain</strong>, POS and Kitchen Display need only their key.
                  {' '}Relay these keys to the restaurant owner. On first login at <strong>Restaurant Admin ({RESTAURANT_ADMIN_URL})</strong>, <strong>POS</strong>, or <strong>Captain</strong>, entering this key registers and binds the device.
                  {restaurant.activationKeys.some((k) => k.allowedDeviceType === 'KIOSK_ADMIN') && (
                    <>
                      {' '}
                      A <strong>KIOSK_ADMIN</strong> key is also entered at the{' '}
                      <strong>merged Restaurant Admin ({KIOSK_ADMIN_URL})</strong>.
                    </>
                  )}
                </p>
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <Button variant="accent" size="sm" onClick={() => setModal('activation')} disabled={!canWriteDevices}>
                  <Plus className="w-4 h-4 mr-1" />
                  <span>Connect a device</span>
                </Button>
              </div>
            </div>

            {restaurant.activationKeys.length === 0 ? (
              <EmptyState
                title="No activation keys generated yet"
                description="Click Generate Activation Key above to mint a key for Restaurant Admin, POS, or Captain tablets."
              />
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 14 }}>
                {restaurant.activationKeys.map((k) => {
                  const isAvailable = k.status === 'ACTIVE';
                  return (
                    <div
                      key={k.id}
                      style={{
                        padding: '14px 16px',
                        borderRadius: 12,
                        border: isAvailable ? '1.5px solid #FDBA74' : '1px solid var(--jv-border)',
                        background: isAvailable ? '#FFFDF9' : 'var(--jv-surface-subtle)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                        position: 'relative'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 11, fontWeight: 800, color: isAvailable ? '#E66817' : 'var(--jv-text-muted)' }}>
                          ● {formatDeviceTypeLabel(k.allowedDeviceType)}
                        </span>
                        <Badge tone={statusTone(k.status)}>{k.status}</Badge>
                      </div>
                      {/* Without this, every POS_ADMIN-typed key (a real Restaurant Admin console
                          and a QR Ordering console alike -- the latter has no device type of its
                          own) renders identically, so a QR key looks missing rather than unlabeled. */}
                      {k.label && (
                        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--jv-text-secondary)', marginTop: -4 }}>
                          {k.label}
                        </div>
                      )}

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--jv-surface-card)', border: '1px solid var(--jv-border)', borderRadius: 8, padding: '8px 12px' }}>
                        <span className="mono" style={{ fontSize: 15, fontWeight: 800, color: 'var(--jv-text)', letterSpacing: '0.04em' }}>
                          {k.code && revealedKeyIds.has(k.id) ? k.code : `•••• ${k.codeLast4 ?? ''}`}
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {k.code && !revealedKeyIds.has(k.id) && (
                            <button type="button" className="btn-icon-only" title="Reveal code" aria-label="Reveal code" onClick={() => revealKeyCode(k.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--jv-text-muted)' }}>
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {k.code && revealedKeyIds.has(k.id) && (
                            <CopyButton
                              text={k.code}
                              onResult={(ok) => {
                                if (ok) logKeyCodeAccess([k.id], 'COPIED');
                                showToast(ok ? `Copied key "${k.code}" to clipboard!` : 'Could not copy automatically. Select the key and press Ctrl+C.');
                              }}
                            />
                          )}
                        </div>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--jv-text-muted)' }}>
                        <span>Expires: {new Date(k.expiresAt).toLocaleDateString('en-IN')}</span>
                        {k.redeemedAt && (
                          <span style={{ color: 'var(--jv-success-text)', fontWeight: 600 }}>
                            ✓ Redeemed {new Date(k.redeemedAt).toLocaleDateString('en-IN')}
                          </span>
                        )}
                      </div>

                      {renderKeyActions(k)}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 2: OWNER & USERS */}
      {tab === 'owner' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <Card>
            <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
              <div>
                <span>Master Restaurant Owner</span>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  Primary tenant administrator holding full billing and management authority.
                </p>
              </div>
              {owner && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!canWriteRestaurants}
                    onClick={() => {
                      setResetPasswordUser({ id: owner.id, name: owner.fullName, email: owner.email });
                      setNewPasswordInput('');
                      setResetPasswordError(null);
                    }}
                  >
                    <KeyRound className="w-3.5 h-3.5 mr-1" />
                    <span>Reset Password</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="accent"
                    disabled={!canWriteRestaurants}
                    onClick={() => { setImpersonateReason(''); setImpersonateModalOpen(true); }}
                  >
                    <ShieldAlert className="w-3.5 h-3.5 mr-1" />
                    <span>Impersonate Owner</span>
                  </Button>
                </div>
              )}
            </div>

            {owner ? (
              <div style={{ padding: 22, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
                <div>
                  <span className="muted" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>Full Name</span>
                  <div style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>{owner.fullName}</div>
                </div>
                <div>
                  <span className="muted" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>Email Address</span>
                  <div style={{ fontSize: 14, fontWeight: 600, marginTop: 2 }}>{owner.email}</div>
                </div>
                <div>
                  <span className="muted" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>Phone</span>
                  <div style={{ fontSize: 14, marginTop: 2 }}>{formatIndianPhone(owner.phone)}</div>
                </div>
                <div>
                  <span className="muted" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>Account Status</span>
                  <div style={{ marginTop: 4 }}><Badge tone={statusTone(owner.status)}>{owner.status}</Badge></div>
                </div>
              </div>
            ) : (
              <EmptyState title="No owner on record" description="Create an owner account below to grant administrative access." />
            )}
          </Card>

          {/* No restaurant-identity comparison needed here (unlike Support's cross-restaurant
              switcher): this whole page remounts via key={location.pathname} whenever the
              operator navigates to a different restaurant's detail view, so impersonationResult
              can never belong to any restaurant but this one. */}
          {impersonationResult && (
            <Card style={{ border: '1px solid var(--jv-accent-border)', background: 'var(--jv-accent-soft)' }}>
              <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <h3 style={{ margin: 0, fontSize: '0.95rem' }}>Impersonation Token — {impersonationResult.ownerName}</h3>
                  <button
                    onClick={() => setImpersonationResult(null)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '1rem', color: 'var(--jv-text-muted)' }}
                  >
                    ✕
                  </button>
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--jv-text-secondary)', margin: 0 }}>
                  A real, read-only tenant access token for <strong>{impersonationResult.ownerEmail}</strong>, expiring
                  at {new Date(impersonationResult.expiresAt).toLocaleTimeString('en-IN')}. The server refuses any
                  change made with it (orders, settings, staff — everything but viewing), so it is safe for inspection
                  only. Use it as a Bearer token against tenant-scoped endpoints (Postman/devtools) or paste it
                  manually into {RESTAURANT_ADMIN_URL} — it is never put in a URL, so it cannot leak via browser
                  history, bookmarks or a screen share of the address bar. This action has been recorded in the audit log.
                </p>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    readOnly
                    value={impersonationResult.accessToken}
                    style={{ flex: 1, fontFamily: 'monospace', fontSize: '0.72rem', padding: '0.5rem', border: '1px solid var(--jv-border)', borderRadius: 6, background: 'var(--jv-surface)', color: 'var(--jv-text)' }}
                  />
                  <CopyButton text={impersonationResult.accessToken} label="" title="Copy token" />
                </div>
              </div>
            </Card>
          )}

          {/* Restaurant Staff & Terminal Users */}
          <Card>
            <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
              <div>
                <span>All Restaurant Users &amp; Terminal Logins ({restaurant.users.length})</span>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  Store managers, cashiers, and kitchen accounts associated with this restaurant.
                </p>
              </div>
            </div>

            <table className="data-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Phone</th>
                  <th>Created</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {restaurant.users.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <div style={{ fontWeight: 700 }}>{u.fullName}</div>
                      <div className="muted" style={{ fontSize: 12 }}>{u.email}</div>
                    </td>
                    <td><Badge tone={u.role === 'OWNER' ? 'gold' : 'neutral'}>{u.role}</Badge></td>
                    <td><Badge tone={statusTone(u.status)}>{u.status}</Badge></td>
                    <td>{formatIndianPhone(u.phone)}</td>
                    <td>{new Date(u.createdAt).toLocaleDateString('en-IN')}</td>
                    <td>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!canWriteRestaurants}
                        onClick={() => {
                          setResetPasswordUser({ id: u.id, name: u.fullName, email: u.email });
                          setNewPasswordInput('');
                          setResetPasswordError(null);
                        }}
                      >
                        Reset Password
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          {/* Kiosk/POS Staff Mode PINs -- STAFF_USER records, a separate local-first system from
              the cloud login accounts in the table above (4-digit PIN, not email+password). A
              Kiosk-only restaurant has no console of its own allowed to reset these (security-audit
              CRIT-01), so this is the one place it can be done on the owner's behalf. */}
          <Card>
            <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
              <div>
                <span>Kiosk / POS Staff Mode PINs ({staffUsers?.filter((s) => s.isActive).length ?? 0})</span>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  4-digit PINs used on kiosk/POS terminals for manager actions (printer setup, discounts, approvals). Resetting here issues a new PIN and emails it to the owner.
                </p>
              </div>
            </div>

            {staffPinResetResult && (
              <div style={{ margin: '0 22px 16px', padding: 14, borderRadius: 10, border: '1px solid var(--jv-accent-border)', background: 'var(--jv-accent-soft)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong style={{ fontSize: 13 }}>New PIN for {staffPinResetResult.staffName}</strong>
                  <button onClick={() => setStaffPinResetResult(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--jv-text-muted)' }}>✕</button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontFamily: 'monospace', fontSize: 20, fontWeight: 800, letterSpacing: 4 }}>{staffPinResetResult.issuedPin}</span>
                  <CopyButton text={staffPinResetResult.issuedPin} label="" title="Copy PIN" />
                </div>
                <p style={{ margin: 0, fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  {staffPinResetResult.emailSent
                    ? `Emailed to ${staffPinResetResult.ownerEmail}.`
                    : 'Could not be emailed (SMTP not configured, or the owner has no email on file) — relay this PIN to the owner yourself.'}
                </p>
              </div>
            )}

            {staffUsers === null ? (
              <div style={{ padding: 22 }} className="muted">Loading…</div>
            ) : staffUsers.length === 0 ? (
              <EmptyState title="No staff records yet" description="A default Manager PIN is seeded automatically when a restaurant is created — this restaurant has none, which shouldn't normally happen." />
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Staff</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Last Changed</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {staffUsers.map((s) => (
                    <tr key={s.id}>
                      <td style={{ fontWeight: 700 }}>{s.fullName}</td>
                      <td>{STAFF_ROLE_LABELS[s.roleId ?? ''] ?? s.roleId ?? '—'}</td>
                      <td><Badge tone={s.isActive ? 'success' : 'neutral'}>{s.isActive ? 'Active' : 'Inactive'}</Badge></td>
                      <td>{new Date(s.updatedAt).toLocaleDateString('en-IN')}</td>
                      <td>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!canWriteDevices || !s.isActive || resettingStaffPinFor === s.id}
                          onClick={() => handleResetStaffPin(s)}
                        >
                          {resettingStaffPinFor === s.id ? 'Resetting…' : 'Reset PIN'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </div>
      )}

      {/* TAB 3: BRANCHES */}
      {tab === 'branches' && (
        <Card>
          <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
            <div>
              <span>Restaurant Outlets &amp; Branches ({restaurant.branches.length})</span>
              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                Manage physical store locations, billing counters, and local sync hubs.
              </p>
            </div>
            <Button variant="accent" onClick={() => setModal('branch')} disabled={!canWriteRestaurants}>
              <Plus className="w-4 h-4 mr-1" />
              <span>Create Branch</span>
            </Button>
          </div>

          <table className="data-table">
            <thead>
              <tr>
                <th>Branch Name</th>
                <th>Branch Code</th>
                <th>Address</th>
                <th>Timezone</th>
                <th>Terminals</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {restaurant.branches.map((b) => (
                <tr key={b.id}>
                  <td style={{ fontWeight: 700 }}><Link to={`/branches/${b.id}?tab=licensing`}>{b.name}</Link><button className="btn btn-ghost" onClick={()=>setSearchParams(prev=>{const params=new URLSearchParams(prev);params.set('branchId',b.id);params.set('tab','branch-access');return params;})}>Manage access</button></td>
                  <td><span className="mono" style={{ fontWeight: 700 }}>{b.code}</span></td>
                  <td>{b.address || '—'}</td>
                  <td>{b.timezone}</td>
                  <td>{seatUsage(restaurant.devices.filter((d) => d.branchId === b.id)).text}</td>
                  <td><Badge tone={statusTone(b.status)}>{b.status}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {/* TAB 4: SUBSCRIPTION */}
      {tab === 'subscription' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <Card style={{ padding: 22 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 900, color: 'var(--jv-text)' }}>
                  Current SaaS Subscription Plan
                </h3>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--jv-text-muted)' }}>
                  Governs feature flags, maximum allowed POS terminals, and cloud sync policies.
                  {allActiveSubs.length > 1 && ` This restaurant holds ${allActiveSubs.length} active subscriptions — see the Applications tab for their combined entitlements.`}
                </p>
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <Button variant="ghost" onClick={() => setModal('extend')} disabled={actionPending || !activeSub || !canWriteSubscriptions}>
                  {activeSub?.status === 'TRIAL' ? 'Extend Trial…' : 'Extend Subscription…'}
                </Button>
                <Button variant="accent" onClick={() => setModal('subscription')} disabled={!canWriteSubscriptions}>
                  Change Plan
                </Button>
              </div>
            </div>

            {activeSub ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, background: 'var(--jv-accent-soft)', border: '1px solid var(--jv-border)', borderRadius: 10, padding: 18 }}>
                <div>
                  <span className="muted" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase' }}>Plan Name</span>
                  <div style={{ fontSize: 16, fontWeight: 800, marginTop: 4 }}>{activeSub.plan.name}</div>
                </div>
                <div>
                  <span className="muted" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase' }}>SaaS Tier</span>
                  <div style={{ marginTop: 4 }}><Badge tone={activeSub.plan.tier === 'PRO' ? 'gold' : 'neutral'}>{activeSub.plan.tier}</Badge></div>
                </div>
                <div>
                  <span className="muted" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase' }}>Plan Price</span>
                  <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--jv-accent-text)', marginTop: 4 }}>
                    {planFee(activeSub.plan)}
                  </div>
                </div>
                <div>
                  <span className="muted" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase' }}>Subscription Status</span>
                  <div style={{ marginTop: 4 }}><Badge tone={statusTone(activeSub.status)} pulse={activeSub.status === 'ACTIVE'}>{activeSub.status}</Badge></div>
                </div>
                <div>
                  <span className="muted" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase' }}>Expires At</span>
                  <div style={{ fontSize: 14, fontWeight: 600, marginTop: 4 }}>{new Date(activeSub.expiresAt).toLocaleDateString('en-IN')}</div>
                </div>
              </div>
            ) : (
              <EmptyState title="No active subscription" description="Assign a plan to enable features and issue licensing certificates." />
            )}
          </Card>

          {allActiveSubs.filter((s) => s.id !== activeSub?.id).length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
              {allActiveSubs.filter((s) => s.id !== activeSub?.id).map((s) => (
                <Card key={s.id} style={{ padding: 18 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <span style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--jv-text-muted)' }}>
                      {familyLabel((s.plan as { productFamily?: string }).productFamily)}
                    </span>
                    <Badge tone={statusTone(s.status)} pulse={s.status === 'ACTIVE'}>{s.status}</Badge>
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 800 }}>{s.plan.name}</div>
                  <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                    {s.plan.tier} · {planBilled(s.plan)} · expires {new Date(s.expiresAt).toLocaleDateString('en-IN')}
                  </div>
                </Card>
              ))}
            </div>
          )}

          {/* Cryptographic Offline License Certificate */}
          <LicenseCertificatePanel restaurantId={restaurant.id} />
        </div>
      )}

      {/* TAB: APPLICATIONS — real per-application provisioning, not a
          read-only reflection of the plan's entitlements JSON. Each row is
          an actual ApplicationEntitlement DB row; toggling it here is what
          activation-key generation/redemption is gated against. */}
      {tab === 'applications' && (
        <Card style={{ padding: 22 }}>
          <div className="detail-card-title">
            <div>
              <span>Applications Provisioned</span>
              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                What this restaurant can actually activate a device for — enabling an app here is what lets a
                new activation key be generated or redeemed for it.
              </p>
            </div>
            {activeSub && <Badge tone={isPro ? 'gold' : 'neutral'}>Plan: {activeSub.plan.name}</Badge>}
          </div>

          {modulesPricing && modulesPricing.modules.length > 0 && (
            <div style={{ margin: '14px 0', padding: '14px 16px', borderRadius: 12, background: 'var(--jv-surface-subtle)', border: '1px solid var(--jv-border)' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--jv-text-muted)', marginBottom: 8 }}>
                Product Module Catalog — per-application list price, for reference only
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                {modulesPricing.modules.map((m) => (
                  <span key={m.id} style={{ fontSize: 12, fontWeight: 700, padding: '4px 10px', borderRadius: 999, background: '#fff', border: '1px solid var(--jv-border)' }}>
                    {m.name} · ₹{(m.priceMonthly / 100).toLocaleString('en-IN')}/mo
                  </span>
                ))}
                <span style={{ fontSize: 13, fontWeight: 900, marginLeft: 'auto' }}>
                  À la carte sum: ₹{(modulesPricing.totalMonthly / 100).toLocaleString('en-IN')}/mo
                </span>
              </div>
              {/* security-audit: this box's total used to be labeled plainly "Total", right next to
                  the real subscription plan price shown above -- two numbers for "what this
                  restaurant pays" with no indication which one is actually billed. Only the plan's
                  own price feeds invoices (see InvoicesService.billingCycleFor); this sum of each
                  enabled app's individual catalog price is never charged and can differ from it,
                  e.g. when apps are bundled into the plan's own price instead of billed separately. */}
              {activeSub?.plan && (
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--jv-border)', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  This restaurant is actually billed <strong style={{ color: 'var(--jv-text)' }}>{planBilled(activeSub.plan)}</strong> for
                  the <strong>{activeSub.plan.name}</strong> plan — the figure above is never charged; it only totals what each enabled
                  app would cost bought individually, for comparison.
                </div>
              )}
            </div>
          )}

          {!activeSub ? (
            <EmptyState
              title="No subscription assigned"
              description="Assign a plan first — applications are provisioned per subscription."
            />
          ) : appEntitlements === null ? (
            <SkeletonTable rows={6} cols={2} />
          ) : appEntitlements.length === 0 ? (
            <EmptyState
              title="No application rows yet"
              description="This subscription predates per-application entitlements. Change the plan (even to the same plan) to backfill them."
            />
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12, marginTop: 4 }}>
              {APP_CODES.map((code) => {
                const row = appEntitlements.find((e) => e.appCode === code);
                const enabled = row?.enabled ?? false;
                const deviceCount = restaurant.devices.filter((d) => {
                  // POS_ADMIN/KIOSK_ADMIN device rows use those exact type
                  // strings — the same values as AppCode for every entry.
                  // A REVOKED device is gone, not "active" — counting it here labeled the row
                  // "active" regardless of status (SA-09), overstating real usage.
                  return (d as { type: string; status: string }).type === code && (d as { status: string }).status !== 'REVOKED';
                }).length;
                const saving = savingAppCode === code;
                return (
                  <div
                    key={code}
                    style={{
                      padding: '14px 16px',
                      borderRadius: 12,
                      border: enabled ? '1px solid #86efac' : '1px solid var(--jv-border)',
                      background: enabled ? '#f0fdf4' : 'var(--jv-surface-subtle)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontSize: 14, fontWeight: 700, color: enabled ? '#166534' : 'var(--jv-text)' }}>
                            {APP_CODE_LABELS[code]}
                          </span>
                          {featureCatalog?.[code] && (
                            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', border: '1px solid var(--jv-border)', borderRadius: 6, padding: '1px 6px' }}>
                              {featureCatalog[code].category}
                            </span>
                          )}
                        </div>
                        {featureCatalog?.[code] && (
                          <div style={{ fontSize: 11.5, color: 'var(--jv-text-muted)', marginTop: 2 }}>{featureCatalog[code].description}</div>
                        )}
                        <div style={{ fontSize: 12, color: 'var(--jv-text-muted)', marginTop: 2 }}>
                          {deviceCount} device{deviceCount === 1 ? '' : 's'} registered
                          {/* A quota of exactly 0 is a real, deliberate "no devices allowed" setting —
                              falsy like "no quota set", so it used to render nothing, identical to
                              an unlimited/unset quota (SA-09). */}
                          {row?.deviceQuota !== null && row?.deviceQuota !== undefined ? ` · quota ${row.deviceQuota}` : ''}
                        </div>
                        {row?.source && (
                          <div style={{ fontSize: 11, color: 'var(--jv-text-muted)', marginTop: 2 }}>
                            {row.source === 'PLAN'
                              ? `${enabled ? 'Included' : 'Not included'} by the ${activeSub?.plan.name ?? 'current'} plan`
                              : `${enabled ? 'Switched on' : 'Switched off'} for this restaurant, different from the plan default`}
                          </div>
                        )}
                        {enabled && allActiveSubs.length > 1 && (
                          <div style={{ fontSize: 11, color: 'var(--jv-text-muted)', marginTop: 2 }}>
                            Granted by: {(row?.grantingSubscriptionIds ?? [])
                              .map((subId) => familyLabel(allActiveSubs.find((s) => s.id === subId)?.plan.productFamily))
                              .join(', ') || familyLabel(activeSub?.plan.productFamily)}
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                        <Badge tone={enabled ? 'success' : 'neutral'}>{enabled ? 'Enabled' : 'Disabled'}</Badge>
                        {row?.source === 'MANUAL_OVERRIDE' && <Badge tone="warning">Manual override</Badge>}
                      </div>
                    </div>
                    <Button
                      variant={enabled ? 'ghost' : 'primary'}
                      disabled={saving || !canWriteOps}
                      onClick={() => handleToggleApplication(code, !enabled)}
                      style={{ alignSelf: 'flex-start' }}
                    >
                      {enabled ? <PowerOff className="w-3.5 h-3.5" /> : <Power className="w-3.5 h-3.5" />}
                      {saving ? 'Saving…' : enabled ? 'Disable' : 'Enable'}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* TAB 5: PLAN QUOTAS */}
      {tab === 'plan' && (
        <Card style={{ padding: 22 }}>
          <div className="detail-card-title">
            <div>
              <span>Platform Quotas &amp; Usage Limits</span>
              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                Real-time consumption meters against subscription quotas.
              </p>
              {allActiveSubs.length > 1 && (
                <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--jv-accent-text)' }}>
                  This restaurant has {allActiveSubs.length} active subscriptions ({allActiveSubs.map((s) => familyLabel(s.plan.productFamily)).join(', ')}).
                  The limits below are only {activeSub?.plan.name}&rsquo;s own quotas, compared against this restaurant&rsquo;s totals across every
                  subscription — the other plan has its own separate limits, not reflected here.
                </p>
              )}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 20, marginTop: 10 }}>
            <div style={{ padding: 18, background: 'var(--jv-surface-subtle)', borderRadius: 12, border: '1px solid var(--jv-border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 14 }}>Branches Allowed</span>
                <span style={{ fontWeight: 800, color: 'var(--jv-text)' }}>
                  {restaurant.branches.length} / {activeSub?.plan.maxBranches || 1}
                </span>
              </div>
              <div style={{ width: '100%', height: 8, background: '#e2e8f0', borderRadius: 4, overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${Math.min(100, (restaurant.branches.length / (activeSub?.plan.maxBranches || 1)) * 100)}%`,
                    height: '100%',
                    background: '#0B253A'
                  }}
                />
              </div>
            </div>

            <div style={{ padding: 18, background: 'var(--jv-surface-subtle)', borderRadius: 12, border: '1px solid var(--jv-border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 14 }}>Devices &amp; Terminals</span>
                <span style={{ fontWeight: 800, color: 'var(--jv-accent-text)' }}>{seatUsage(restaurant.devices).text}</span>
              </div>
              <p style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                Seats are limited per product. Every device that is not revoked holds one, online or not.
              </p>
              {seatPreviews === null ? <SkeletonTable rows={3} cols={2} /> : seatPreviews.filter((p) => 'unknown' in p || p.enabled || p.current > 0).map((p) => (
                <div key={p.appCode} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12.5, padding: '3px 0' }}>
                  <span>{APP_CODE_LABELS[p.appCode]}</span>
                  {'unknown' in p ? <span>Unknown</span> : (
                    <span style={{ fontWeight: 700, color: p.quota !== null && p.current > p.quota ? 'var(--jv-error-text, #b91c1c)' : 'var(--jv-text)' }}>
                      {p.current} of {p.quota ?? 'unlimited'}{p.quota !== null && p.current > p.quota ? ` · over by ${p.current - p.quota}` : p.quota !== null && p.current === p.quota ? ' · full' : ''}
                    </span>
                  )}
                </div>
              ))}
            </div>

            <div style={{ padding: 18, background: 'var(--jv-surface-subtle)', borderRadius: 12, border: '1px solid var(--jv-border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 14 }}>Staff &amp; Terminal Users</span>
                <span style={{ fontWeight: 800, color: 'var(--jv-success-text)' }}>
                  {restaurant.users.length} / {activeSub?.plan.maxUsers || 10}
                </span>
              </div>
              <div style={{ width: '100%', height: 8, background: '#e2e8f0', borderRadius: 4, overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${Math.min(100, (restaurant.users.length / (activeSub?.plan.maxUsers || 10)) * 100)}%`,
                    height: '100%',
                    background: '#16a34a'
                  }}
                />
              </div>
            </div>

            <div style={{ padding: 18, background: 'var(--jv-surface-subtle)', borderRadius: 12, border: '1px solid var(--jv-border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 14 }}>Offline Validity Tolerance</span>
                <Badge tone="success">30 Days</Badge>
              </div>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--jv-text-muted)' }}>
                ECDSA P-256 cryptographically signed token valid for offline mesh operations.
              </p>
            </div>
          </div>
        </Card>
      )}

      {/* TAB 6: FEATURE ENTITLEMENTS */}
      {tab === 'entitlements' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <Card style={{ padding: 22 }}>
            <div className="detail-card-title">
              <div>
                <span>Feature Flag Entitlements Matrix</span>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  Comparing ₹5,000 CORE vs ₹7,000 PRO vs this restaurant's assigned plan tier.
                </p>
              </div>
              <Badge tone={isPro ? 'gold' : 'neutral'}>
                Current Active: {activeSub?.plan.tier || 'CORE'}
              </Badge>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12 }}>
              {Object.entries(ENTITLEMENT_LABELS).map(([key, label]) => {
                const planEnts = activeSub?.plan?.entitlements as Record<string, boolean> | undefined;
                const isEnabled = Boolean(planEnts?.[key]);
                return (
                  <div
                    key={key}
                    style={{
                      padding: '12px 14px',
                      borderRadius: 10,
                      border: isEnabled ? '1px solid #86efac' : '1px solid var(--jv-border)',
                      background: isEnabled ? '#f0fdf4' : 'var(--jv-surface-subtle)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between'
                    }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 600, color: isEnabled ? '#166534' : 'var(--jv-text-muted)' }}>
                      {label}
                    </span>
                    <Badge tone={isEnabled ? 'success' : 'neutral'}>
                      {isEnabled ? 'Included' : 'Pro Gated'}
                    </Badge>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      )}

      {/* TAB 7: DEVICES & KEYS */}
      {tab === 'devices' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <Card style={{padding:20}}><h2>Connect a device — {selectedBranch?.name}</h2><ol><li>Choose the product and check available device slots.</li><li>Create a one-time pairing code and enter it on that device’s activation screen.</li><li>Refresh this page to confirm the device joined this branch.</li></ol><Button variant="ghost" onClick={load}>Refresh connection status</Button><p>Existing unassigned codes are available in Advanced key management.</p><Link to="/activation-keys">Advanced key management</Link></Card>
          {/* Activation Keys */}
          <Card>
            <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <KeyRound className="w-4 h-4 text-orange-600" />
                  {/* security-audit: same entity as "Activation Keys" elsewhere on this page --
                      "pairing codes" was a second name for it, not a different thing. */}
                  <span>Activation keys for this branch ({restaurant.activationKeys.filter(k=>k.branchId===branchId).length})</span>
                </div>
                <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--jv-text-muted)', marginTop: 4 }}>
                  Use these keys to onboard and bind terminals (Restaurant Admin, POS Counter, Captain Tablet, KDS).
                </div>
              </div>
              <Button variant="accent" onClick={() => setModal('activation')} disabled={!canWriteDevices}>
                <Plus className="w-4 h-4 mr-1" />
                <span>Connect a device</span>
              </Button>
            </div>
            {restaurant.activationKeys.filter(k=>k.branchId===branchId).length === 0 ? (
              <EmptyState title="No activation keys" description="Generate an activation key to hand over for device setup." />
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Activation Code</th>
                    <th>Designated Terminal</th>
                    <th>Status</th>
                    <th>Expires</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {restaurant.activationKeys.filter(k=>k.branchId===branchId).map((k) => (
                    <tr key={k.id}>
                      <td className="mono" style={{ fontWeight: 800, color: 'var(--jv-text)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span>{k.code && revealedKeyIds.has(k.id) ? k.code : `•••• ${k.codeLast4 ?? ''}`}</span>
                          {k.code && !revealedKeyIds.has(k.id) && (
                            <button type="button" className="btn-icon-only" title="Reveal code" aria-label="Reveal code" onClick={() => revealKeyCode(k.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--jv-text-muted)' }}>
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {k.code && revealedKeyIds.has(k.id) && (
                            <CopyButton
                              text={k.code}
                              title="Copy activation code"
                              onResult={(ok) => {
                                if (ok) logKeyCodeAccess([k.id], 'COPIED');
                                showToast(ok ? `Copied activation key "${k.code}" to clipboard!` : 'Could not copy automatically. Select the key and press Ctrl+C.');
                              }}
                            />
                          )}
                        </div>
                      </td>
                      <td>
                        <Badge tone="accent">{formatDeviceTypeLabel(k.allowedDeviceType)}</Badge>
                        {k.label && <div style={{ fontSize: 11, color: 'var(--jv-text-muted)', marginTop: 4 }}>{k.label}</div>}
                      </td>
                      <td><Badge tone={statusTone(k.status)} pulse={k.status === 'ACTIVE'}>{k.status}</Badge></td>
                      <td>{new Date(k.expiresAt).toLocaleDateString('en-IN')}</td>
                      <td>
                        {k.status === 'REDEEMED' && (
                          <div style={{ fontSize: 11, color: 'var(--jv-success-text)', fontWeight: 600, marginBottom: 4 }}>
                            ✓ Redeemed {k.redeemedAt ? new Date(k.redeemedAt).toLocaleDateString('en-IN') : ''}
                          </div>
                        )}
                        {renderKeyActions(k)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          {/* Registered Devices */}
          <Card>
            <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
              <div>
                <span>Connected branch devices ({restaurant.devices.filter(d=>d.branchId===branchId).length})</span>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  Connection status and authorized device controls.
                </p>
              </div>
            </div>
            {restaurant.devices.filter(d=>d.branchId===branchId).length === 0 ? (
              <EmptyState title="No terminals registered yet" description="Generate an activation key above to connect POS or Captain devices." />
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Device</th>
                    <th>Branch</th>
                    <th>Status</th>
                    <th>Last Seen</th>
                    <th>Sync Status</th>
                    <th>Device lock</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {restaurant.devices.filter(d=>d.branchId===branchId).map((d) => (
                    <tr key={d.id}>
                      <td style={{ fontWeight: 700 }}>
                        <Link to={`/devices/${d.id}`} className="table-link">
                          {d.type}
                        </Link>
                        <div style={{ fontWeight: 500, fontSize: 11.5, color: 'var(--jv-text-muted)' }}>{d.name ? `${d.name} · ` : ''}ID …{d.id.slice(-6)}</div>
                      </td>
                      <td>{restaurant.branches.find((b) => b.id === d.branchId)?.name || 'Unassigned'}</td>
                      <td><Badge tone={statusTone(d.status)} pulse={d.status === 'ACTIVE'}>{d.status}</Badge></td>
                      <td>{d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleString('en-IN') : 'Never'}</td>
                      <td>
                        {d.syncStatus ? (
                          <Badge tone={d.syncStatus === 'ok' ? 'success' : 'warning'}>{d.syncStatus}</Badge>
                        ) : (
                          <span style={{ color: '#8b93a0', fontSize: 12 }}>Not reported</span>
                        )}
                      </td>
                      <td>
                        {d.isLocked ? (
                          <Badge tone="error">LOCKED</Badge>
                        ) : (
                          <Badge tone="success">UNLOCKED</Badge>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={!canWriteDevices}
                            onClick={() => handleToggleDeviceLock(d.id, Boolean(d.isLocked))}
                          >
                            {d.isLocked ? <Unlock className="w-3.5 h-3.5 mr-1" /> : <Lock className="w-3.5 h-3.5 mr-1" />}
                            <span>{d.isLocked ? 'Unlock' : 'Lock'}</span>
                          </Button>
                          {d.status !== 'REVOKED' && (
                            <Button size="sm" variant="danger" disabled={!canWriteDevices} onClick={() => handleRevokeDevice(d.id, d.type)}>
                              Revoke
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </div>
      )}

      {/* TAB 8: BILLING */}
      {tab === 'billing' && (
        <Card>
          <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
            <div>
              <span>Tax Invoices &amp; Billing Ledger ({invoices?.length || 0})</span>
              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                GST compliant invoices issued for subscription licenses and renewals.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (!invoices) return;
                  exportRowsToCsv(`invoices_${restaurant.name}.csv`, invoices, [
                    { header: 'Invoice Number', value: (i) => i.invoiceNumber },
                    { header: 'Amount', value: (i) => (i.amount / 100).toFixed(2) },
                    { header: 'Tax Amount', value: (i) => (i.taxAmount / 100).toFixed(2) },
                    { header: 'Total', value: (i) => (i.totalAmount / 100).toFixed(2) },
                    { header: 'Status', value: (i) => i.status },
                    { header: 'Due Date', value: (i) => i.dueDate }
                  ]);
                }}
                disabled={!invoices || invoices.length === 0}
              >
                <Download className="w-4 h-4" />
                <span>Export CSV</span>
              </Button>
              <Link to="/billing" className="btn btn-sm btn-accent">
                <Plus className="w-4 h-4" />
                <span>Issue Invoice</span>
              </Link>
            </div>
          </div>
          {!invoices ? (
            <div style={{ padding: 20 }}><SkeletonTable rows={3} cols={5} /></div>
          ) : invoices.length === 0 ? (
            <EmptyState title="No invoices issued for this restaurant" description="Generate an invoice or let subscription renewals trigger automated GST billing." />
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Amount</th>
                  <th>GST (18%)</th>
                  <th>Total</th>
                  <th>Due Date</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td className="mono" style={{ fontWeight: 700 }}>{inv.invoiceNumber}</td>
                    <td>₹{(inv.amount / 100).toLocaleString('en-IN')}</td>
                    <td>₹{(inv.taxAmount / 100).toLocaleString('en-IN')}</td>
                    <td style={{ fontWeight: 800 }}>₹{(inv.totalAmount / 100).toLocaleString('en-IN')}</td>
                    <td>{new Date(inv.dueDate).toLocaleDateString('en-IN')}</td>
                    <td><Badge tone={statusTone(inv.status)}>{inv.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {/* TAB: PAYMENTS */}
      {tab === 'payments' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {payments && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
              <div style={{ padding: 16, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Transactions (this page)</div>
                <div style={{ fontSize: 22, fontWeight: 900, color: 'var(--jv-text)', marginTop: 4 }}>{payments.total}</div>
              </div>
              <div style={{ padding: 16, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Successful Amount</div>
                <div style={{ fontSize: 22, fontWeight: 900, color: 'var(--jv-success-text)', marginTop: 4 }}>
                  ₹{(payments.rows.filter((p) => p.status === 'SUCCESS').reduce((sum, p) => sum + p.amount, 0) / 100).toLocaleString('en-IN')}
                </div>
              </div>
              <div style={{ padding: 16, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Refunded Amount</div>
                <div style={{ fontSize: 22, fontWeight: 900, color: 'var(--jv-accent-text)', marginTop: 4 }}>
                  ₹{(payments.rows.flatMap((p) => p.refunds).filter((r) => r.status === 'SUCCESS').reduce((sum, r) => sum + r.amount, 0) / 100).toLocaleString('en-IN')}
                </div>
              </div>
            </div>
          )}

          <Card>
            <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
              <div>
                <span>Payments &amp; Refunds ({payments?.total ?? 0})</span>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  Real Razorpay-backed payment transactions and refunds for this restaurant.
                </p>
              </div>
            </div>
            <div style={{ padding: '0 22px 14px' }}>
              <FilterTabs<PlatformPayment['status'] | 'ALL'>
                value={paymentsStatusFilter}
                onChange={(val) => { setPaymentsStatusFilter(val); setPaymentsPage(1); }}
                options={[
                  { id: 'ALL', label: 'All' },
                  { id: 'SUCCESS', label: 'Success' },
                  { id: 'FAILED', label: 'Failed' },
                  { id: 'PENDING', label: 'Pending' },
                  { id: 'REFUND_PENDING', label: 'Refund Pending' },
                  { id: 'PARTIALLY_REFUNDED', label: 'Partially Refunded' },
                  { id: 'REFUNDED', label: 'Refunded' }
                ]}
              />
            </div>
            {!payments ? (
              <div style={{ padding: 20 }}><SkeletonTable rows={4} cols={5} /></div>
            ) : payments.rows.length === 0 ? (
              <EmptyState title="No payments yet" description="Real orders and payments from this restaurant's kiosks and POS will appear here." />
            ) : (
              <>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Order</th>
                      <th>Amount</th>
                      <th>Method</th>
                      <th>Status</th>
                      <th>Refunded</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.rows.map((p) => {
                      const refundedAmount = p.refunds.filter((r) => r.status === 'SUCCESS').reduce((sum, r) => sum + r.amount, 0);
                      const expanded = expandedPaymentId === p.id;
                      return (
                        <React.Fragment key={p.id}>
                          <tr>
                            <td style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>
                              {new Date(p.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                            </td>
                            <td className="mono" style={{ fontSize: 12 }}>
                              <button
                                type="button"
                                className="table-link"
                                style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', font: 'inherit' }}
                                onClick={() => setExpandedPaymentId(expanded ? null : p.id)}
                              >
                                {p.order.externalOrderId}
                              </button>
                            </td>
                            <td style={{ fontWeight: 700 }}>₹{(p.amount / 100).toLocaleString('en-IN')}</td>
                            <td>{p.method ?? '—'}</td>
                            <td>
                              <Badge tone={paymentStatusTone(p.status)}>{p.status.replace('_', ' ')}</Badge>
                              {isStalePending(p) && (
                                <div style={{ fontSize: 11, color: 'var(--jv-warning-text)', fontWeight: 700, marginTop: 2 }}>
                                  Stale — never resolved since {new Date(p.createdAt).toLocaleDateString('en-IN')}
                                </div>
                              )}
                            </td>
                            <td>{refundedAmount > 0 ? `₹${(refundedAmount / 100).toLocaleString('en-IN')}` : '—'}</td>
                          </tr>
                          {expanded && (
                            <tr>
                              <td colSpan={6} style={{ background: 'var(--jv-surface-subtle)', padding: '14px 22px', fontSize: 12.5 }}>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24 }}>
                                  <div><strong>Razorpay Order ID:</strong> {p.providerOrderId}</div>
                                  <div><strong>Razorpay Payment ID:</strong> {p.providerPaymentId ?? '—'}</div>
                                  {p.failureReason && <div><strong>Failure Reason:</strong> {p.failureReason}</div>}
                                </div>
                                {p.refunds.length > 0 && (
                                  <div style={{ marginTop: 10 }}>
                                    <strong>Refunds:</strong>
                                    <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                                      {p.refunds.map((r) => (
                                        <li key={r.id}>
                                          ₹{(r.amount / 100).toLocaleString('en-IN')} — <Badge tone={r.status === 'SUCCESS' ? 'success' : r.status === 'FAILED' ? 'error' : 'warning'}>{r.status}</Badge>
                                          {r.reason ? ` — ${r.reason}` : ''}
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
                <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, padding: '14px 22px' }}>
                  <span className="muted" style={{ fontSize: 12.5 }}>Page {payments.page} of {Math.max(1, Math.ceil(payments.total / payments.limit))}</span>
                  <Button size="sm" variant="ghost" disabled={payments.page <= 1} onClick={() => setPaymentsPage((p) => p - 1)}>Prev</Button>
                  <Button size="sm" variant="ghost" disabled={payments.page * payments.limit >= payments.total} onClick={() => setPaymentsPage((p) => p + 1)}>Next</Button>
                </div>
              </>
            )}
          </Card>

        </div>
      )}

      {/* TAB 9: REPORTS & ANALYTICS */}
      {tab === 'reports' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {id && <RestaurantSalesPanel restaurantId={id} />}
          <Card style={{ padding: 22 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: 'var(--jv-text)' }}>
                  Platform billing &amp; fleet
                </h3>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  What JAMANVAAR bills this restaurant (invoice totals include 18% GST; a plan's listed price does not), and the health of its terminals.
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (!id) return;
                  setReportsLoading(true);
                  api
                    .get<RestaurantReport>(`/api/v1/platform/reports/restaurants/${id}`)
                    .then(setReportsData)
                    .finally(() => setReportsLoading(false));
                }}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${reportsLoading ? 'animate-spin' : ''}`} />
                <span>Refresh Analytics</span>
              </Button>
            </div>

            {reportsData ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
                <div style={{ padding: 16, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Total Billed</div>
                  <div style={{ fontSize: 22, fontWeight: 900, color: 'var(--jv-text)', marginTop: 4 }}>
                    ₹{reportsData.metrics.totalBilled.toLocaleString('en-IN')}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--jv-success-text)', marginTop: 2, fontWeight: 600 }}>
                    ₹{reportsData.metrics.collectedRevenue.toLocaleString('en-IN')} collected
                  </div>
                  {(() => {
                    const base = reportsData.metrics.collectedRevenue + reportsData.metrics.outstandingReceivables;
                    const pct = base > 0 ? (reportsData.metrics.collectedRevenue / base) * 100 : 0;
                    return (
                      <div style={{ height: 6, borderRadius: 3, background: 'var(--jv-border)', overflow: 'hidden', marginTop: 8 }} title={`${pct.toFixed(0)}% collected`}>
                        <div style={{ width: `${pct}%`, height: '100%', background: 'var(--jv-success-text)' }} />
                      </div>
                    );
                  })()}
                </div>

                <div style={{ padding: 16, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Outstanding Receivables</div>
                  <div style={{ fontSize: 22, fontWeight: 900, color: 'var(--jv-accent-text)', marginTop: 4 }}>
                    ₹{reportsData.metrics.outstandingReceivables.toLocaleString('en-IN')}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--jv-text-muted)', marginTop: 2 }}>
                    From {reportsData.metrics.totalInvoices} invoice(s)
                  </div>
                </div>

                <div style={{ padding: 16, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Terminal Fleet Health</div>
                  <div style={{ fontSize: 22, fontWeight: 900, color: 'var(--jv-success-text)', marginTop: 4 }}>
                    {reportsData.metrics.onlineDevices} / {reportsData.metrics.devicesCount} Online
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--jv-text-muted)', marginTop: 2 }}>
                    {reportsData.metrics.offlineDevices} offline / standby
                  </div>
                  {reportsData.metrics.devicesCount > 0 && (
                    <div
                      style={{ height: 6, borderRadius: 3, background: 'var(--jv-border)', overflow: 'hidden', marginTop: 8 }}
                      title={`${reportsData.metrics.onlineDevices} of ${reportsData.metrics.devicesCount} terminals online`}
                    >
                      <div style={{ width: `${(reportsData.metrics.onlineDevices / reportsData.metrics.devicesCount) * 100}%`, height: '100%', background: 'var(--jv-success-text)' }} />
                    </div>
                  )}
                </div>

                <div style={{ padding: 16, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Data Resilience</div>
                  <div style={{ fontSize: 22, fontWeight: 900, color: 'var(--jv-text)', marginTop: 4 }}>
                    {reportsData.metrics.backupsCount} Backups
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--jv-text-muted)', marginTop: 2 }}>
                    {reportsData.metrics.syncEventsCount} sync events logged
                  </div>
                </div>
              </div>
            ) : (
              <SkeletonCard rows={3} />
            )}
          </Card>
        </div>
      )}

      {/* TAB 10: AUDIT LOGS */}
      {tab === 'activity' && (
        <Card>
          <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
            <div>
              <span>Enterprise Operational Audit Trail ({activity?.total || 0})</span>
              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                Human-readable chronological activity log for this restaurant tenant.
              </p>
            </div>
            {activity && activity.rows.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  exportRowsToCsv(`audit_logs_${restaurant.name}.csv`, activity.rows, [
                    { header: 'Action', value: (r) => r.action },
                    { header: 'Category', value: (r) => r.category },
                    { header: 'Actor Type', value: (r) => r.actorType },
                    { header: 'Timestamp', value: (r) => r.createdAt }
                  ]);
                }}
              >
                <Download className="w-4 h-4" />
                <span>Export CSV</span>
              </Button>
            )}
          </div>
          {!activity ? (
            <div style={{ padding: 20 }}><SkeletonTable rows={4} cols={4} /></div>
          ) : activity.rows.length === 0 ? (
            <EmptyState title="No audit records yet" description="Operational events for this restaurant will appear here." />
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ minWidth: 320 }}>Event &amp; Activity</th>
                  <th>Category</th>
                  <th>Actor</th>
                  <th>Timestamp</th>
                  <th style={{ textAlign: 'right' }}>Details</th>
                </tr>
              </thead>
              <tbody>
                {activity.rows.map((row) => {
                  const event = formatAuditEvent(row.action, row.category);
                  return (
                    <tr key={row.id}>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="table-link"
                              style={{ fontWeight: 700, fontSize: 13.5, background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' }}
                              onClick={() => setSelectedLog(row)}
                            >
                              {event.title}
                            </button>
                            <span className="mono" style={{ fontSize: 9.5, color: 'var(--jv-text-secondary)', background: 'var(--jv-bg-muted)', padding: '1px 5px', borderRadius: 4, border: '1px solid var(--jv-border)' }}>
                              {row.action}
                            </span>
                          </div>
                          <span style={{ fontSize: 12, color: 'var(--jv-text-secondary)', lineHeight: 1.35 }}>
                            {event.description}
                          </span>
                        </div>
                      </td>
                      <td><span className={`badge badge-${event.badgeTone}`}>{event.category}</span></td>
                      <td><span className="badge badge-accent">{row.actorType}</span></td>
                      <td style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>
                        {new Date(row.createdAt).toLocaleDateString('en-IN', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <Button size="sm" variant="ghost" onClick={() => setSelectedLog(row)}>
                          <Eye className="w-3.5 h-3.5 mr-1" />
                          <span>Inspect</span>
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {/* TAB 11: SUPPORT & DIAGNOSTICS */}
      {tab === 'support' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Card style={{ padding: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: 'var(--jv-text)' }}>
                  Live Diagnostic Telemetry
                </h3>
                <p style={{ margin: 0, fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  Real-time terminal connectivity and tenant operational state.
                </p>
              </div>
              <RefreshButton loading={diagnosticsLoading} onRefresh={refreshDiagnostics} label="Refresh Diagnostics" />
            </div>

            {diagnosticsError && (
              <div className="form-error" style={{ marginBottom: 12 }}>{diagnosticsError}</div>
            )}

            {diagnostics ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                <div style={{ padding: 14, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Tenant Status</div>
                  <div style={{ fontSize: 18, fontWeight: 900, color: 'var(--jv-text)', marginTop: 4 }}>{diagnostics.restaurant.status}</div>
                </div>
                <div style={{ padding: 14, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Online Terminals</div>
                  <div style={{ fontSize: 18, fontWeight: 900, color: 'var(--jv-success-text)', marginTop: 4 }}>
                    {diagnostics.onlineDevicesCount} / {diagnostics.devices.length} Online
                  </div>
                </div>
                <div style={{ padding: 14, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Active Plan Tier</div>
                  <div style={{ fontSize: 18, fontWeight: 900, color: 'var(--jv-accent-text)', marginTop: 4 }}>
                    {diagnostics.activeSubscription?.plan?.name || 'No Active Plan'}
                  </div>
                </div>
                <div style={{ padding: 14, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Branches</div>
                  <div style={{ fontSize: 18, fontWeight: 900, color: 'var(--jv-text)', marginTop: 4 }}>{diagnostics.branches.length}</div>
                </div>
                <div style={{ padding: 14, background: 'var(--jv-surface-subtle)', borderRadius: 10, border: '1px solid var(--jv-border)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Staff &amp; Owners</div>
                  <div style={{ fontSize: 18, fontWeight: 900, color: 'var(--jv-text)', marginTop: 4 }}>{diagnostics.owners.length}</div>
                </div>
              </div>
            ) : (
              <SkeletonCard rows={2} />
            )}
          </Card>

          {diagnostics && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16, alignItems: 'start' }}>
              <Card style={{ padding: 20 }}>
                <h3 style={{ margin: '0 0 4px', fontSize: 14, fontWeight: 800, color: 'var(--jv-text)' }}>Terminal Fleet</h3>
                <p style={{ margin: '0 0 16px', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  Every POS, KDS, Kiosk and admin device this tenant has registered, by connectivity and type.
                </p>
                {diagnostics.devices.length === 0 ? (
                  <EmptyState title="No terminals registered" description="This restaurant has not activated any devices yet." />
                ) : (
                  <div style={{ display: 'flex', gap: 20, alignItems: 'center', flexWrap: 'wrap' }}>
                    {(() => {
                      const total = diagnostics.devices.length;
                      const online = diagnostics.onlineDevicesCount;
                      const pct = total ? Math.round((online / total) * 100) : 0;
                      const r = 42;
                      const circumference = 2 * Math.PI * r;
                      return (
                        <svg width={108} height={108} viewBox="0 0 108 108" style={{ flexShrink: 0 }}>
                          <circle cx={54} cy={54} r={r} fill="none" stroke="var(--jv-border)" strokeWidth={12} />
                          <circle
                            cx={54}
                            cy={54}
                            r={r}
                            fill="none"
                            stroke="var(--jv-success-text)"
                            strokeWidth={12}
                            strokeLinecap="round"
                            strokeDasharray={`${(pct / 100) * circumference} ${circumference}`}
                            transform="rotate(-90 54 54)"
                          />
                          <text x={54} y={50} textAnchor="middle" fontSize={20} fontWeight={900} fill="var(--jv-text)">{pct}%</text>
                          <text x={54} y={66} textAnchor="middle" fontSize={10} fill="var(--jv-text-muted)">online</text>
                        </svg>
                      );
                    })()}
                    <div style={{ flex: 1, minWidth: 180, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {(() => {
                        const byType = diagnostics.devices.reduce<Record<string, { total: number; online: number }>>((acc, d) => {
                          const bucket = (acc[d.type] ??= { total: 0, online: 0 });
                          bucket.total += 1;
                          const isOnline = d.status === 'ACTIVE' && d.lastSeenAt && Date.now() - new Date(d.lastSeenAt).getTime() < 60 * 60 * 1000;
                          if (isOnline) bucket.online += 1;
                          return acc;
                        }, {});
                        const maxCount = Math.max(...Object.values(byType).map((b) => b.total), 1);
                        return Object.entries(byType).map(([type, counts]) => (
                          <div key={type}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 3 }}>
                              <span style={{ fontWeight: 700, color: 'var(--jv-text)' }}>{DEVICE_TYPE_LABELS[type] ?? type}</span>
                              <span className="muted">{counts.online} / {counts.total} online</span>
                            </div>
                            <div style={{ height: 8, borderRadius: 4, background: 'var(--jv-surface-subtle)', overflow: 'hidden', display: 'flex' }}>
                              <div style={{ width: `${(counts.online / maxCount) * 100}%`, background: 'var(--jv-success-text)' }} />
                              <div style={{ width: `${((counts.total - counts.online) / maxCount) * 100}%`, background: 'var(--jv-border)' }} />
                            </div>
                          </div>
                        ));
                      })()}
                    </div>
                  </div>
                )}
              </Card>

              <Card style={{ padding: 20 }}>
                <h3 style={{ margin: '0 0 4px', fontSize: 14, fontWeight: 800, color: 'var(--jv-text)' }}>Recent Platform Activity</h3>
                <p style={{ margin: '0 0 16px', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  The last events recorded for this tenant across sign-ins, licensing and terminals.
                </p>
                {diagnostics.recentAudits.length === 0 ? (
                  <EmptyState title="No recent activity" description="Operational events for this restaurant will appear here." />
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {diagnostics.recentAudits.slice(0, 8).map((a) => {
                      const event = formatAuditEvent(a.action, a.category);
                      return (
                        <div key={a.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                          <span style={{ width: 8, height: 8, borderRadius: '50%', marginTop: 6, flexShrink: 0, background: AUDIT_DOT_COLORS[event.badgeTone] ?? 'var(--jv-text-light)' }} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--jv-text)' }}>{event.title}</div>
                            <div style={{ fontSize: 11, color: 'var(--jv-text-muted)' }}>{relativeTime(a.createdAt)}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            </div>
          )}
        </div>
      )}

      {/* TAB 12: BACKUP & RECOVERY */}
      {tab === 'backups' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {id && backups && !backupsError && <DataBackup key={id} id={id} backups={backups} write={canWriteOps}/>}
          <Card>
            <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
              <div>
                <span>Backup history {backupsError ? '' : `(${backups?.length ?? 0})`}</span>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  Daily copies are kept for 30 days and weekly copies for 90 days. Open a cloud copy to check which records reached the server before it was saved.
                </p>
              </div>
              {!backupsError && (
                <Button
                  variant="accent"
                  onClick={handleTriggerManualBackup}
                  disabled={triggeringBackup || !canWriteOps}
                >
                  <HardDrive className={`w-4 h-4 mr-1 ${triggeringBackup ? 'animate-spin' : ''}`} />
                  <span>{triggeringBackup ? 'Triggering…' : 'Back up now'}</span>
                </Button>
              )}
            </div>

            {backups === null ? (
              <div style={{ padding: 22 }}><SkeletonTable rows={3} cols={5} /></div>
            ) : backupsError ? (
              <EmptyState
                title="Your role does not have access to this area"
                description={backupsError}
              />
            ) : backups.length === 0 ? (
              <EmptyState
                title="No backups recorded yet"
                description="Click Back up now above to generate an immediate encrypted snapshot of this tenant's orders, menu, and configuration."
              />
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Created At</th>
                    <th>Method</th>
                    <th>Cadence</th>
                    <th>Size</th>
                    <th>Status</th>
                    <th>Integrity Verification</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {backups.map((b) => {
                    const isVerifying = verifyingBackupId === b.id;
                    const isRestoring = restoringBackupId === b.id;
                    const isDownloadingPdf = downloadingPdfId === b.id;
                    return (
                      <tr key={b.id}>
                        <td>
                          <div style={{ fontWeight: 700 }}>{new Date(b.createdAt).toLocaleString('en-IN')}</div>
                          <div className="mono muted" style={{ fontSize: 11 }}>{b.id}</div>
                        </td>
                        <td><Badge tone="neutral">{b.device?.type || (b.sourceKind==='CLOUD'?'Cloud':b.sourceKind||b.method)}</Badge><div className="muted">{b.method}</div></td>
                        <td>{b.cadence ? <Badge tone={b.cadence === 'WEEKLY' ? 'warning' : 'neutral'}>{b.cadence}</Badge> : <span className="muted">—</span>}</td>
                        <td>{(b.sizeBytes / 1024).toFixed(1)} KB</td>
                        <td>
                          <Badge tone={b.status === 'COMPLETED' ? 'success' : 'error'}>
                            {b.status}
                          </Badge>
                        </td>
                        <td>
                          {b.verificationStatus === 'VERIFIED' ? (
                            <Badge tone="success">✓ SHA-256 VERIFIED</Badge>
                          ) : (
                            <Badge tone={b.verificationStatus === 'CORRUPT' ? 'error' : 'neutral'}>{b.verificationStatus === 'CORRUPT' ? 'CORRUPT' : 'UNCHECKED'}</Badge>
                          )}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleVerifyBackup(b.id)}
                              disabled={isVerifying}
                            >
                              <ShieldCheck className="w-3.5 h-3.5 mr-1" />
                              <span>{isVerifying ? 'Checking…' : 'Verify'}</span>
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handlePreviewRestore(b.id)}
                              disabled={isRestoring}
                            >
                              <RefreshCw className="w-3.5 h-3.5 mr-1" />
                              <span>{isRestoring ? 'Previewing…' : 'Preview restore'}</span>
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleDownloadPdf(b.id)}
                              disabled={isDownloadingPdf || b.status !== 'COMPLETED' || b.verificationStatus === 'CORRUPT' || !canWriteOps}
                              title={
                                !canWriteOps
                                  ? "Downloading this report requires write access — it contains the restaurant's full data (staff, customers, orders)."
                                  : b.verificationStatus === 'CORRUPT'
                                  ? "This snapshot's stored file is missing or damaged and cannot be rendered — trigger a fresh snapshot instead."
                                  : isDownloadingPdf ? 'Generating PDF…' : 'Download as a readable PDF report'
                              }
                            >
                              <FileText className="w-3.5 h-3.5 mr-1" />
                              <span>{isDownloadingPdf ? 'Generating…' : 'PDF'}</span>
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </Card>
        </div>
      )}

      {/* MODALS */}
      {modal === 'edit' && (
        <EditRestaurantModal
          restaurant={restaurant}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
            load();
          }}
        />
      )}
      {modal === 'branch' && (
        <CreateBranchModal
          restaurantId={restaurant.id}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
            load();
          }}
        />
      )}
      {modal === 'activation' && (
        <GenerateActivationKeyModal
          restaurantId={restaurant.id}
          initialBranchId={branchId}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
            load();
          }}
        />
      )}
      {modal === 'extend' && activeSub && (
        <ExtendSubscriptionModal
          subscription={activeSub}
          restaurantName={restaurant.name}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            setModal(null);
            showToast(message);
            load();
          }}
        />
      )}
      {modal === 'subscription' && (
        activeSub ? (
          <ChangePlanModal
            subscription={{ ...activeSub, restaurant: { id: restaurant.id, name: restaurant.name, status: restaurant.status } }}
            onClose={() => setModal(null)}
            onSaved={() => {
              setModal(null);
              load();
            }}
          />
        ) : (
          <AssignSubscriptionModal
            restaurantId={restaurant.id}
            onClose={() => setModal(null)}
            onSaved={() => {
              setModal(null);
              load();
            }}
          />
        )
      )}

      {/* Impersonate Owner Modal — requires an operator-entered reason before minting the token
          (security-audit: the backend already demands one, but the old code sent a hardcoded
          string, so the permanent audit record never reflected what was actually being
          investigated). */}
      {impersonateModalOpen && owner && (
        <Modal title={`Impersonate ${owner.fullName}`} onClose={() => setImpersonateModalOpen(false)}>
          <form onSubmit={handleImpersonateOwner} className="modal-form">
            <p className="muted" style={{ fontSize: 13, margin: '0 0 12px 0' }}>
              Mints a 15-minute tenant-owner access token for <strong>{owner.email}</strong>, usable as a Bearer
              token against tenant-scoped endpoints. This bypasses the restaurant's suspended state if applicable and
              is recorded in the audit log with the reason below.
            </p>
            <div className="field">
              <label>Reason *</label>
              <input
                type="text"
                value={impersonateReason}
                onChange={(e) => setImpersonateReason(e.target.value)}
                placeholder="e.g. Investigating ticket #1234 — payout stuck in PENDING"
                required
                autoFocus
              />
            </div>
            <div className="modal-actions" style={{ marginTop: 16 }}>
              <Button type="button" variant="ghost" onClick={() => setImpersonateModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="accent" disabled={impersonating || !impersonateReason.trim() || !canWriteRestaurants}>
                {impersonating ? 'Minting…' : 'Mint Impersonation Token'}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {deleteModalOpen && restaurant && (
        <Modal title={`Delete "${restaurant.name}"?`} onClose={() => setDeleteModalOpen(false)}>
          <form onSubmit={handleDeleteRestaurant} className="modal-form">
            <p className="muted" style={{ fontSize: 13, margin: '0 0 12px 0' }}>
              This immediately blocks every terminal login, cloud backup and order sync for this restaurant, the same
              as suspending, and removes it from every normal list and search. Nothing is erased — branches, orders,
              invoices and staff all stay exactly as they are, and a Platform Owner or Super Admin can restore it in
              full at any time from Restaurants &gt; Deleted.
            </p>
            <div className="field">
              {/* security-audit high: reason used to be optional with no other safeguard, for an
                  action that blocks every terminal at once -- now required. */}
              <label>Reason *</label>
              <input
                type="text"
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="e.g. Owner requested closure — restaurant shut down"
                required
                autoFocus
              />
            </div>
            <div className="modal-actions" style={{ marginTop: 16 }}>
              <Button type="button" variant="ghost" onClick={() => setDeleteModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="danger" disabled={deleting || !deleteReason.trim() || !canWriteRestaurants}>
                {deleting ? 'Deleting…' : 'Delete Restaurant'}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {/* Reset Password Modal */}
      {resetPasswordUser && (
        <Modal
          title={`Reset Password for ${resetPasswordUser.name}`}
          onClose={() => setResetPasswordUser(null)}
        >
          <form onSubmit={handleResetPasswordSubmit} className="modal-form">
            <p className="muted" style={{ fontSize: 13, margin: '0 0 12px 0' }}>
              Enter a new secure password for <strong>{resetPasswordUser.email}</strong>. This immediately updates the PostgreSQL credentials and marks the account as ACTIVE.
              {/* security-audit high: this used to give no indication the owner would (or wouldn't)
                  find out -- a changed password is indistinguishable from an account takeover
                  unless the account holder is told. An email now goes to them automatically. */}
              {' '}The owner is emailed that their password was reset, so this isn't silent.
            </p>

            {resetPasswordError && (
              <div role="alert" className="page-error" style={{ marginBottom: 12 }}>
                {resetPasswordError}
              </div>
            )}

            <div className="field">
              <label>New Password *</label>
              <input
                type="text"
                className="mono"
                value={newPasswordInput}
                onChange={(e) => { setNewPasswordInput(e.target.value); setResetPasswordError(null); }}
                placeholder="At least 10 characters, with a letter and a number or symbol"
                required
                autoFocus
              />
            </div>

            <div className="field">
              <label>Reason *</label>
              <input
                type="text"
                value={resetPasswordReason}
                onChange={(e) => { setResetPasswordReason(e.target.value); setResetPasswordError(null); }}
                placeholder="e.g. Owner locked out, verified by phone — ticket #1234"
                required
              />
            </div>

            <div className="modal-actions" style={{ marginTop: 16 }}>
              <Button type="button" variant="ghost" onClick={() => setResetPasswordUser(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={resettingPassword || newPasswordInput.trim().length < 10 || !resetPasswordReason.trim() || !canWriteRestaurants}>
                {resettingPassword ? 'Saving…' : 'Set New Password'}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {tab === 'menu' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <Card>
            <div className="detail-card-title" style={{ padding: '18px 22px 0' }}>
              <div>
                <span>Menu ({menu ? menu.items.length : 0} dishes, {menu ? menu.categories.length : 0} categories)</span>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--jv-text-muted)' }}>
                  Upload this restaurant's menu directly, on the owner's behalf. It reaches POS, Captain, KDS and Kiosk
                  the same way a Restaurant Admin upload does.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <RefreshButton loading={menuLoading} onRefresh={loadMenu} />
                <Button variant="ghost" onClick={handleDownloadMenuCsvTemplate}>
                  <Download className="w-4 h-4 mr-1" />
                  <span>Download Template</span>
                </Button>
                <input ref={menuCsvInputRef} type="file" accept=".csv,text/csv" onChange={handleMenuCsvFile} style={{ display: 'none' }} />
                <Button variant="accent" onClick={() => menuCsvInputRef.current?.click()} disabled={menuImporting}>
                  <Upload className="w-4 h-4 mr-1" />
                  <span>{menuImporting ? 'Importing…' : 'Upload CSV'}</span>
                </Button>
              </div>
            </div>

            <div style={{ padding: '18px 22px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '14px 16px',
                  background: 'var(--jv-surface-subtle)',
                  borderRadius: 10,
                  border: '1px solid var(--jv-border)',
                  marginBottom: 16
                }}
              >
                <div>
                  <div style={{ fontWeight: 800, fontSize: 13, color: 'var(--jv-text)' }}>Restaurant Admin self-upload</div>
                  <div style={{ fontSize: 12, color: 'var(--jv-text-muted)', marginTop: 2 }}>
                    {menu?.selfUploadEnabled === false
                      ? "This restaurant's own admin currently cannot upload their own menu CSV. Only Super Admin can."
                      : 'The restaurant admin may upload their own menu CSV from Restaurant Admin → Menu & Catalog.'}
                  </div>
                </div>
                <Button variant={menu?.selfUploadEnabled === false ? 'accent' : 'ghost'} onClick={handleToggleMenuPermission} disabled={!menu || menuPermissionSaving || !canWriteCatalog}>
                  {menuPermissionSaving ? 'Saving…' : menu?.selfUploadEnabled === false ? 'Allow Self-Upload' : 'Revoke Self-Upload'}
                </Button>
              </div>

              {menuLoading && !menu ? (
                <SkeletonCard rows={4} />
              ) : !menu || menu.items.length === 0 ? (
                <EmptyState
                  title="This restaurant has no menu yet"
                  description="Upload a CSV to give it one — it reaches every terminal automatically."
                />
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
                  {menu.items.slice(0, 60).map((it) => (
                    <div key={it.externalId} style={{ padding: 12, background: 'var(--jv-surface-card)', border: '1px solid var(--jv-border)', borderRadius: 10 }}>
                      <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--jv-text)' }}>{String(it.payload.name ?? it.externalId)}</div>
                      <div style={{ fontSize: 11, color: 'var(--jv-text-muted)', marginTop: 2 }}>
                        {it.payload.price != null ? '₹' + it.payload.price : ''} {it.payload.dietaryType ? '· ' + it.payload.dietaryType : ''}
                      </div>
                    </div>
                  ))}
                  {menu.items.length > 60 && (
                    <div style={{ padding: 12, color: 'var(--jv-text-muted)', fontSize: 12, alignSelf: 'center' }}>
                      +{menu.items.length - 60} more dish(es)
                    </div>
                  )}
                </div>
              )}
            </div>
          </Card>
        </div>
      )}

      {/* Audit Log Detail Modal */}
      {selectedLog && (
        <Modal
          title="Operational Audit Event Details"
          onClose={() => setSelectedLog(null)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontWeight: 800, fontSize: 16, color: 'var(--jv-text)' }}>
                {formatAuditEvent(selectedLog.action, selectedLog.category).title}
              </span>
              <span className="mono" style={{ fontSize: 11, background: 'var(--jv-bg-muted)', padding: '2px 8px', borderRadius: 4 }}>
                {selectedLog.action}
              </span>
            </div>

            <p style={{ margin: 0, fontSize: 13, color: 'var(--jv-text-secondary)' }}>
              {formatAuditEvent(selectedLog.action, selectedLog.category).description}
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, background: 'var(--jv-surface-subtle)', padding: 12, borderRadius: 8, fontSize: 12 }}>
              <div><strong>Category:</strong> {selectedLog.category}</div>
              <div><strong>Actor Type:</strong> {selectedLog.actorType}</div>
              <div><strong>Actor ID:</strong> <span className="mono">{selectedLog.actorId || '—'}</span></div>
              <div><strong>Timestamp:</strong> {new Date(selectedLog.createdAt).toLocaleString('en-IN')}</div>
            </div>

            {selectedLog.metadata && (
              <div>
                <span style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--jv-text-muted)' }}>
                  Event Payload &amp; Details
                </span>
                <pre style={{ background: '#0B253A', color: '#e2e8f0', padding: 12, borderRadius: 8, fontSize: 11, overflowX: 'auto', marginTop: 4 }}>
                  {JSON.stringify(selectedLog.metadata, null, 2)}
                </pre>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
              <Button variant="primary" size="sm" onClick={() => setSelectedLog(null)}>
                Close
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Restore Preview Modal */}
      {restorePreview && (
        <Modal
          title="Staging Restore Preview"
          onClose={() => setRestorePreview(null)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--jv-text-secondary)' }}>
              Safe staging preview dry-run: this inspection validates the backup archive structure without overwriting production records.
            </p>
            <pre style={{ background: '#0B253A', color: '#e2e8f0', padding: 12, borderRadius: 8, fontSize: 11, overflowX: 'auto' }}>
              {JSON.stringify(restorePreview, null, 2)}
            </pre>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
              <Button variant="primary" size="sm" onClick={() => setRestorePreview(null)}>
                Done
              </Button>
            </div>
          </div>
        </Modal>
      )}

      <ConfirmModal
        isOpen={impactPrompt !== null}
        title={`Disable ${impactPrompt ? APP_CODE_LABELS[impactPrompt.appCode] : ''}?`}
        message={impactPrompt?.message.replace(' Resend with acknowledgeDeviceImpact: true to confirm.', '') ?? ''}
        confirmLabel="Disable anyway"
        tone="danger"
        onConfirm={() => {
          const p = impactPrompt;
          setImpactPrompt(null);
          if (p) void handleToggleApplication(p.appCode, false, true);
        }}
        onClose={() => setImpactPrompt(null)}
      />

      {/* Confirm Dialog */}
      {confirmAction && (
        <ConfirmModal
          isOpen={true}
          title={confirmAction.title}
          message={confirmAction.message}
          tone={confirmAction.tone}
          confirmLabel={confirmAction.confirmLabel}
          isPending={actionPending}
          onConfirm={executeConfirmedAction}
          onClose={() => setConfirmAction(null)}
        />
      )}
    </div>
  );
}
