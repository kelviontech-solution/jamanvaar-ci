import { describe, expect, it } from 'vitest';
import { csv, differences, selectScope } from './backup-reports';
import { BackupsService } from './backups.service';
import { createHash } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';

describe('recovery reports', () => {
  const dish = { entityType: 'MENU_ITEM', externalId: 'a', payload: { name: 'Pie', categoryId: 'c' } };
  const category = { entityType: 'MENU_CATEGORY', externalId: 'c', payload: { name: 'Dessert' } };
  it('blocks dangling categories and excludes unrelated records', () => {
    expect(() => selectScope({ syncedEntities: [dish] }, 'MENU')).toThrow();
    expect(selectScope({ syncedEntities: [dish, category, { entityType: 'CUSTOMER' }], syncedOrders: [{}] }, 'MENU')).toEqual({
      syncedEntities: [dish, category],
      syncedOrders: []
    });
  });
  it('finds edits even when counts match and keeps payloads out of the diff', () => {
    const diff = differences({ syncedEntities: [dish] }, { syncedEntities: [{ ...dish, payload: { name: 'Cake' } }] });
    expect(diff[0].changes).toEqual([{ id: 'a', change: 'Modified' }]);
  });
  it('quotes delimited fields and spreadsheet formulas', () => {
    expect(csv([['=1+1', 'a,"b']])).toContain(`"'=1+1","a,""b"`);
  });
  it('writes a ZIP with manifest, isolates owners and retries exceptions only', async () => {
    const raw = Buffer.from(JSON.stringify({ syncedEntities: [dish, category], syncedOrders: [] }));
    const backup = {
      id: 'sample',
      checksumSha256: createHash('sha256').update(raw).digest('hex'),
      createdAt: new Date(),
      sizeBytes: raw.length,
      method: 'MANUAL'
    };
    const fleet = [
      { id: '1', name: 'Cafe', backups: [backup] },
      { id: '2', name: 'Missing', backups: [] },
      { id: '3', name: 'Bad', backups: [{ ...backup, checksumSha256: 'bad' }] }
    ];
    const prisma = {
      runAsPlatform: (fn: any) =>
        fn({ restaurant: { findMany: ({ where }: any) => fleet.filter((r) => !where.id || where.id.in.includes(r.id)) } })
    };
    const service = new BackupsService(
      prisma as any,
      { downloadRaw: async () => raw, plainFromRaw: () => raw.toString() } as any,
      { log: async () => {} } as any,
      {} as any,
      {} as any
    );
    const wait = async (id: string) => {
      const job = service.exportStatus(id, 'owner');
      for (let i = 0; i < 200 && job.state === 'Building'; i++) await new Promise((resolve) => setTimeout(resolve, 20));
      expect(job.state).toBe('Ready');
      const zip = await readFile(job.path);
      await unlink(job.path);
      expect(zip.includes(Buffer.from('manifest.csv'))).toBe(true);
      return { job, zip };
    };
    const { id } = await service.startExport('owner');
    expect(() => service.exportStatus(id, 'someone')).toThrow();
    const { job, zip } = await wait(id);
    expect(job.lines.map((l) => l.status)).toEqual(['Included', 'Missing', 'Unreadable']);
    expect(zip.includes(Buffer.from('cafe-sample.pdf'))).toBe(true);
    const retry = await wait((await service.startExport('owner', id)).id);
    expect(retry.job.lines.map((l) => l.id)).toEqual(['2', '3']);
  });
});