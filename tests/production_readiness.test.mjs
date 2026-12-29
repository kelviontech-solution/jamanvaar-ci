import { expect, it } from 'vitest';
import { readiness } from '../tooling/dev/production-readiness.mjs';

const fixture = {
  NODE_ENV: 'production', DATABASE_URL: 'postgresql://app@db.invalid/fixture',
  JWT_ACCESS_SECRET: 'jwt-fixture-'.repeat(4), QR_SESSION_SECRET: 'qr-fixture-'.repeat(4),
  BACKUP_ENCRYPTION_KEY_B64: Buffer.alloc(32, 7).toString('base64'), BACKUP_REQUIRE_ENCRYPTION: 'true',
  BACKUP_S3_BUCKET: 'fixture', BACKUP_S3_ACCESS_KEY_ID: 'fixture', BACKUP_S3_SECRET_ACCESS_KEY: 'fixture',
  SMTP_HOST: 'smtp.example.invalid', SMTP_USER: 'fixture', SMTP_PASSWORD: 'fixture', SMTP_FROM_EMAIL: 'sender@example.invalid', CORS_ALLOWED_ORIGINS: 'https://example.invalid'
};

it('accepts configured services and identifies missing deployment inputs', () => {
  expect(readiness(fixture)).toEqual([]);
  expect(readiness({})).toContain('Missing BACKUP_S3_BUCKET');
  expect(readiness({ ...fixture, SMTP_USER: '', SMTP_PASSWORD: '' })).toContain('Incomplete SMTP authentication configuration');
});
it('keeps configuration values out of errors', () => {
  for (const patch of [
    { DATABASE_URL: 'postgresql://postgres:sample@db.invalid/fixture' },
    { BACKUP_ENCRYPTION_KEY_B64: 'sample' }, { QR_SESSION_SECRET: fixture.JWT_ACCESS_SECRET },
    { CORS_ALLOWED_ORIGINS: '*' }, { BACKUP_S3_ENDPOINT: 'http://sample.invalid' }
  ]) {
    const errors = readiness({ ...fixture, ...patch });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join(' ')).not.toContain('sample');
  }
});
