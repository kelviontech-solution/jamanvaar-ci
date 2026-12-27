import { db } from '@jamanvaar/database';
import { isCloudConnected, isCloudLoggedIn, uploadCloudBackup, getStoredRestaurantId } from '../../cloud/cloudClient';
import { activeAdminBranch } from '../../adminBranchScope';

// Owner-only business copy. Never mark an offline change as backed up.
export async function beforeBulkChange() {
  if (!isCloudConnected() || activeAdminBranch === 'all') return true;
  const scope = db.localRecoveryScope();
  const restaurant = getStoredRestaurantId();
  const snapshot = db.exportOperationalSnapshot();
  try {
    if (!isCloudLoggedIn()) throw new Error('Owner sign-in required');
    const copy = await uploadCloudBackup(snapshot, true);
    if (copy.verificationStatus !== 'VERIFIED') throw new Error('Not verified');
  } catch {
    if (
      !window.confirm(
        'Could not verify a cloud copy before this change. Cancel to save a local copy in Backups, or continue without a new recovery point?'
      )
    )
      return false;
  }
  if (scope !== db.localRecoveryScope() || restaurant !== getStoredRestaurantId())
    throw new Error('Restaurant changed. Open the correct branch and preview again.');
  return true;
}
