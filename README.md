# Golpo real-time chat starter

## Run locally
1. Install Node.js 18+.
2. Extract this folder and open a terminal inside it.
3. Run `npm install`
4. Run `npm start`
5. Open http://localhost:3000 in two separate tabs/devices to test matching.

## Deploy
Deploy as a Node.js web service on a host that supports persistent WebSocket connections. Build command: `npm install`. Start command: `npm start`. Enable HTTPS; browsers will then use secure WebSockets automatically.

## Notes before public launch
This starter uses an in-memory waiting queue and is designed for one server instance. Restarts clear the queue. Multi-instance hosting needs shared queue state (such as Redis). Add rate limits, report/block controls, moderation, privacy/terms, and an age-safety process before public launch. Division is self-selected and is not location verification. Do not store or expose exact location.
