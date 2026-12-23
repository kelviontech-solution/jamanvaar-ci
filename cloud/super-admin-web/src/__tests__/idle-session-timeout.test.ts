import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * security-audit: "shorter idle session expiry" -- the only thing that ever ended a quiet
 * session was the refresh token's own absolute cap, which resets on every successful background
 * refresh, so a forgotten but still-open tab could keep renewing itself indefinitely. Added a
 * real idle timeout independent of token freshness.
 */
describe('A session with no real user activity is signed out', () => {
  const authSrc = readFileSync(join(__dirname, '../auth/AuthContext.tsx'), 'utf8');

  it('tracks real user activity (mouse/keyboard/touch/scroll), not just background token refresh', () => {
    const start = authSrc.indexOf('IDLE_TIMEOUT_MS');
    expect(start).toBeGreaterThan(-1);
    const block = authSrc.slice(start, start + 900);
    expect(block).toMatch(/'mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart'/);
    expect(block).toMatch(/20 \* 60 \* 1000/);
    expect(block).toMatch(/void logout\(\);/);
    expect(block).toMatch(/setIdleLoggedOut\(true\);/);
  });

  it('exposes idleLoggedOut so the login page can explain why it is showing again', () => {
    expect(authSrc).toMatch(/idleLoggedOut: boolean;/);
    expect(authSrc).toMatch(/idleLoggedOut \}\}>\{children\}<\/AuthContext\.Provider>/);
  });

  it('ProtectedLayout forwards the reason to the login redirect', () => {
    const src = readFileSync(join(__dirname, '../layout/ProtectedLayout.tsx'), 'utf8');
    expect(src).toMatch(/state=\{idleLoggedOut \? \{ reason: 'idle-timeout' \} : undefined\}/);
  });

  it('LoginPage shows a one-time explanation for an idle-timeout sign-out', () => {
    const src = readFileSync(join(__dirname, '../pages/Login/LoginPage.tsx'), 'utf8');
    expect(src).toMatch(/signed out after a period of inactivity/);
    expect(src).toMatch(/reason === 'idle-timeout'/);
  });
});
