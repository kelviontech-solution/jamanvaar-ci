import { expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import express from 'express';
import request from 'supertest';
import { applySecurityHeaders } from './security-headers';
import { requestLogPath } from './request-context';

it('logs registered patterns only', () => {
  expect(requestLogPath('/restaurant/:id?query=value')).toBe('/restaurant/:id');
  expect(requestLogPath(undefined)).toBe('[unmatched]');
});
it('defaults to no-store on successful and rejected requests', async () => {
  const app = express();
  applySecurityHeaders(app as unknown as INestApplication);
  app.get('/example', (_, res) => res.json({ ok: true }));
  for (const path of ['/example', '/missing']) {
    await request(app).get(path).expect('Cache-Control', 'private, no-store');
  }
});
