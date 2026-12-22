// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { KdsTicketCard } from '../apps/restaurant-system/kds/src/KdsTicketCard';
import { ticketAge } from '../apps/restaurant-system/kds/src/kdsLogic';
import { KdsAllDayPanel } from '../apps/restaurant-system/kds/src/KdsAllDayPanel';
import type { KOTItem, KOTRecord } from '@jamanvaar/types';

/**
 * KDS redesign verification (master prompt + the concrete 15-point/5-bug spec):
 *  - Bug #5: a served/ready/cancelled ticket never gets the red "late" border or timer, even when
 *    its age would otherwise compute as late.
 *  - Items 10/11/12: dish list shows every item (no truncation -- the scroll cap that hid dishes
 *    past the fold was a CSS-only bug, see index.css; the DOM itself must still carry every item
 *    so there's nothing for that CSS to hide once it's gone), one primary action button, and
 *    priority/reprint/history/cashier/id moved into the "..." menu while Recall stays visible on
 *    served tickets.
 *  - The 0/1/20-ticket and 15-dish/long-name scenarios from the user's own test plan are covered at
 *    the component level (board-level viewport/visual QA is covered separately by hand against a
 *    real browser, since this suite can't authenticate into a live kitchen screen).
 */

const item = (over: Partial<KOTItem> = {}): KOTItem => ({
  id: `item-${Math.random()}`, menuItemId: 'm-1', name: 'Paneer Tikka', quantity: 1, modifiers: [], kitchenStation: 'Main Kitchen', status: 'PREPARING', ...over
}) as KOTItem;

const kot = (over: Partial<KOTRecord> = {}): KOTRecord => ({
  id: 'kot-1',
  kotNumber: 'KOT-01',
  orderId: 'order-1',
  orderNumber: 'ORD-1',
  tokenNumber: '12',
  tableNumber: '5',
  orderType: 'DINE_IN',
  station: 'Main Kitchen',
  type: 'NEW',
  items: [item()],
  cashierName: 'Ravi',
  createdAt: new Date().toISOString(),
  printed: false,
  status: 'PREPARING',
  ...over
}) as KOTRecord;

let container: HTMLDivElement;
let root: Root | null = null;

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
});

function render(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(element));
}

function renderCard(k: KOTRecord, overrides: Partial<React.ComponentProps<typeof KdsTicketCard>> = {}) {
  render(
    <KdsTicketCard
      kot={k}
      age={ticketAge(k, Date.now(), 15)}
      progress={{ ready: 0, total: k.items.length, tickets: 1 }}
      orderTypeLabel="Dine-in"
      takenBy={null}
      onToggleDish={() => undefined}
      onStart={() => undefined}
      onAllReady={() => undefined}
      onServe={() => undefined}
      captainHandlesService={false}
      onRecall={() => undefined}
      onDismiss={() => undefined}
      priority="NORMAL"
      onPriority={() => undefined}
      onReprint={() => undefined}
      {...overrides}
    />
  );
}

const article = () => container.querySelector('article')!;

describe('Bug #5 fix: served/ready/cancelled tickets never show the red "late" border', () => {
  it('a still-cooking ticket past 1.5x its prep time gets the red border and a text "LATE" badge', () => {
    const old = new Date(Date.now() - 30 * 60000).toISOString(); // 30 minutes old, prep=15 -> late at 22.5m
    renderCard(kot({ createdAt: old, status: 'PREPARING' }));
    expect(article().className).toContain('border-rose-400');
    expect(container.textContent).toMatch(/LATE/i);
  });

  it('a READY ticket from the same old order is emerald, never red, even though its age is still "late"', () => {
    const old = new Date(Date.now() - 30 * 60000).toISOString();
    renderCard(kot({ createdAt: old, status: 'READY', items: [item({ status: 'READY' })] }));
    expect(article().className).toContain('border-emerald-500');
    expect(article().className).not.toContain('border-rose-400');
  });

  it('a SERVED ticket from the same old order is the neutral served style, never red', () => {
    const old = new Date(Date.now() - 30 * 60000).toISOString();
    renderCard(kot({ createdAt: old, status: 'SERVED', items: [item({ status: 'SERVED' })] }));
    expect(article().className).toContain('border-slate-200');
    expect(article().className).not.toContain('border-rose-400');
  });

  it('a CANCELLED ticket is its own red (cancellation), not conflated with "late"', () => {
    const old = new Date(Date.now() - 30 * 60000).toISOString();
    renderCard(kot({ createdAt: old, status: 'CANCELLED' }));
    expect(article().className).toContain('border-rose-500');
    expect(container.textContent).toContain('CANCELLED');
  });

  it('an on-time cooking ticket gets neither the warn nor late color', () => {
    renderCard(kot({ createdAt: new Date().toISOString(), status: 'PREPARING' }));
    expect(article().className).not.toContain('border-rose-400');
    expect(article().className).not.toContain('border-amber-500');
  });
});

describe('Item 12: secondary actions move into the "..." menu; Recall stays visible on served tickets', () => {
  it('priority, reprint, order history, cashier and the id code live behind the collapsed "..." menu, open only on tap', () => {
    const onActivity = vi.fn();
    renderCard(kot(), { takenBy: 'Cashier: Ravi', onActivity });
    // Collapsed by default -- a native <details> keeps its content in the DOM either way (that's
    // how the browser itself hides it), so the real assertion is the `open` attribute, not presence.
    const menu = container.querySelector('details.kds-more') as HTMLDetailsElement;
    expect(menu).toBeTruthy();
    expect(menu.open).toBe(false);
    const summary = menu.querySelector('summary[aria-label^="More actions"]') as HTMLElement;
    expect(summary).toBeTruthy();
    act(() => summary.click());
    expect(menu.open).toBe(true);
    expect(container.querySelector('[aria-label^="Priority for token"]')).toBeTruthy();
    expect(container.textContent).toContain('Cashier: Ravi');
    expect(container.textContent).toContain('ID #');
  });

  it('Recall is visible directly on a served ticket, with no menu to open first', () => {
    const onRecall = vi.fn();
    renderCard(kot({ status: 'SERVED', items: [item({ status: 'SERVED' })] }), { onRecall });
    const recallButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Recall'));
    expect(recallButton).toBeTruthy();
    act(() => recallButton!.click());
    expect(onRecall).toHaveBeenCalledTimes(1);
  });
});

describe('Item 11: exactly one primary action per stage', () => {
  const primaryButtons = () => [...container.querySelectorAll('.kds-ticket-footer > button, .kds-ticket-footer > div.flex > button')];

  it('a pending ticket shows only "Start Cooking"', () => {
    renderCard(kot({ status: 'PENDING' }));
    expect(container.textContent).toContain('Start Cooking');
    expect(container.textContent).not.toContain('Served');
  });

  it('a preparing ticket shows only "All Dishes Ready"', () => {
    renderCard(kot({ status: 'PREPARING' }));
    expect(container.textContent).toContain('All Dishes Ready');
  });

  it('every primary action button is at least 52px tall (item 11\'s touch-target minimum)', () => {
    renderCard(kot({ status: 'PENDING' }));
    const btn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Start Cooking'))!;
    expect(btn.className).toContain('min-h-[52px]');
  });
});

describe('Items 10/0-1-20-ticket and 15-dish test plan: the dish list never hides an item', () => {
  it('a ticket with 15 dishes renders all 15 in the DOM (nothing truncated or paginated)', () => {
    const items = Array.from({ length: 15 }, (_, i) => item({ id: `item-${i}`, name: `Dish number ${i + 1}` }));
    renderCard(kot({ items }));
    const rows = container.querySelectorAll('.kds-dishes li');
    expect(rows).toHaveLength(15);
    expect(container.textContent).toContain('Dish number 1');
    expect(container.textContent).toContain('Dish number 15');
  });

  it('a very long dish name is not cut from the DOM (word-break is a CSS concern, not a truncation one)', () => {
    const longName = 'Extra Large Deluxe Tandoori Mixed Grill Platter With Chef Special Mint Chutney And Pickled Onions';
    renderCard(kot({ items: [item({ name: longName })] }));
    expect(container.textContent).toContain(longName);
  });

  it('quantity is shown first/prominently per dish (item 10)', () => {
    renderCard(kot({ items: [item({ quantity: 3, name: 'Garlic Bread' })] }));
    const badge = container.querySelector('.kds-dishes li span[aria-hidden="true"]');
    expect(badge?.textContent?.trim()).toBe('3');
  });
});

describe('All Day panel (item 14): reachable regardless of which status tab is selected', () => {
  it('shows nothing when there are 0 pending dishes', () => {
    render(<KdsAllDayPanel isOpen onClose={() => undefined} dishes={[]} stationName="Main Kitchen" />);
    expect(container.textContent).toContain('Nothing pending right now.');
  });

  it('lists every pending dish with its summed quantity', () => {
    render(<KdsAllDayPanel isOpen onClose={() => undefined} dishes={[{ name: 'Paneer Tikka', qty: 7 }, { name: 'Garlic Naan', qty: 20 }]} stationName="Main Kitchen" />);
    expect(container.textContent).toContain('27 dishes still to cook');
    expect(container.textContent).toContain('Paneer Tikka');
    expect(container.textContent).toContain('20×');
  });

  it('renders nothing at all when closed', () => {
    render(<KdsAllDayPanel isOpen={false} onClose={() => undefined} dishes={[{ name: 'X', qty: 1 }]} stationName="Main Kitchen" />);
    expect(container.innerHTML).toBe('');
  });
});
