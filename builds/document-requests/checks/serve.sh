#!/bin/bash
# Restart only this build's server (port $PORT, default 4102) on a fresh database, with today = Thu 2026-10-15.
PORT="${PORT:-4102}"
cd "$(dirname "$0")/../app"
if [ -f ../server.pid ]; then kill $(cat ../server.pid) 2>/dev/null; sleep 0.5; fi
rm -rf data
PORT=$PORT FAKE_NOW=2026-10-15T15:00:00Z node --no-warnings -r ./test/fake-today.cjs server.js > ../server.log 2>&1 &
echo $! > ../server.pid
for i in $(seq 1 40); do curl -s -o /dev/null http://localhost:$PORT/signin && exit 0; sleep 0.25; done
echo "server did not start"; cat ../server.log; exit 1
