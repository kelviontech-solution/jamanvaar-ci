import { createServer as httpServer } from 'node:http';
import { createServer as smtpServer, type Server } from 'node:net';
import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { BackupStorageService } from '../src/modules/backups/backup-storage.service';
import { EmailService } from '../src/modules/notifications/email.service';

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback fixture unavailable');
  return address.port;
}

it('sends the actual login notification through Nodemailer to an isolated SMTP sink', async () => {
  const messages: string[] = [];
  const server = smtpServer(socket => {
    socket.setEncoding('utf8');
    socket.write('220 local test sink\r\n');
    let buffer = '';
    let message: string | null = null;
    socket.on('data', chunk => {
      buffer += chunk;
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n');
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (message !== null) {
          if (line === '.') {
            messages.push(message);
            message = null;
            socket.write('250 received\r\n');
          } else message += line + '\n';
        } else if (line.startsWith('EHLO')) socket.write('250-localhost\r\n250 AUTH PLAIN\r\n');
        else if (line.startsWith('AUTH ')) socket.write('235 accepted\r\n');
        else if (line === 'DATA') { message = ''; socket.write('354 continue\r\n'); }
        else if (line === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
  const port = await listen(server);
  try {
    const mail = new EmailService(new ConfigService({
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_SECURE: 'false',
      SMTP_USER: 'fixture@example.invalid', SMTP_PASSWORD: 'fixture',
      SMTP_FROM_EMAIL: 'test@example.invalid', SMTP_FROM_NAME: 'Test'
    }), { emailFooter: async () => '' } as never);
    await mail.notifySignIn('recipient@example.invalid', 'Super Admin');
    await mail.notifySignIn('recipient@example.invalid', 'Restaurant Admin');
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain('Super Admin');
    expect(messages[1]).toContain('Restaurant Admin');
  } finally { server.close(); }
});

it('uploads encrypted data through the S3 client and recovers it from another service instance', async () => {
  const objects = new Map<string, Buffer>();
  const server = httpServer(async (req, res) => {
    const path = req.url!.split('?')[0];
    if (req.method === 'PUT') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      objects.set(path, Buffer.concat(chunks));
      res.writeHead(200).end();
    } else if (req.method === 'GET' && objects.has(path)) res.writeHead(200).end(objects.get(path));
    else res.writeHead(404).end();
  });
  const port = await listen(server);
  try {
    const config = new ConfigService({
      BACKUP_S3_BUCKET: 'fixture', BACKUP_S3_ACCESS_KEY_ID: 'fixture', BACKUP_S3_SECRET_ACCESS_KEY: 'fixture',
      BACKUP_S3_ENDPOINT: 'http://127.0.0.1:' + port, BACKUP_S3_FORCE_PATH_STYLE: 'true',
      BACKUP_S3_REGION: 'us-east-1', BACKUP_ENCRYPTION_KEY_B64: randomBytes(32).toString('base64')
    });
    const data = JSON.stringify({ orders: [{ id: 'fixture-order', total: 128 }], customers: [{ name: 'fixture-customer' }] });
    const upload = await new BackupStorageService(config).upload('fixture', data);
    expect(objects.size).toBe(1);
    expect(upload.storageKey).toMatch(/\.enc$/);
    expect([...objects.values()][0].includes('fixture-customer')).toBe(false);
    expect(await new BackupStorageService(config).downloadAndDecompress(upload.storageKey)).toEqual(data);
  } finally { server.closeAllConnections(); server.close(); }
});
