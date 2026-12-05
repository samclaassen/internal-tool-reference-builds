#!/bin/bash
# start the app on $PORT (default 4101) with a fresh DB and the shifted date; writes pid to ../server.pid
cd "$(dirname "$0")/../app"
if [ -f ../server.pid ]; then kill $(cat ../server.pid) 2>/dev/null; sleep 0.5; fi
rm -rf ../data && mkdir -p ../data
DATA_DIR=../data PORT=${PORT:-4101} CRON_SECRET=test-cron-secret nohup node --no-warnings -r ../checks/shift-date.cjs server.js > ../server.log 2>&1 &
echo $! > ../server.pid
for i in $(seq 1 50); do curl -s -o /dev/null http://localhost:${PORT:-4101}/signin && break; sleep 0.2; done
