/** First-password handshake shared by every terminal; secrets remain in memory. */
export interface FirstLoginRequest { apiBase: string; setupToken: string }
type Handler = (request: FirstLoginRequest) => Promise<string | void>;
let handler: Handler | undefined;
const activationSessions = new Map<string, string>();
export function registerFirstLoginHandler(next: Handler): () => void {
  handler = next;
  return () => { if (handler === next) handler = undefined; };
}
export function rememberActivationSession(deviceType: string, token?: string): void {
  if (token) activationSessions.set(deviceType, token); else activationSessions.delete(deviceType);
}
export async function withFirstLoginPassword<T extends { status?: string; setupToken?: string }>(apiBase: string, operation: (replacementSession?: string) => Promise<T>): Promise<T> {
  let result = await operation();
  if (result.status !== 'PASSWORD_CHANGE_REQUIRED') return result;
  if (!result.setupToken || !handler) throw new Error('Open the latest application to finish your one-time password setup.');
  const replacement = await handler({ apiBase, setupToken: result.setupToken });
  result = await operation(replacement || undefined);
  if (result.status === 'PASSWORD_CHANGE_REQUIRED') throw new Error('Password setup did not complete. Sign in again.');
  return result;
}
export async function redeemWithFirstLogin(apiBase: string, body: Record<string, unknown>, fetcher: typeof fetch = fetch): Promise<{ response: Response; data: any }> {
  let response!: Response;
  const data = await withFirstLoginPassword<any>(apiBase, async replacementSession => {
    if (replacementSession) rememberActivationSession(String(body.deviceType), replacementSession);
    response = await fetcher(`${apiBase}/api/v1/activation/redeem`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, activationSessionToken: activationSessions.get(String(body.deviceType)) }) });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.message || `Activation failed (${response.status}).`);
    return result;
  });
  return { response, data };
}
