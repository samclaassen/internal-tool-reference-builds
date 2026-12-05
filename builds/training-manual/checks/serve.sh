#!/bin/sh
# Fresh database, server on PORT (default 3100) with the clock at Oct 15, 2026.
DB=${DB:-/tmp/tm-check.db}
rm -f $DB $DB-wal $DB-shm
HERE="$(cd "$(dirname "$0")" && pwd)"; cd "$HERE/../app"
PORT=${PORT:-3100} DB_PATH=$DB UPLOAD_DIR=${UPLOAD_DIR:-/tmp/tm-uploads} exec node -r "$HERE/faketime.cjs" server.js
