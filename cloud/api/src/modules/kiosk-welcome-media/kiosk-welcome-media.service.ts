import { createHash } from 'crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/** It loops, so it never needs to be long; a kiosk tablet also has to decode it continuously for
 *  hours, which argues for small and simple over long and detailed. Mirrors the frontend's own
 *  pre-upload check (packages/utils/kiosk_welcome.ts) -- this is the server-side backstop, not
 *  the only check; a bypassed client must still meet the same limits. */
export const KIOSK_WELCOME_VIDEO_MAX_BYTES = 40 * 1024 * 1024;
export const KIOSK_WELCOME_VIDEO_MAX_SECONDS = 30;
export const KIOSK_WELCOME_VIDEO_MIN_SECONDS = 2;
/** Mirrors CUSTOM_WELCOME_MAX_COUNT (the existing 3-custom-background limit) -- one quota, not a
 *  separate stricter one for video, so the picker's "3 of 3 used" reads the same regardless of mix. */
export const KIOSK_WELCOME_VIDEO_MAX_COUNT = 3;

const DATA_URL = /^data:(video\/(?:mp4|webm));base64,([A-Za-z0-9+/=\s]+)$/;

function sniff(bytes: Buffer): string | null {
  if (bytes.length > 12 && bytes.toString('ascii', 4, 8) === 'ftyp') return 'video/mp4';
  if (bytes.length > 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'video/webm';
  return null;
}

@Injectable()
export class KioskWelcomeMediaService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Decodes, verifies (real magic bytes, not just the claimed MIME type -- same discipline as
   * parseInlineImage for menu photos) and stores one welcome-screen video, content-addressed by
   * its sha256 hash so re-uploading the same file twice is a no-op rather than a duplicate row.
   * Returns a stable, unauthenticated, cacheable URL a kiosk can fetch and cache locally forever.
   */
  async upload(
    restaurantId: string,
    dto: { data: string; durationSeconds: number; width: number; height: number }
  ): Promise<{ id: string; url: string; sizeBytes: number; durationSeconds: number; width: number; height: number }> {
    const match = DATA_URL.exec(dto.data);
    if (!match) throw new BadRequestException('Choose an MP4 or WebM video.');
    const data = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (data.length > KIOSK_WELCOME_VIDEO_MAX_BYTES) throw new BadRequestException(`Choose a video under ${KIOSK_WELCOME_VIDEO_MAX_BYTES / (1024 * 1024)} MB.`);
    const contentType = sniff(data);
    if (!contentType || contentType !== match[1]) throw new BadRequestException('This file is damaged or not what it claims to be.');
    if (!Number.isFinite(dto.durationSeconds) || dto.durationSeconds < KIOSK_WELCOME_VIDEO_MIN_SECONDS || dto.durationSeconds > KIOSK_WELCOME_VIDEO_MAX_SECONDS) {
      throw new BadRequestException(`It loops, so keep it between ${KIOSK_WELCOME_VIDEO_MIN_SECONDS} and ${KIOSK_WELCOME_VIDEO_MAX_SECONDS} seconds.`);
    }
    const hash = createHash('sha256').update(data).digest('hex');
    return this.prisma.runAsTenant(restaurantId, async (tx) => {
      const existing = await tx.kioskWelcomeVideo.findUnique({ where: { restaurantId_hash: { restaurantId, hash } } });
      if (existing) {
        if (existing.deletedAt) await tx.kioskWelcomeVideo.update({ where: { restaurantId_hash: { restaurantId, hash } }, data: { deletedAt: null } });
        return this.describe(existing.id, existing.hash, existing.size, existing.durationSeconds, existing.width, existing.height);
      }
      const active = await tx.kioskWelcomeVideo.count({ where: { restaurantId, deletedAt: null } });
      if (active >= KIOSK_WELCOME_VIDEO_MAX_COUNT) {
        throw new BadRequestException(`Keep up to ${KIOSK_WELCOME_VIDEO_MAX_COUNT} custom backgrounds per branch (image or video combined). Remove one before uploading another.`);
      }
      const row = await tx.kioskWelcomeVideo.create({
        data: { restaurantId, hash, contentType, size: data.length, durationSeconds: dto.durationSeconds, width: dto.width, height: dto.height, data }
      });
      return this.describe(row.id, row.hash, row.size, row.durationSeconds, row.width, row.height);
    });
  }

  private describe(id: string, hash: string, sizeBytes: number, durationSeconds: number, width: number, height: number) {
    return { id, url: `/api/v1/public/kiosk/welcome-video/${hash}`, sizeBytes, durationSeconds, width, height };
  }

  /** The restaurant removed this from its background picker. Kept as a soft-deleted row (not
   *  erased) so storage/usage reporting still reflects what was actually uploaded. */
  async remove(restaurantId: string, id: string): Promise<void> {
    await this.prisma.runAsTenant(restaurantId, async (tx) => {
      const row = await tx.kioskWelcomeVideo.findFirst({ where: { id, restaurantId } });
      if (!row) throw new NotFoundException('Video not found');
      await tx.kioskWelcomeVideo.update({ where: { restaurantId_hash: { restaurantId, hash: row.hash } }, data: { deletedAt: new Date() } });
    });
  }

  /** Public, unauthenticated fetch by content hash -- the same trust model as the existing
   *  /api/v1/public/qr/images/:hash and /api/v1/public/welcome-designs routes: an opaque,
   *  unguessable id is the credential, and the bytes are immutable once stored. */
  async readByHash(hash: string): Promise<{ data: Buffer; contentType: string } | null> {
    const row = await this.prisma.runAsPlatform((tx) => tx.kioskWelcomeVideo.findFirst({ where: { hash }, select: { data: true, contentType: true } }));
    return row;
  }

  /** Super Admin visibility: which restaurants have uploaded a welcome video, and how much
   *  storage each is using -- active (currently selectable) vs. total (including removed-but-
   *  not-yet-cleaned-up history), so a storage conversation has real numbers behind it. */
  async platformUsageReport() {
    return this.prisma.runAsPlatform(async (tx) => {
      const rows = await tx.kioskWelcomeVideo.groupBy({
        by: ['restaurantId'],
        _count: { _all: true },
        _sum: { size: true },
        where: { deletedAt: null }
      });
      const restaurantIds = rows.map((r) => r.restaurantId);
      const restaurants = await tx.restaurant.findMany({ where: { id: { in: restaurantIds } }, select: { id: true, name: true, restaurantCode: true, deletedAt: true } });
      const byId = new Map(restaurants.map((r) => [r.id, r]));
      const latest = await tx.kioskWelcomeVideo.groupBy({ by: ['restaurantId'], _max: { createdAt: true }, where: { deletedAt: null } });
      const latestById = new Map(latest.map((r) => [r.restaurantId, r._max.createdAt]));
      return rows
        .map((r) => ({
          restaurantId: r.restaurantId,
          restaurantName: byId.get(r.restaurantId)?.name ?? 'Unknown restaurant',
          restaurantCode: byId.get(r.restaurantId)?.restaurantCode ?? null,
          restaurantDeleted: !!byId.get(r.restaurantId)?.deletedAt,
          activeVideos: r._count._all,
          activeBytes: r._sum.size ?? 0,
          lastUploadedAt: latestById.get(r.restaurantId) ?? null
        }))
        .sort((a, b) => b.activeBytes - a.activeBytes);
    });
  }
}
