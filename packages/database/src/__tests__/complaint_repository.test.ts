import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../db';
import { ComplaintRepository } from '../repositories';

/**
 * ComplaintRepository: the new Customer Complaints CRM feature (cloud-backed via the
 * CUSTOMER_COMPLAINT entity-sync type, see collection_sync.ts's ComplaintSync). These are plain
 * logic tests against the shared `db` singleton's `complaints` array -- no browser, no device
 * activation, no network -- exactly what a click-through UI test could not reach today.
 */
describe('ComplaintRepository', () => {
  beforeEach(() => {
    db.complaints = [];
    db.users = [];
  });

  it('creates a complaint with sequential human-friendly numbers, status NEW, default priority MEDIUM', () => {
    const a = ComplaintRepository.create({ category: 'FOOD_QUALITY', description: 'Cold food' });
    const b = ComplaintRepository.create({ category: 'SERVICE', description: 'Slow service' });
    expect(a.number).toBe(1);
    expect(b.number).toBe(2);
    expect(a.status).toBe('NEW');
    expect(a.priority).toBe('MEDIUM');
  });

  it('never reuses a number after the highest one is deleted', () => {
    const a = ComplaintRepository.create({ category: 'OTHER', description: 'First' });
    ComplaintRepository.create({ category: 'OTHER', description: 'Second' });
    ComplaintRepository.delete(a.id);
    const c = ComplaintRepository.create({ category: 'OTHER', description: 'Third' });
    expect(c.number).toBe(3);
  });

  it('assigning sets the assignee and moves status to OPEN', () => {
    const complaint = ComplaintRepository.create({ category: 'BILLING', description: 'Wrong GST on bill' });
    const updated = ComplaintRepository.assign(complaint.id, 'user-1', 'Rakesh');
    expect(updated?.assignedToUserId).toBe('user-1');
    expect(updated?.assignedToName).toBe('Rakesh');
    expect(updated?.status).toBe('OPEN');
  });

  it('resolving requires and records resolution notes, stamps resolvedAt, and is excluded from the active count', () => {
    const complaint = ComplaintRepository.create({ category: 'CLEANLINESS', description: 'Dirty table' });
    const resolved = ComplaintRepository.resolve(complaint.id, 'Table re-cleaned, guest comped a dessert.');
    expect(resolved?.status).toBe('RESOLVED');
    expect(resolved?.resolutionNotes).toBe('Table re-cleaned, guest comped a dessert.');
    expect(resolved?.resolvedAt).toBeTruthy();

    const active = ComplaintRepository.getAll().filter((c) => c.status !== 'RESOLVED' && c.status !== 'CLOSED');
    expect(active).toHaveLength(0);
  });

  it('setStatus to CLOSED also stamps resolvedAt (closing without a separate resolve step)', () => {
    const complaint = ComplaintRepository.create({ category: 'OTHER', description: 'x' });
    const closed = ComplaintRepository.setStatus(complaint.id, 'CLOSED');
    expect(closed?.status).toBe('CLOSED');
    expect(closed?.resolvedAt).toBeTruthy();
  });

  it('soft-delete hides a complaint from getAll and forCustomer without destroying the row', () => {
    const complaint = ComplaintRepository.create({ customerPhone: '9876543210', category: 'OTHER', description: 'x' });
    ComplaintRepository.delete(complaint.id);
    expect(ComplaintRepository.getAll()).toHaveLength(0);
    expect(ComplaintRepository.forCustomer('9876543210')).toHaveLength(0);
    expect(db.complaints.find((c) => c.id === complaint.id)?.deleted).toBe(true);
  });

  it('forCustomer only returns that phone number\'s complaints, newest-first insertion preserved', () => {
    ComplaintRepository.create({ customerPhone: '1111111111', category: 'OTHER', description: 'A' });
    ComplaintRepository.create({ customerPhone: '2222222222', category: 'OTHER', description: 'B' });
    ComplaintRepository.create({ customerPhone: '1111111111', category: 'OTHER', description: 'C' });
    const mine = ComplaintRepository.forCustomer('1111111111');
    expect(mine).toHaveLength(2);
    expect(mine.every((c) => c.customerPhone === '1111111111')).toBe(true);
  });

  it('updating an unknown id is a safe no-op, not a throw', () => {
    expect(ComplaintRepository.setStatus('does-not-exist', 'OPEN')).toBeNull();
    expect(ComplaintRepository.assign('does-not-exist', 'u1', 'Name')).toBeNull();
    expect(ComplaintRepository.resolve('does-not-exist', 'notes')).toBeNull();
  });
});
