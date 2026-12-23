import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ActivationKeysService } from '../activation-keys/activation-keys.service';
import { permissionsForRole, PlatformRoleName, ROLE_ACCESS } from '../../common/rbac/access';
import { Prisma, PlatformUser, TicketPriority, TicketStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { PlatformNotificationsService } from '../platform-notifications/platform-notifications.service';
import { AttachmentDto, BulkAssignDto, CreateTicketDto, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TICKET, MergeTicketDto, UpdateTicketDto } from './dto/ticket.dto';

export const SLA_HOURS: Record<TicketPriority, number> = {
  URGENT: 4,
  HIGH: 24,
  MEDIUM: 72,
  LOW: 168
};

const PRIORITY_ESCALATION: Record<TicketPriority, TicketPriority | null> = {
  LOW: 'MEDIUM',
  MEDIUM: 'HIGH',
  HIGH: 'URGENT',
  URGENT: null
};

const ticketNumber = (n: number) => `TKT-${String(n).padStart(6, '0')}`;

const TICKET_INCLUDE = {
  assignedTo: { select: { id: true, fullName: true, email: true } },
  createdBy: { select: { id: true, fullName: true, email: true } },
  restaurant: { select: { id: true, name: true } }
} as const;

/** Attachment rows without their (large) file bytes. */
export const ATTACHMENT_META = { id: true, fileName: true, mimeType: true, sizeBytes: true, uploadedByType: true, uploadedByName: true, createdAt: true } as const;

export type TicketActor = { type: 'PLATFORM' | 'RESTAURANT'; name: string };

/**
 * Evolves the Support page from search+diagnostics-only into a real
 * lightweight ticketing view — previously every support interaction was a
 * one-off audited action (resend invite, revoke device) with no persistent
 * record of the underlying issue, no assignment, and no SLA tracking.
 */
@Injectable()
export class SupportTicketsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: PlatformNotificationsService,
    private readonly keys: ActivationKeysService
  ) {}

  async issueKioskKey(ticketId:string,actor:PlatformUser) {
    if(permissionsForRole(actor.role as PlatformRoleName).devices!=='write')throw new ForbiddenException('Device provisioning permission is required.');
    return this.prisma.runAsPlatform(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'ticket-kiosk-key:'+ticketId}))`;
      const ticket=await tx.supportTicket.findUnique({where:{id:ticketId},include:{events:true}});
      if(!ticket?.restaurantId||!ticket.branchId||ticket.source!=='RESTAURANT'||ticket.category!=='ONBOARDING')throw new BadRequestException('A restaurant kiosk request with an assigned branch is required.');
      const issued=ticket.events.find(e=>e.type==='KIOSK_KEY_ISSUED');
      if(issued)return {alreadyIssued:true,keyId:issued.toValue,code:null};
      if(['RESOLVED','CLOSED'].includes(ticket.status))throw new BadRequestException('Reopen the request before issuing a key.');
      const request=ticket.events.find(e=>e.type==='KIOSK_ACTIVATION_REQUEST');
      // Existing requests remain supported, but never infer a device type from arbitrary ticket text.
      if(!request&&ticket.subject!=='Kiosk activation key')throw new BadRequestException('This is not a kiosk activation request.');
      const name=request?JSON.parse(request.toValue||'{}').terminalName:undefined;
      const key=await this.keys.generate({restaurantId:ticket.restaurantId,branchId:ticket.branchId,allowedDeviceType:'KIOSK',label:name||`Kiosk request ${ticket.number}`,expiresAt:new Date(Date.now()+7*86400000)},actor,tx);
      await tx.ticketEvent.create({data:{ticketId,type:'KIOSK_KEY_ISSUED',actorName:actor.fullName,toValue:key.id}});
      await tx.supportTicket.update({where:{id:ticketId},data:{status:'IN_PROGRESS'}});
      await this.audit.log({actorType:'PLATFORM',actorId:actor.id,restaurantId:ticket.restaurantId,action:'KIOSK_SUPPORT_KEY_ISSUED',category:'ACTIVATION',details:{ticketId,keyId:key.id,branchId:ticket.branchId}},tx);
      return {alreadyIssued:false,keyId:key.id,code:key.code};
    });
  }

  /**
   * Every team member sees every ticket; the views narrow it. `my-work` is what the logged-in
   * member has to do today: assigned to them, still open or in progress, most urgent SLA first
   * (overdue ones sort to the top because their due time is earliest).
   */
  list(
    actor: PlatformUser,
    filters: {
      status?: TicketStatus;
      restaurantId?: string;
      assignedToId?: string;
      view?: string;
      search?: string;
      page?: number;
      limit?: number;
    }
  ) {
    const OPEN: TicketStatus[] = ['OPEN', 'IN_PROGRESS'];
    const where: Prisma.SupportTicketWhereInput = {
      status: filters.status,
      restaurantId: filters.restaurantId,
      assignedToId: filters.assignedToId
    };
    switch (filters.view) {
      case 'mine':
        where.assignedToId = actor.id;
        break;
      case 'my-work':
        where.assignedToId = actor.id;
        where.status = { in: OPEN };
        break;
      case 'unassigned':
        where.assignedToId = null;
        break;
      case 'created-by-me':
        where.createdById = actor.id;
        break;
      case 'from-restaurants':
        where.source = 'RESTAURANT';
        break;
      case 'overdue':
        where.status = { in: OPEN };
        where.slaDueAt = { lt: new Date() };
        break;
    }
    if (filters.search?.trim()) {
      const q = filters.search.trim();
      const asNumber = Number(q.replace(/^tkt-?/i, ''));
      where.OR = [
        { subject: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        ...(Number.isInteger(asNumber) && asNumber > 0 ? [{ number: asNumber }] : [])
      ];
    }

    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    const page = Math.max(filters.page ?? 1, 1);
    return this.prisma.runAsPlatform((tx) =>
      tx.supportTicket.findMany({
        where,
        include: TICKET_INCLUDE,
        orderBy: filters.view === 'my-work' || filters.view === 'overdue' ? [{ slaDueAt: 'asc' }] : [{ status: 'asc' }, { slaDueAt: 'asc' }],
        take: limit,
        skip: (page - 1) * limit
      })
    );
  }

  /** The counts behind the tabs, computed by the database (the page used to count in the browser). */
  async summary(actor: PlatformUser) {
    const OPEN: TicketStatus[] = ['OPEN', 'IN_PROGRESS'];
    return this.prisma.runAsPlatform(async (tx) => {
      const [all, mine, unassigned, createdByMe, overdue, fromRestaurants, grouped] = await Promise.all([
        tx.supportTicket.count(),
        tx.supportTicket.count({ where: { assignedToId: actor.id, status: { in: OPEN } } }),
        tx.supportTicket.count({ where: { assignedToId: null, status: { in: OPEN } } }),
        tx.supportTicket.count({ where: { createdById: actor.id } }),
        tx.supportTicket.count({ where: { status: { in: OPEN }, slaDueAt: { lt: new Date() } } }),
        tx.supportTicket.count({ where: { source: 'RESTAURANT', status: { in: OPEN } } }),
        tx.supportTicket.groupBy({ by: ['assignedToId'], where: { status: { in: OPEN }, assignedToId: { not: null } }, _count: { _all: true } })
      ]);
      const users = await tx.platformUser.findMany({
        where: { id: { in: grouped.map((g) => g.assignedToId as string) } },
        select: { id: true, fullName: true }
      });
      const byAssignee = grouped
        .map((g) => ({
          userId: g.assignedToId as string,
          name: users.find((u) => u.id === g.assignedToId)?.fullName ?? 'Unknown',
          openCount: g._count._all
        }))
        .sort((a, b) => b.openCount - a.openCount);
      return { all, mine, unassigned, createdByMe, overdue, fromRestaurants, byAssignee };
    });
  }

  /**
   * Ticket auto-assign: a ticket created with no explicit assignee used to sit in the
   * "Unassigned" queue until a human happened to notice it there. Picks whoever on the team
   * can actually work tickets (support: 'write') and currently has the fewest open ones --
   * a simple load balance, not a round-robin that ignores how much is already on someone's
   * plate. Returns null only if there is nobody eligible at all (e.g. a brand-new platform
   * with no SUPPORT_ADMIN/SUPER_ADMIN/PLATFORM_OWNER yet activated).
   */
  async pickAutoAssignee(): Promise<string | null> {
    const eligibleRoles = (Object.keys(ROLE_ACCESS) as PlatformRoleName[]).filter((r) => ROLE_ACCESS[r].support === 'write');
    return this.prisma.runAsPlatform(async (tx) => {
      const candidates = await tx.platformUser.findMany({
        where: { status: 'ACTIVE', role: { in: eligibleRoles } },
        select: { id: true },
        orderBy: { createdAt: 'asc' }
      });
      if (candidates.length === 0) return null;
      const counts = await tx.supportTicket.groupBy({
        by: ['assignedToId'],
        where: { assignedToId: { in: candidates.map((c) => c.id) }, status: { in: ['OPEN', 'IN_PROGRESS'] } },
        _count: { _all: true }
      });
      const countById = new Map(counts.map((c) => [c.assignedToId as string, c._count._all]));
      candidates.sort((a, b) => (countById.get(a.id) ?? 0) - (countById.get(b.id) ?? 0));
      return candidates[0].id;
    });
  }

  /**
   * SLA escalation: a ticket past its slaDueAt used to just sit in the "overdue" filter view,
   * visible only to whoever happened to open it. Run by the scheduler: every OPEN/IN_PROGRESS
   * ticket past its SLA gets bumped one priority tier (LOW->MEDIUM->HIGH->URGENT), with a fresh
   * SLA clock for that new tier, a CRITICAL notification to its assignee (or the whole eligible
   * team if unassigned), and a recorded event -- so a breach that keeps being ignored climbs on
   * its own instead of staying invisible at its original priority forever. A ticket already at
   * URGENT has nowhere further to escalate to; it instead gets a daily repeat of the same
   * CRITICAL nudge (deduped by day) for as long as it stays open past its deadline.
   */
  async escalateOverdue() {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const overdue = await this.prisma.runAsPlatform((tx) =>
      tx.supportTicket.findMany({
        where: { status: { in: ['OPEN', 'IN_PROGRESS'] }, slaDueAt: { lt: now } },
        include: TICKET_INCLUDE
      })
    );

    let escalated = 0;
    let reminded = 0;
    for (const ticket of overdue) {
      const nextPriority = PRIORITY_ESCALATION[ticket.priority];
      if (!nextPriority) {
        const sent = await this.notifications.notify({
          type: 'TICKET_SLA_BREACHED',
          severity: 'CRITICAL',
          title: `${ticketNumber(ticket.number)} is overdue at URGENT priority: ${ticket.subject}`,
          body: `Assigned to ${ticket.assignedTo?.fullName ?? 'nobody yet'}.`,
          restaurantId: ticket.restaurantId,
          targetType: 'ticket',
          targetId: ticket.id,
          link: `/tickets?open=${ticket.id}`,
          dedupeKey: `ticket-sla-breach:${ticket.id}:${day}`,
          userId: ticket.assignedToId ?? undefined
        });
        if (sent) reminded += 1;
        continue;
      }

      const newSlaDueAt = new Date(now.getTime() + SLA_HOURS[nextPriority] * 60 * 60 * 1000);
      await this.prisma.runAsPlatform(async (tx) => {
        await tx.supportTicket.update({ where: { id: ticket.id }, data: { priority: nextPriority, slaDueAt: newSlaDueAt } });
        await tx.ticketEvent.create({
          data: { ticketId: ticket.id, type: 'SLA_ESCALATED', actorType: 'PLATFORM', actorName: 'SLA Escalation', fromValue: ticket.priority, toValue: nextPriority, visibleToRestaurant: false }
        });
      });
      await this.audit.log({
        actorType: 'SYSTEM',
        restaurantId: ticket.restaurantId ?? undefined,
        action: 'SUPPORT_TICKET_SLA_ESCALATED',
        category: 'SUPPORT',
        details: { ticketId: ticket.id, number: ticket.number, from: ticket.priority, to: nextPriority }
      });
      await this.notifications.notify({
        type: 'TICKET_SLA_BREACHED',
        severity: 'CRITICAL',
        title: `${ticketNumber(ticket.number)} missed its SLA, escalated to ${nextPriority}: ${ticket.subject}`,
        body: `Was ${ticket.priority}, assigned to ${ticket.assignedTo?.fullName ?? 'nobody yet'}.`,
        restaurantId: ticket.restaurantId,
        targetType: 'ticket',
        targetId: ticket.id,
        link: `/tickets?open=${ticket.id}`,
        dedupeKey: `ticket-sla-escalate:${ticket.id}:${nextPriority}`,
        userId: ticket.assignedToId ?? undefined
      });
      escalated += 1;
    }
    return { checked: overdue.length, escalated, reminded };
  }

  /** A ticket may only be handed to someone who can actually log in and work it. */
  private async assertAssignable(userId: string) {
    const user = await this.prisma.runAsPlatform((tx) =>
      tx.platformUser.findUnique({ where: { id: userId }, select: { status: true } })
    );
    if (!user) throw new BadRequestException('That team member does not exist.');
    if (user.status !== 'ACTIVE') {
      throw new BadRequestException('Tickets can only be assigned to active team members (this one is disabled or has not activated their account).');
    }
  }

  async getById(id: string) {
    const ticket = await this.prisma.runAsPlatform((tx) =>
      tx.supportTicket.findUnique({
        where: { id },
        include: {
          ...TICKET_INCLUDE,
          comments: { include: { author: { select: { id: true, fullName: true } } }, orderBy: { createdAt: 'asc' } },
          events: { orderBy: { createdAt: 'asc' } },
          attachments: { select: ATTACHMENT_META, orderBy: { createdAt: 'asc' } }
        }
      })
    );
    if (!ticket) throw new NotFoundException('Ticket not found');
    return ticket;
  }

  async create(dto: CreateTicketDto, actor: PlatformUser) {
    if (dto.assignedToId) await this.assertAssignable(dto.assignedToId);
    const slaDueAt = new Date(Date.now() + SLA_HOURS[dto.priority as TicketPriority] * 60 * 60 * 1000);
    // Omitting assignedToId entirely means "pick whoever's free" (auto-assign); explicitly
    // sending null means "I want this left unassigned on purpose" and is respected as such.
    const assignedToId = dto.assignedToId !== undefined ? dto.assignedToId : await this.pickAutoAssignee();

    const ticket = await this.prisma.runAsPlatform(async (tx) => {
      const created = await tx.supportTicket.create({
        data: {
          restaurantId: dto.restaurantId,
          subject: dto.subject,
          description: dto.description,
          category: dto.category,
          priority: dto.priority,
          slaDueAt,
          assignedToId,
          createdById: actor.id,
          source: 'PLATFORM'
        },
        include: TICKET_INCLUDE
      });
      await tx.ticketEvent.create({ data: { ticketId: created.id, type: 'CREATED', actorType: 'PLATFORM', actorName: actor.fullName, toValue: 'OPEN' } });
      if (!dto.assignedToId && assignedToId) {
        await tx.ticketEvent.create({ data: { ticketId: created.id, type: 'ASSIGNEE', actorType: 'PLATFORM', actorName: 'Auto-assign', fromValue: 'Unassigned', toValue: created.assignedTo?.fullName ?? 'Assigned', visibleToRestaurant: false } });
      }
      return created;
    });

    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      restaurantId: dto.restaurantId,
      action: 'SUPPORT_TICKET_CREATED',
      category: 'SUPPORT',
      details: { ticketId: ticket.id, number: ticket.number, subject: ticket.subject, priority: ticket.priority, assignedToId: ticket.assignedToId }
    });

    if (ticket.assignedToId && ticket.assignedToId !== actor.id) {
      await this.notifyAssigned(ticket, ticket.assignedToId, actor.fullName, `create`);
    }
    return ticket;
  }

  async update(id: string, dto: UpdateTicketDto, actor: PlatformUser) {
    const existing = await this.prisma.runAsPlatform((tx) =>
      tx.supportTicket.findUnique({ where: { id }, include: { assignedTo: { select: { fullName: true } } } })
    );
    if (!existing) throw new NotFoundException('Ticket not found');
    if (dto.assignedToId) await this.assertAssignable(dto.assignedToId);

    const becomingResolved = dto.status && (dto.status === 'RESOLVED' || dto.status === 'CLOSED') && !existing.resolvedAt;
    const reopening = dto.status && dto.status !== 'RESOLVED' && dto.status !== 'CLOSED' && existing.resolvedAt;
    const assigneeChanged = dto.assignedToId !== undefined && dto.assignedToId !== existing.assignedToId;

    const ticket = await this.prisma.runAsPlatform(async (tx) => {
      const updated = await tx.supportTicket.update({
        where: { id },
        data: {
          status: dto.status,
          priority: dto.priority,
          category: dto.category,
          assignedToId: dto.assignedToId === undefined ? undefined : dto.assignedToId,
          resolvedAt: becomingResolved ? new Date() : reopening ? null : undefined
        },
        include: TICKET_INCLUDE
      });
      const event = (type: string, fromValue: string | null, toValue: string | null, visibleToRestaurant = true) =>
        tx.ticketEvent.create({ data: { ticketId: id, type, actorType: 'PLATFORM', actorName: actor.fullName, fromValue, toValue, visibleToRestaurant } });
      if (dto.status && dto.status !== existing.status) await event('STATUS', existing.status, dto.status);
      if (dto.priority && dto.priority !== existing.priority) await event('PRIORITY', existing.priority, dto.priority);
      if (assigneeChanged) await event('ASSIGNEE', existing.assignedTo?.fullName ?? 'Unassigned', updated.assignedTo?.fullName ?? 'Unassigned', false);
      return updated;
    });

    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      restaurantId: existing.restaurantId ?? undefined,
      action: 'SUPPORT_TICKET_UPDATED',
      category: 'SUPPORT',
      details: { ticketId: id, changes: dto }
    });

    if (assigneeChanged && dto.assignedToId && dto.assignedToId !== actor.id) {
      await this.notifyAssigned(ticket, dto.assignedToId, actor.fullName, `${Date.now()}`);
    }
    return ticket;
  }

  /**
   * Bulk assign: reassigning a dozen tickets to cover for a teammate used to mean opening each
   * one and reassigning it individually. Reuses update() per ticket (same events, audit entry
   * and notification as a single reassignment) rather than a separate, divergent write path --
   * a ticket that fails (deleted mid-batch, say) doesn't stop the rest.
   */
  async bulkAssign(dto: BulkAssignDto, actor: PlatformUser) {
    if (dto.assignedToId) await this.assertAssignable(dto.assignedToId);
    let updated = 0;
    const failed: Array<{ id: string; error: string }> = [];
    for (const id of dto.ticketIds) {
      try {
        await this.update(id, { assignedToId: dto.assignedToId }, actor);
        updated += 1;
      } catch (err) {
        failed.push({ id, error: err instanceof Error ? err.message : 'Unknown error' });
      }
    }
    return { updated, failed };
  }

  /**
   * Duplicate merging: two tickets about the same underlying issue (a customer emails support
   * and also opens one from the restaurant console, say) used to just sit open side by side
   * forever, splitting the conversation. Closes the duplicate (source) as MERGED_DUPLICATE,
   * leaves it fully readable, and cross-links both with an event and an internal comment --
   * nothing is deleted, and the surviving ticket (target) keeps working normally.
   */
  async merge(dto: MergeTicketDto, actor: PlatformUser) {
    if (dto.sourceId === dto.targetId) throw new BadRequestException('A ticket cannot be merged into itself.');
    const [source, target] = await this.prisma.runAsPlatform((tx) =>
      Promise.all([
        tx.supportTicket.findUnique({ where: { id: dto.sourceId } }),
        tx.supportTicket.findUnique({ where: { id: dto.targetId } })
      ])
    );
    if (!source) throw new NotFoundException('The duplicate ticket was not found.');
    if (!target) throw new NotFoundException('The target ticket was not found.');
    if (source.status === 'CLOSED') throw new BadRequestException('That ticket is already closed.');

    await this.prisma.runAsPlatform(async (tx) => {
      await tx.supportTicket.update({ where: { id: source.id }, data: { status: 'CLOSED', resolvedAt: source.resolvedAt ?? new Date() } });
      await tx.ticketEvent.create({
        data: { ticketId: source.id, type: 'MERGED_INTO', actorType: 'PLATFORM', actorName: actor.fullName, fromValue: ticketNumber(source.number), toValue: ticketNumber(target.number) }
      });
      await tx.ticketEvent.create({
        data: { ticketId: target.id, type: 'MERGED_FROM', actorType: 'PLATFORM', actorName: actor.fullName, fromValue: ticketNumber(source.number), toValue: ticketNumber(target.number), visibleToRestaurant: false }
      });
      await tx.ticketComment.create({
        data: { ticketId: source.id, authorId: actor.id, authorType: 'PLATFORM', authorName: actor.fullName, internal: true, body: `Closed as a duplicate of ${ticketNumber(target.number)}. Further updates continue there.` }
      });
      await tx.ticketComment.create({
        data: { ticketId: target.id, authorId: actor.id, authorType: 'PLATFORM', authorName: actor.fullName, internal: true, body: `${ticketNumber(source.number)} was merged into this ticket as a duplicate and closed.` }
      });
    });

    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      restaurantId: source.restaurantId ?? target.restaurantId ?? undefined,
      action: 'SUPPORT_TICKET_MERGED',
      category: 'SUPPORT',
      details: { sourceId: source.id, sourceNumber: source.number, targetId: target.id, targetNumber: target.number }
    });

    return this.getById(target.id);
  }

  notifyAssigned(ticket: { id: string; number: number; subject: string; restaurantId: string | null }, userId: string, byName: string, nonce: string) {
    return this.notifications.notify({
      type: 'TICKET_ASSIGNED',
      severity: 'INFO',
      title: `TKT-${String(ticket.number).padStart(6, '0')} assigned to you: ${ticket.subject}`,
      body: `Assigned by ${byName}`,
      restaurantId: ticket.restaurantId,
      targetType: 'ticket',
      targetId: ticket.id,
      link: `/tickets?open=${ticket.id}`,
      dedupeKey: `ticket-assigned:${ticket.id}:${userId}:${nonce}`,
      userId
    });
  }

  async addComment(ticketId: string, body: string, actor: PlatformUser, internal = false) {
    const existing = await this.prisma.runAsPlatform((tx) => tx.supportTicket.findUnique({ where: { id: ticketId } }));
    if (!existing) throw new NotFoundException('Ticket not found');

    const comment = await this.prisma.runAsPlatform((tx) =>
      tx.ticketComment.create({
        data: { ticketId, authorId: actor.id, authorType: 'PLATFORM', authorName: actor.fullName, internal, body },
        include: { author: { select: { id: true, fullName: true } } }
      })
    );

    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      restaurantId: existing.restaurantId ?? undefined,
      action: 'SUPPORT_TICKET_COMMENTED',
      category: 'SUPPORT',
      details: { ticketId, internal }
    });

    return comment;
  }

  /** Shared by the platform team and restaurants; callers have already checked the caller may see this ticket. */
  async saveAttachment(ticketId: string, dto: AttachmentDto, by: TicketActor) {
    const data = Buffer.from(dto.dataBase64, 'base64');
    if (data.length === 0) throw new BadRequestException('The file is empty.');
    if (data.length > MAX_ATTACHMENT_BYTES) {
      throw new BadRequestException(`Files can be at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`);
    }
    const count = await this.prisma.runAsPlatform((tx) => tx.ticketAttachment.count({ where: { ticketId } }));
    if (count >= MAX_ATTACHMENTS_PER_TICKET) {
      throw new BadRequestException(`A ticket can have at most ${MAX_ATTACHMENTS_PER_TICKET} attachments.`);
    }
    return this.prisma.runAsPlatform(async (tx) => {
      const saved = await tx.ticketAttachment.create({
        data: { ticketId, fileName: dto.fileName, mimeType: dto.mimeType, sizeBytes: data.length, data, uploadedByType: by.type, uploadedByName: by.name },
        select: ATTACHMENT_META
      });
      await tx.ticketEvent.create({ data: { ticketId, type: 'ATTACHMENT', actorType: by.type, actorName: by.name, toValue: dto.fileName } });
      return saved;
    });
  }

  async readAttachment(ticketId: string, attachmentId: string) {
    const file = await this.prisma.runAsPlatform((tx) => tx.ticketAttachment.findFirst({ where: { id: attachmentId, ticketId } }));
    if (!file) throw new NotFoundException('Attachment not found');
    return file;
  }
}
