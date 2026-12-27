import { usePosStore, isManagerOrAboveRole } from '../../store/posStore';

/**
 * Sales, drawer cash, floats and other money totals are for the manager and owner. A cashier still sees
 * the price of each dish and each bill, which they need to take payment, and counts the drawer blind.
 */
export function useSeesMoney(): boolean {
  return usePosStore((s) => isManagerOrAboveRole(s.currentUser) || s.currentUser?.roleId === 'role-admin');
}
