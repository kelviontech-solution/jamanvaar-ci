import { randomUUID } from 'node:crypto';

/** A caller-supplied request id is kept only if it is short and plain; otherwise a fresh one is made. */
export function requestIdFrom(header: unknown): string {
  return typeof header === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(header) ? header : randomUUID();
}

/** Logs must never carry a customer's QR token or an order reference: they are the whole credential for that table or order. */
export function redactUrl(url: string): string {
  return url
    .replace(/(\/api\/v1\/public\/qr\/orders\/)[^/?#]+/, '$1:orderRef')
    .replace(/(\/api\/v1\/public\/qr\/)(?!orders\/|session)[^/?#]+/, '$1:token')
    .replace(/(\/q\/)[^/?#]+/, '$1:token')
    // the legacy guest routes carry the code in the query string and the order reference in the path
    .replace(/([?&]token=)[^&#]*/, '$1:token')
    .replace(/(\/api\/v1\/qr-guest\/orders\/)[^/?#]+/, '$1:orderRef');
}

/** Only pass Express's registered route template. Never fall back to a client URL. */
export function requestLogPath(template: unknown): string {
  return typeof template === 'string' && template.startsWith('/') && !/[\r\n]/.test(template)
    ? template.split(/[?#]/)[0] : '[unmatched]';
}
