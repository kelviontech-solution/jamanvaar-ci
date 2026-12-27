import type { AppCode } from '../../api/types';

/** The server's answer for one product: what the activation gate itself counts and allows. */
export type SeatPreview =
  | { appCode: AppCode; enabled: boolean; current: number; quota: number | null; unknown?: undefined }
  | { appCode: AppCode; unknown: true };

/** A revoked device holds no seat, so it is counted apart rather than inside "in use". */
export function seatUsage(devices: { status: string }[]): { inUse: number; revoked: number; text: string } {
  const revoked = devices.filter((d) => d.status === 'REVOKED').length;
  const inUse = devices.length - revoked;
  return { inUse, revoked, text: `${inUse} registered${revoked ? ` · ${revoked} revoked` : ''}` };
}

/** Enough to tell one terminal from another before locking or revoking it. */
export function describeDevice(
  device: { id: string; type: string; name?: string | null; branchId: string | null; lastSeenAt: string | null } | undefined,
  branches: { id: string; name: string }[]
): string {
  if (!device) return 'This terminal';
  const branch = branches.find((b) => b.id === device.branchId)?.name ?? 'no branch';
  const seen = device.lastSeenAt ? `last seen ${new Date(device.lastSeenAt).toLocaleString('en-IN')}` : 'never seen';
  return `${device.name || device.type} (ID …${device.id.slice(-6)}, ${branch}, ${seen})`;
}
