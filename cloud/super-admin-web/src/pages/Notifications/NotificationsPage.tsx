import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { NotificationExtras, NotificationSeverity, PlatformNotification } from '../../api/types';
import { EmptyState, Badge, Button, Card, FilterTabs, PageHeader, type BadgeTone } from '../../components/ui';
import { Pager } from '../../components/Pager';
import { RefreshButton } from '../../components/RefreshButton';
import { usePagedList } from '../../hooks/usePagedList';
import { absoluteTime, relativeTime } from '../../lib/relativeTime';
import { allCategories, categoryForType } from '../../lib/notificationCategory';
import '../../components/shared.css';
import '../../components/notifications.css';

type ReadFilter = 'ALL' | 'UNREAD';
type SeverityFilter = 'ALL' | NotificationSeverity;

const TYPE_LABELS: Record<string, string> = {
  SUBSCRIPTION_EXPIRING: 'Subscription',
  BACKUP_FAILED: 'Backup',
  INVOICE_OVERDUE: 'Invoice',
  DEVICES_OFFLINE: 'Terminals offline',
  KEYS_EXPIRING: 'Activation keys',
  SYNC_FAILING: 'Sync',
  RESTAURANT_SUSPENDED: 'Suspended',
  WHATSAPP_CONNECTION_LOCKED: 'WhatsApp connector',
  TICKET_CREATED: 'New ticket',
  TICKET_ASSIGNED: 'Ticket assigned',
  TICKET_COMMENT: 'Ticket reply'
};
const SEVERITY_TONE: Record<NotificationSeverity, BadgeTone> = { CRITICAL: 'error', WARNING: 'warning', INFO: 'neutral' };

/** Restaurant name or "Platform-wide", preserving the order each first appears in. */
function groupByRestaurant(items: PlatformNotification[]): Array<{ key: string; label: string; items: PlatformNotification[] }> {
  const groups: Array<{ key: string; label: string; items: PlatformNotification[] }> = [];
  const byKey = new Map<string, { key: string; label: string; items: PlatformNotification[] }>();
  for (const n of items) {
    const key = n.restaurantId ?? '__platform__';
    const label = n.restaurantId ? n.restaurantName ?? n.restaurantId : 'Platform-wide';
    let group = byKey.get(key);
    if (!group) {
      group = { key, label, items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(n);
  }
  return groups;
}

export function NotificationsPage() {
  const navigate = useNavigate();
  const [readFilter, setReadFilter] = useState<ReadFilter>('UNREAD');
  const [severity, setSeverity] = useState<SeverityFilter>('ALL');
  const [type, setType] = useState('');
  const [showResolved, setShowResolved] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const list = usePagedList<PlatformNotification, NotificationExtras>(
    '/api/v1/platform/notifications',
    {
      unread: readFilter === 'UNREAD' ? 'true' : '',
      severity: severity === 'ALL' ? '' : severity,
      type,
      includeResolved: showResolved ? 'true' : ''
    },
    25
  );
  const counts = list.extra?.severityCounts;
  const groups = groupByRestaurant(list.items);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  async function open(n: PlatformNotification) {
    // Navigation proceeds either way — the record is still worth opening — but a failed
    // read-ack used to vanish silently, leaving the notification wrongly marked unread with
    // no indication anything went wrong and no way to retry short of reopening it.
    if (!n.read) {
      try {
        await api.post(`/api/v1/platform/notifications/${n.id}/read`, {});
      } catch (err) {
        showToast(err instanceof ApiError ? `Could not mark as read: ${err.message}` : 'Could not mark as read — it may still show as unread.');
      }
    }
    navigate(n.link);
  }

  async function markAll() {
    try {
      await api.post('/api/v1/platform/notifications/read-all', {});
      list.reload();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not mark all as read. Please retry.');
    }
  }

  async function snooze(n: PlatformNotification, days: number) {
    try {
      await api.post(`/api/v1/platform/notifications/${n.id}/snooze`, { days });
      showToast(`Snoozed for ${days} day${days === 1 ? '' : 's'} — it reappears then if it's still unresolved.`);
      list.reload();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not snooze this notification.');
    }
  }

  return (
    <div className="page-container">
      {toast && <div className="floating-toast" role="alert">{toast}</div>}
      <PageHeader
        title="Notifications"
        subtitle="Things that need attention across restaurants: expiring subscriptions, failed backups, overdue invoices, terminals gone quiet. Each opens the exact record."
        actions={
          <>
            <RefreshButton onRefresh={list.reload} loading={list.loading} />
            <Button variant="ghost" onClick={markAll} disabled={!list.extra || list.extra.unreadCount === 0}>
              Mark all read
            </Button>
          </>
        }
      />

      <div className="toolbar">
        <FilterTabs<ReadFilter>
          value={readFilter}
          onChange={setReadFilter}
          options={[
            { id: 'UNREAD', label: 'Unread', count: list.extra?.unreadCount },
            { id: 'ALL', label: 'All' }
          ]}
        />
        <FilterTabs<SeverityFilter>
          value={severity}
          onChange={setSeverity}
          options={[
            { id: 'ALL', label: 'Any severity' },
            { id: 'CRITICAL', label: 'Critical', count: counts?.CRITICAL },
            { id: 'WARNING', label: 'Warning', count: counts?.WARNING },
            { id: 'INFO', label: 'Info', count: counts?.INFO }
          ]}
        />
        <select aria-label="Type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {allCategories().map((cat) => {
            const typesInCategory = Object.entries(TYPE_LABELS).filter(([value]) => categoryForType(value).id === cat.id);
            if (typesInCategory.length === 0) return null;
            return (
              <optgroup key={cat.id} label={cat.label}>
                {typesInCategory.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </optgroup>
            );
          })}
        </select>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
          Include resolved (history)
        </label>
      </div>

      {list.error && <div className="page-error" role="alert">{list.error}</div>}

      {list.items.length === 0 && !list.loading ? (
        <Card>
          <EmptyState
            title={readFilter === 'UNREAD' ? 'You are all caught up' : 'No notifications yet'}
            description="New ones appear here when something needs attention."
          />
        </Card>
      ) : (
        groups.map((group) => (
          <Card key={group.key} style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--jv-text-secondary)', padding: '10px 14px 6px', textTransform: 'uppercase', letterSpacing: '0.02em' }}>
              {group.label}
            </div>
            {group.items.map((n) => (
              <div key={n.id} className={`notif-page-item${n.read ? '' : ' unread'}`} style={{ cursor: 'default' }}>
                <button type="button" onClick={() => open(n)} style={{ all: 'unset', display: 'flex', alignItems: 'center', flex: 1, gap: 10, cursor: 'pointer', minWidth: 0 }}>
                  <span className={`notif-dot ${n.severity.toLowerCase()}`} aria-label={n.severity.toLowerCase()} />
                  <span className="notif-item-text" style={{ flex: 1, minWidth: 0 }}>
                    <span className="notif-item-title">{n.title}</span>
                    {n.body && <span className="notif-item-body">{n.body}</span>}
                  </span>
                </button>
                <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                  <span className="muted" style={{ fontSize: 11 }}>{categoryForType(n.type).label}</span>
                  <Badge tone={n.resolvedAt ? 'success' : SEVERITY_TONE[n.severity]}>{n.resolvedAt ? 'Resolved' : TYPE_LABELS[n.type] ?? n.type}</Badge>
                  <span className="notif-item-time" title={absoluteTime(n.createdAt)}>{relativeTime(n.createdAt)}</span>
                  {n.snoozedUntil && <span className="muted" style={{ fontSize: 11 }}>Snoozed until {absoluteTime(n.snoozedUntil)}</span>}
                </span>
                {!n.resolvedAt && (
                  <select
                    aria-label="Snooze"
                    value=""
                    onChange={(e) => {
                      const days = Number(e.target.value);
                      if (days) void snooze(n, days);
                    }}
                    style={{ height: 30, fontSize: 12, borderRadius: 6, border: '1px solid var(--jv-border-hover)' }}
                  >
                    <option value="">Snooze…</option>
                    <option value="1">1 day</option>
                    <option value="3">3 days</option>
                    <option value="7">7 days</option>
                  </select>
                )}
              </div>
            ))}
          </Card>
        ))
      )}
      <Pager page={list.page} pageSize={list.pageSize} total={list.total} totalPages={list.totalPages} onPage={list.setPage} loading={list.loading} />
    </div>
  );
}
