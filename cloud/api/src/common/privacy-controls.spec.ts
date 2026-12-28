import { it, expect, vi } from 'vitest';
import { privateLogValue } from './privacy-logger';
import { decodeAttachment } from '../modules/support-tickets/attachment-content';
import { EmailService } from '../modules/notifications/email.service';

it('masks synthetic sensitive fields and excludes structured objects', () => {
  for (const sample of ['authorization: Bearer example', 'test@example.invalid', 'sessionToken=example',
    'postgres://example@localhost/db', '/view?id=example', new Error('otp: example'), { pin: 'example' }])
    expect(privateLogValue(sample)).not.toContain('example');
  expect(privateLogValue('GET /restaurants/:id 200')).toBe('GET /restaurants/:id 200');
});
it('checks attachment metadata, size, base64 and content together', () => {
  const text = { fileName: 'receipt.txt', mimeType: 'text/plain' as const, dataBase64: Buffer.from('Receipt').toString('base64') };
  expect(decodeAttachment(text).toString()).toBe('Receipt');
  expect(() => decodeAttachment({ ...text, fileName: 'a.pdf', mimeType: 'application/pdf' })).toThrow();
  expect(() => decodeAttachment({ ...text, fileName: 'a.png', mimeType: 'image/png' })).toThrow();
  for (const fileName of ['a.exe', 'a\n.txt', 'a\u202e.txt']) expect(() => decodeAttachment({ ...text, fileName })).toThrow();
  for (const dataBase64 of ['AAAA', 'invalid!', 'A'.repeat(3_000_000)]) expect(() => decodeAttachment({ ...text, dataBase64 })).toThrow();
});
it('formats platform and owner alerts without sending real email', async () => {
  const service = new EmailService({} as never, {} as never);
  const send = vi.spyOn(service, 'send').mockResolvedValue(true);
  for (const app of ['Super Admin', 'Restaurant Admin'] as const) {
    await service.notifySignIn('test@example.invalid', app);
    expect(send).toHaveBeenCalledWith('test@example.invalid', expect.stringContaining(app), expect.stringContaining('GMT'));
  }
});
