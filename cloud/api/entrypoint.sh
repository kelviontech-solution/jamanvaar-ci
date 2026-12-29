#!/bin/sh
# Production runs migrations only through the explicit one-off `migrate` command.
# The API uses a separate DML-only login. Development retains automatic migration.
set -e

if [ "${1:-}" = migrate ]; then
  # Run only in the dedicated one-off service, with the migration credential.
  exec npm run prisma:deploy
fi

# Production API credentials intentionally cannot alter schemas or read migration
# history. Finish the separate migration job before starting the API.
if [ "${NODE_ENV:-development}" != production ]; then
  npm run prisma:deploy
fi

echo "Starting cloud/api..."
exec node dist/src/main.js
