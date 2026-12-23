import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestPlatformUser, platformLogin } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';
import { SupportTicketsService } from '../src/modules/support-tickets/support-tickets.service';

/**
 * security-audit (Phase 5): "ticket auto-assign, SLA escalation, bulk assign, duplicate merging".
 */
describe('Tickets: auto-assign, SLA escalation, bulk assign, duplicate merge', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const password = 'correct-horse-battery-staple';
  const emails = { me: `tk2-me-${stamp}@example.com`, mate: `tk2-mate-${stamp}@example.com` };
  let meToken: string;
  let meId: string;
  let mateId: string;
  const createdTickets: string[] = [];

  const api = (method: 'get' | 'post' | 'patch', url: string, token = meToken) => request(app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`);
  const make = async (body: object) => {
    const res = await api('post', '/api/v1/support-tickets').send({ subject: 'Printer offline', description: 'The kitchen printer is offline', ...body });
    if (res.status === 201) createdTickets.push(res.body.id);
    return res;
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const me = await createTestPlatformUser(prisma, { email: emails.me, password, role: 'SUPPORT_ADMIN' });
    const mate = await createTestPlatformUser(prisma, { email: emails.mate, password, role: 'SUPPORT_ADMIN' });
    meId = me.id;
    mateId = mate.id;
    meToken = (await platformLogin(app, emails.me, password)).body.accessToken;
  }, 90_000);

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.supportTicket.deleteMany({ where: { id: { in: createdTickets } } }));
    await prisma.platformUser.deleteMany({ where: { email: { in: [emails.me, emails.mate] } } });
    await app.close();
  });

  describe('auto-assign', () => {
    it('a ticket created with assignedToId omitted gets a real assignee, not left unassigned', async () => {
      const res = await make({});
      expect(res.status).toBe(201);
      expect(res.body.assignedToId).toBeTruthy();
    });

    it('a ticket created with assignedToId explicitly null stays genuinely unassigned', async () => {
      const res = await make({ assignedToId: null });
      expect(res.status).toBe(201);
      expect(res.body.assignedToId).toBeNull();
    });

    it('never picks someone with more open tickets than the current minimum among eligible teammates', async () => {
      // Load mate up with several open tickets so they are no longer at (or near) the minimum.
      for (let i = 0; i < 4; i++) await make({ assignedToId: mateId, subject: `Load ${i}` });

      const svc = app.get(SupportTicketsService);
      const picked = await svc.pickAutoAssignee();
      expect(picked).toBeTruthy();

      const eligibleRoles = ['PLATFORM_OWNER', 'SUPER_ADMIN', 'SUPPORT_ADMIN'] as const;
      const candidates = await prisma.platformUser.findMany({ where: { status: 'ACTIVE', role: { in: [...eligibleRoles] } }, select: { id: true } });
      const counts = await prisma.runAsPlatform((tx) =>
        tx.supportTicket.groupBy({
          by: ['assignedToId'],
          where: { assignedToId: { in: candidates.map((c) => c.id) }, status: { in: ['OPEN', 'IN_PROGRESS'] } },
          _count: { _all: true }
        })
      );
      const countById = new Map(counts.map((c) => [c.assignedToId as string, c._count._all]));
      const minCount = Math.min(...candidates.map((c) => countById.get(c.id) ?? 0));
      expect(countById.get(picked as string) ?? 0).toBe(minCount);
      // mate, now with 4 open tickets, must not be the one picked while anyone else sits lower.
      if (minCount < 4) expect(picked).not.toBe(mateId);
    });
  });

  describe('SLA escalation', () => {
    it('bumps a breached MEDIUM ticket to HIGH with a fresh SLA clock, and notifies its assignee', async () => {
      const created = await make({ priority: 'MEDIUM', assignedToId: meId, subject: 'SLA escalation test medium' });
      await prisma.runAsPlatform((tx) => tx.supportTicket.update({ where: { id: created.body.id }, data: { slaDueAt: new Date(Date.now() - 3600_000) } }));

      const svc = app.get(SupportTicketsService);
      const result = await svc.escalateOverdue();
      expect(result.escalated).toBeGreaterThanOrEqual(1);

      const after = (await api('get', `/api/v1/support-tickets/${created.body.id}`)).body;
      expect(after.priority).toBe('HIGH');
      expect(new Date(after.slaDueAt).getTime()).toBeGreaterThan(Date.now());
      expect(after.events.map((e: { type: string }) => e.type)).toContain('SLA_ESCALATED');

      const notif = await api('get', '/api/v1/platform/notifications').query({ page: 1, type: 'TICKET_SLA_BREACHED' });
      expect(notif.body.items.some((n: { link: string }) => n.link === `/tickets?open=${created.body.id}`)).toBe(true);
    });

    it('a ticket already at URGENT stays URGENT and is not escalated again, but is re-flagged', async () => {
      const created = await make({ priority: 'URGENT', assignedToId: meId, subject: 'SLA escalation test urgent' });
      await prisma.runAsPlatform((tx) => tx.supportTicket.update({ where: { id: created.body.id }, data: { slaDueAt: new Date(Date.now() - 3600_000) } }));

      const svc = app.get(SupportTicketsService);
      await svc.escalateOverdue();
      const after = (await api('get', `/api/v1/support-tickets/${created.body.id}`)).body;
      expect(after.priority).toBe('URGENT');
      expect(after.events.some((e: { type: string }) => e.type === 'SLA_ESCALATED')).toBe(false);

      // Running it again the same day does not create a second notification (day-deduped).
      const before = (await api('get', '/api/v1/platform/notifications').query({ page: 1, pageSize: 100, type: 'TICKET_SLA_BREACHED' })).body.items.length;
      await svc.escalateOverdue();
      const afterCount = (await api('get', '/api/v1/platform/notifications').query({ page: 1, pageSize: 100, type: 'TICKET_SLA_BREACHED' })).body.items.length;
      expect(afterCount).toBe(before);
    });

    it('a ticket not yet past its SLA is left alone', async () => {
      const created = await make({ priority: 'LOW', assignedToId: meId, subject: 'Not overdue yet' });
      const svc = app.get(SupportTicketsService);
      await svc.escalateOverdue();
      const after = (await api('get', `/api/v1/support-tickets/${created.body.id}`)).body;
      expect(after.priority).toBe('LOW');
    });
  });

  describe('bulk assign', () => {
    it('assigns every listed ticket to the given teammate in one call', async () => {
      const a = await make({ subject: 'Bulk A' });
      const b = await make({ subject: 'Bulk B' });
      const res = await api('post', '/api/v1/support-tickets/bulk-assign').send({ ticketIds: [a.body.id, b.body.id], assignedToId: mateId });
      expect(res.status).toBe(201);
      expect(res.body.updated).toBe(2);
      expect(res.body.failed).toEqual([]);

      expect((await api('get', `/api/v1/support-tickets/${a.body.id}`)).body.assignedToId).toBe(mateId);
      expect((await api('get', `/api/v1/support-tickets/${b.body.id}`)).body.assignedToId).toBe(mateId);
    });

    it('a nonexistent id in the batch fails on its own without blocking the rest', async () => {
      const a = await make({ subject: 'Bulk C' });
      const fakeId = '00000000-0000-0000-0000-000000000000';
      const res = await api('post', '/api/v1/support-tickets/bulk-assign').send({ ticketIds: [a.body.id, fakeId], assignedToId: meId });
      expect(res.status).toBe(201);
      expect(res.body.updated).toBe(1);
      expect(res.body.failed).toHaveLength(1);
      expect(res.body.failed[0].id).toBe(fakeId);
      expect((await api('get', `/api/v1/support-tickets/${a.body.id}`)).body.assignedToId).toBe(meId);
    });

    it('rejects assigning to someone who cannot log in', async () => {
      const a = await make({ subject: 'Bulk D' });
      const res = await api('post', '/api/v1/support-tickets/bulk-assign').send({ ticketIds: [a.body.id], assignedToId: '00000000-0000-0000-0000-000000000000' });
      expect(res.status).toBe(400);
    });
  });

  describe('duplicate merge', () => {
    it('closes the duplicate, cross-links both tickets, and leaves nothing deleted', async () => {
      const original = await make({ subject: 'Printer jam (original)' });
      const duplicate = await make({ subject: 'Printer jam (duplicate)' });

      const res = await api('post', '/api/v1/support-tickets/merge').send({ sourceId: duplicate.body.id, targetId: original.body.id });
      expect(res.status).toBe(201);
      expect(res.body.id).toBe(original.body.id);

      const sourceAfter = (await api('get', `/api/v1/support-tickets/${duplicate.body.id}`)).body;
      expect(sourceAfter.status).toBe('CLOSED');
      expect(sourceAfter.events.map((e: { type: string }) => e.type)).toContain('MERGED_INTO');
      expect(sourceAfter.comments.some((c: { body: string }) => c.body.includes('duplicate of'))).toBe(true);

      const targetAfter = (await api('get', `/api/v1/support-tickets/${original.body.id}`)).body;
      expect(targetAfter.events.map((e: { type: string }) => e.type)).toContain('MERGED_FROM');
      expect(targetAfter.comments.some((c: { body: string }) => c.body.includes('merged into this ticket'))).toBe(true);
    });

    it('rejects merging a ticket into itself', async () => {
      const a = await make({ subject: 'Self merge test' });
      const res = await api('post', '/api/v1/support-tickets/merge').send({ sourceId: a.body.id, targetId: a.body.id });
      expect(res.status).toBe(400);
    });

    it('rejects merging an already-closed ticket', async () => {
      const a = await make({ subject: 'Already closed A' });
      const b = await make({ subject: 'Already closed B' });
      await api('patch', `/api/v1/support-tickets/${a.body.id}`).send({ status: 'CLOSED' });
      const res = await api('post', '/api/v1/support-tickets/merge').send({ sourceId: a.body.id, targetId: b.body.id });
      expect(res.status).toBe(400);
    });

    it('404s for a nonexistent ticket on either side', async () => {
      const a = await make({ subject: 'Merge 404 test' });
      const fakeId = '00000000-0000-0000-0000-000000000000';
      expect((await api('post', '/api/v1/support-tickets/merge').send({ sourceId: fakeId, targetId: a.body.id })).status).toBe(404);
      expect((await api('post', '/api/v1/support-tickets/merge').send({ sourceId: a.body.id, targetId: fakeId })).status).toBe(404);
    });
  });
});
