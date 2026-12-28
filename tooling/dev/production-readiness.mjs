// Read-only configuration checks. No network access or credential values in output.
import { pathToFileURL } from 'node:url';

export function readiness(env) {
  const problems = [];
  const present = key => Boolean(env[key]?.trim());
  for (const key of ['DATABASE_URL', 'JWT_ACCESS_SECRET', 'QR_SESSION_SECRET', 'BACKUP_ENCRYPTION_KEY_B64',
    'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY', 'SMTP_HOST',
    'SMTP_FROM_EMAIL', 'CORS_ALLOWED_ORIGINS']) {
    if (!present(key)) problems.push('Missing ' + key);
  }
  for (const name of ['JWT_ACCESS_SECRET', 'QR_SESSION_SECRET']) {
    if (present(name) && env[name].trim().length < 32) problems.push(name + ' must be at least 32 characters');
  }
  if (present('DATABASE_URL')) {
    try {
      const url = new URL(env.DATABASE_URL);
      if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.username || url.username === 'postgres')
        problems.push('Use a dedicated PostgreSQL runtime role');
    } catch { problems.push('Invalid database connection URL'); }
  }
  if (env.NODE_ENV !== 'production') problems.push('Expected NODE_ENV=production');
  if (env.REQUIRE_STAFF_SESSION === 'false') problems.push('Staff session requirement disabled');
  if (env.BACKUP_REQUIRE_ENCRYPTION !== 'true') problems.push('Require backup encryption explicitly');
  const key = env.BACKUP_ENCRYPTION_KEY_B64;
  if (key && (Buffer.from(key, 'base64').length !== 32 || Buffer.from(key, 'base64').toString('base64') !== key))
    problems.push('Invalid backup key format');
  if (env.QR_SESSION_SECRET && env.QR_SESSION_SECRET === env.JWT_ACCESS_SECRET)
    problems.push('Use separate signing secrets for QR and platform');
  if (!present('SMTP_USER') || !present('SMTP_PASSWORD')) problems.push('Incomplete SMTP authentication configuration');
  if (present('BACKUP_S3_ENDPOINT') && !env.BACKUP_S3_ENDPOINT.startsWith('https://'))
    problems.push('Use HTTPS for off-site backup storage');
  if (present('CORS_ALLOWED_ORIGINS') && env.CORS_ALLOWED_ORIGINS.split(',').some(origin => {
    try {
      const url = new URL(origin.trim());
      return url.protocol !== 'https:' || url.origin !== origin.trim() || url.hostname.includes('*');
    } catch { return true; }
  })) problems.push('Use explicit HTTPS console origins');
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = readiness(process.env);
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
  else console.log('Configuration checks passed. Live database, mail delivery and restoration still require verification.');
}
