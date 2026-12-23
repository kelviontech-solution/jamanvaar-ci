import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { HealthScoreFactor, RestaurantHealthBoard, RestaurantHealthRow } from '../../api/types';
import { Badge, BadgeTone, Button, Card, EmptyState, ErrorState, SearchBar } from '../../components/ui';
import { AlertTriangle, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import '../../components/shared.css';

const TONE_META: Record<RestaurantHealthRow['tone'], { label: string; badge: BadgeTone }> = {
  healthy: { label: 'Healthy', badge: 'success' },
  watch: { label: 'Watch', badge: 'warning' },
  at_risk: { label: 'At risk', badge: 'error' }
};

/** Only categories a restaurant-detail tab actually exists for -- sync conflicts have no
 *  per-restaurant tab (only the platform-wide Sync Monitor), so there's no honest deep link
 *  to offer for that one; the general "View" action still gets there. */
const CATEGORY_TAB: Partial<Record<HealthScoreFactor['category'], { tab: string; label: string }>> = {
  subscription: { tab: 'subscription', label: 'Subscription' },
  billing: { tab: 'billing', label: 'Billing' },
  devices: { tab: 'devices', label: 'Devices' },
  support: { tab: 'support', label: 'Support' }
};

type FilterTone = 'ALL' | RestaurantHealthRow['tone'];

export function RestaurantHealthPage() {
  const [board, setBoard] = useState<RestaurantHealthBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [toneFilter, setToneFilter] = useState<FilterTone>('ALL');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleExpanded = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  function load() {
    setLoading(true);
    setError(null);
    api
      .get<RestaurantHealthBoard>('/api/v1/platform/dashboard/restaurant-health')
      .then(setBoard)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load restaurant health'))
      .finally(() => setLoading(false));
  }

  useEffect(load, []);

  const filtered = useMemo(() => {
    if (!board) return [];
    const q = search.trim().toLowerCase();
    return board.restaurants.filter((r) => {
      if (toneFilter !== 'ALL' && r.tone !== toneFilter) return false;
      if (q && !r.name.toLowerCase().includes(q) && !(r.city ?? '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [board, search, toneFilter]);

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Restaurant Health &amp; Risk</h1>
          <p className="page-subtitle">
            Every restaurant scored from its own subscription, bank verification, terminal uptime, open
            tickets, and sync conflicts — so trouble shows up here before a restaurant has to call you.
          </p>
        </div>
        <Button variant="ghost" onClick={load}>
          <RefreshCw className="w-4 h-4 mr-1" /> Refresh
        </Button>
      </div>

      {error && <ErrorState message={error} onRetry={load} />}

      {!error && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16, marginBottom: 20 }}>
            <Card>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Healthy</span>
              <div style={{ fontSize: 24, fontWeight: 900, color: 'var(--jv-success-text)', marginTop: 4 }}>
                {board ? board.summary.healthy : '—'}
              </div>
            </Card>
            <Card>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>Watch</span>
              <div style={{ fontSize: 24, fontWeight: 900, color: '#b45309', marginTop: 4 }}>
                {board ? board.summary.watch : '—'}
              </div>
            </Card>
            <Card>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--jv-text-muted)', textTransform: 'uppercase' }}>At risk</span>
              <div style={{ fontSize: 24, fontWeight: 900, color: 'var(--jv-error-text)', marginTop: 4 }}>
                {board ? board.summary.atRisk : '—'}
              </div>
            </Card>
          </div>

          <Card>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
              <SearchBar value={search} onChange={setSearch} placeholder="Search by restaurant or city…" />
              <div style={{ display: 'flex', gap: 8 }}>
                {(['ALL', 'at_risk', 'watch', 'healthy'] as FilterTone[]).map((t) => (
                  <Button key={t} size="sm" variant={toneFilter === t ? 'primary' : 'ghost'} onClick={() => setToneFilter(t)}>
                    {t === 'ALL' ? 'All' : TONE_META[t].label}
                  </Button>
                ))}
              </div>
            </div>

            {loading ? (
              <div style={{ padding: 48, textAlign: 'center', color: 'var(--jv-text-light)' }}>Loading…</div>
            ) : filtered.length === 0 ? (
              <EmptyState
                icon={<AlertTriangle className="w-8 h-8" />}
                title="No restaurants match"
                description="Nothing to show for this filter. Try a different search or tone."
                action={<Button variant="ghost" onClick={() => { setSearch(''); setToneFilter('ALL'); }}>Clear search</Button>}
              />
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, tableLayout: 'fixed' }}>
                  <thead>
                    <tr style={{ borderBottom: '2px solid var(--jv-border-subtle)', textAlign: 'left', color: 'var(--jv-text-muted)' }}>
                      <th style={{ padding: '12px 14px', width: '20%' }}>Restaurant</th>
                      <th style={{ padding: '12px 14px', width: '9%' }}>Score</th>
                      <th style={{ padding: '12px 14px', width: '12%' }}>Status</th>
                      <th style={{ padding: '12px 14px', width: '37%' }}>Why</th>
                      <th style={{ padding: '12px 14px', width: '22%', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((r) => {
                      const isOpen = expanded.has(r.restaurantId);
                      const categoriesPresent = [...new Set(r.breakdown.map((f) => f.category))];
                      return (
                        <Fragment key={r.restaurantId}>
                          <tr style={{ borderBottom: isOpen ? 'none' : '1px solid var(--jv-border-subtle)' }}>
                            <td style={{ padding: '14px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              <Link to={`/restaurants/${r.restaurantId}`} className="table-link" style={{ fontWeight: 700 }}>
                                {r.name}
                              </Link>
                              {r.city && <div style={{ color: 'var(--jv-text-muted)', fontSize: 11 }}>{r.city}</div>}
                            </td>
                            <td style={{ padding: '14px', fontWeight: 800 }}>
                              {r.breakdown.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => toggleExpanded(r.restaurantId)}
                                  aria-expanded={isOpen}
                                  aria-label={`${isOpen ? 'Hide' : 'Show'} score breakdown for ${r.name}`}
                                  style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: 'none', border: 'none', cursor: 'pointer', fontWeight: 800, fontSize: 13, color: 'var(--jv-text)', padding: 0 }}
                                >
                                  {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                  {r.score}
                                </button>
                              ) : (
                                r.score
                              )}
                            </td>
                            <td style={{ padding: '14px' }}>
                              <Badge tone={TONE_META[r.tone].badge}>{TONE_META[r.tone].label}</Badge>
                            </td>
                            <td style={{ padding: '14px', color: 'var(--jv-text-muted)', whiteSpace: 'normal', wordBreak: 'break-word' }}>
                              {r.reasons.length === 0 ? '—' : r.reasons.join(' · ')}
                            </td>
                            <td style={{ padding: '14px', textAlign: 'right' }}>
                              <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                {categoriesPresent
                                  .map((cat) => CATEGORY_TAB[cat])
                                  .filter((meta): meta is { tab: string; label: string } => !!meta)
                                  .map((meta) => (
                                    <Link key={meta.tab} to={`/restaurants/${r.restaurantId}?tab=${meta.tab}`} className="btn btn-ghost btn-sm">
                                      {meta.label}
                                    </Link>
                                  ))}
                              </div>
                            </td>
                          </tr>
                          {isOpen && (
                            <tr style={{ borderBottom: '1px solid var(--jv-border-subtle)' }}>
                              <td colSpan={5} style={{ padding: '0 14px 14px', background: 'var(--jv-surface-subtle)' }}>
                                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--jv-text-secondary)', textTransform: 'uppercase', margin: '8px 0 6px' }}>
                                  Score breakdown (starts at 100)
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  {r.breakdown.map((f, i) => (
                                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                                      <span>{f.label}</span>
                                      <span style={{ fontWeight: 700, color: 'var(--jv-error-text)' }}>{f.points}</span>
                                    </div>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
