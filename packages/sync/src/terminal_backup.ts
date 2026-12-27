import { db } from '@jamanvaar/database';
import { SyncOutboxEngine } from './outbox';
import { startAutomaticBackup } from './automatic_backup';

export function startTerminalBackup(
  fetch: (path: string, init: RequestInit) => Promise<Response>,
  device: () => string | null,
  minutes: number
) {
  return startAutomaticBackup({
    fetch,
    device,
    scope: () => db.localRecoveryScope(),
    minutes,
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
}
