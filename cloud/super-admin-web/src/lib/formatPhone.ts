/**
 * security-audit: a restaurant/owner's mobile number is always stored as a normalized 10-digit
 * Indian number (see cloud/api's normalizeIndianPhone) with no country code, but was rendered raw
 * in some places and with a "+91" prefix typed inline in others -- one shared formatter instead.
 */
export function formatIndianPhone(mobile: string | null | undefined): string {
  if (!mobile) return '—';
  const digits = mobile.replace(/\D/g, '');
  if (digits.length === 10) return `+91 ${digits}`;
  return mobile;
}
