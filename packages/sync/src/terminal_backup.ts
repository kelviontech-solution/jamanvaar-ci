import { startLocalCopies, readLocalCopies } from './hourly_recovery';
import { db } from '@jamanvaar/database';
import { SyncOutboxEngine } from './outbox';
import { startAutomaticBackup } from './automatic_backup';

export function startTerminalBackup(fetch: (path: string, init: RequestInit) => Promise<Response>, device: () => string | null) {
  const stopCloud = startAutomaticBackup({
    fetch,
    device,
    scope: () => db.localRecoveryScope(),
    local: () => {
      const s = readLocalCopies();
      if (!s.last && !s.message) return undefined;
      return { saved: s.last, closing: s.copies.find((at) => s.labels?.[at]?.closing), issue: !!s.message };
    },
    pending: () => {
      const stats = SyncOutboxEngine.getSyncStats();
      return stats.pendingCount + stats.failedCount + stats.deadLetterCount;
    },
    snapshot: async () => {
      const recovery = await db.exportLocalRecoverySnapshotForAutomaticBackup();
      if (recovery) return recovery;
      // Web installations without SQLite can protect operational records only.
      try {
        return db.exportOperationalSnapshot();
      } catch {
        return null;
      }
    }
  });
  const stopLocal = startLocalCopies(device);
  return () => {
    stopLocal();
    stopCloud();
  };
}
