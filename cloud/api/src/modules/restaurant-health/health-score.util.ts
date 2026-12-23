/**
 * Pure scoring function for the Restaurant Health & Risk board (Super Admin feature request:
 * "churn/risk radar" + "restaurant health score"). Takes signals already aggregated from existing
 * tables (Device, Subscription, RestaurantPaymentConnection, SupportTicket, SyncConflict) -- no new
 * table, no duplicated source of truth. Kept pure and DB-free so it is unit-testable without a
 * database.
 */
export interface HealthSignals {
  subscriptionStatus: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED' | null;
  /** null = restaurant has no payment connection row at all (hasn't set one up yet). */
  bankVerificationStatus: 'NOT_ADDED' | 'PENDING' | 'VERIFIED' | 'REJECTED' | null;
  activeDeviceCount: number;
  /** Devices counted as unhealthy: offline or never_seen, out of activeDeviceCount. */
  unhealthyDeviceCount: number;
  openSupportTickets: number;
  pendingSyncConflicts: number;
}

export type HealthTone = 'healthy' | 'watch' | 'at_risk';

export interface HealthScoreFactor {
  /** Which signal this is, so the UI can link straight to the page that would fix it. */
  category: 'subscription' | 'billing' | 'devices' | 'support' | 'sync';
  label: string;
  points: number;
}

export interface HealthResult {
  score: number;
  tone: HealthTone;
  reasons: string[];
  /** Every deduction that went into the score, even the ones with no reasons[] entry (a
   *  restaurant that's just never added a payment connection loses 5 points silently today --
   *  this is what the "why" was always missing for it; see the board's score-breakdown view). */
  breakdown: HealthScoreFactor[];
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function computeHealthScore(signals: HealthSignals): HealthResult {
  let score = 100;
  const reasons: string[] = [];
  const breakdown: HealthScoreFactor[] = [];

  switch (signals.subscriptionStatus) {
    case 'SUSPENDED':
    case 'EXPIRED': {
      score -= 40;
      const label = `Subscription ${signals.subscriptionStatus.toLowerCase()}`;
      reasons.push(label);
      breakdown.push({ category: 'subscription', label, points: -40 });
      break;
    }
    case 'PAST_DUE':
      score -= 25;
      reasons.push('Subscription payment past due');
      breakdown.push({ category: 'subscription', label: 'Subscription payment past due', points: -25 });
      break;
    case 'TRIAL':
      score -= 5;
      reasons.push('Still on trial');
      breakdown.push({ category: 'subscription', label: 'Still on trial', points: -5 });
      break;
    case null:
      score -= 20;
      reasons.push('No active subscription');
      breakdown.push({ category: 'subscription', label: 'No active subscription', points: -20 });
      break;
    case 'ACTIVE':
      break;
  }

  if (signals.bankVerificationStatus === 'NOT_ADDED' || signals.bankVerificationStatus === null) {
    score -= 5;
    breakdown.push({ category: 'billing', label: 'No payout bank account added yet', points: -5 });
  } else if (signals.bankVerificationStatus === 'REJECTED') {
    score -= 15;
    reasons.push('Bank verification rejected');
    breakdown.push({ category: 'billing', label: 'Bank verification rejected', points: -15 });
  } else if (signals.bankVerificationStatus === 'PENDING') {
    score -= 8;
    reasons.push('Bank verification pending');
    breakdown.push({ category: 'billing', label: 'Bank verification pending', points: -8 });
  }

  if (signals.activeDeviceCount > 0) {
    const unhealthyRatio = clamp(signals.unhealthyDeviceCount / signals.activeDeviceCount, 0, 1);
    const devicePenalty = Math.round(unhealthyRatio * 30);
    if (devicePenalty > 0) {
      score -= devicePenalty;
      const label = `${signals.unhealthyDeviceCount}/${signals.activeDeviceCount} terminals offline or unseen`;
      reasons.push(label);
      breakdown.push({ category: 'devices', label, points: -devicePenalty });
    }
  }

  if (signals.openSupportTickets > 1) {
    const ticketPenalty = Math.min(20, (signals.openSupportTickets - 1) * 5);
    score -= ticketPenalty;
    const label = `${signals.openSupportTickets} open support tickets`;
    reasons.push(label);
    breakdown.push({ category: 'support', label, points: -ticketPenalty });
  }

  if (signals.pendingSyncConflicts > 0) {
    const conflictPenalty = Math.min(20, signals.pendingSyncConflicts * 5);
    score -= conflictPenalty;
    const label = `${signals.pendingSyncConflicts} unresolved sync conflicts`;
    reasons.push(label);
    breakdown.push({ category: 'sync', label, points: -conflictPenalty });
  }

  score = clamp(Math.round(score), 0, 100);
  const tone: HealthTone = score >= 80 ? 'healthy' : score >= 50 ? 'watch' : 'at_risk';
  return { score, tone, reasons, breakdown };
}
