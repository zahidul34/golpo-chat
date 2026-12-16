const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const path = require("path");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.json({ limit: "64kb" }));
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_, res) => res.json({ ok: true }));

const ADMIN_KEY = process.env.ADMIN_KEY || "";

const validDivisions = new Set([
  "Any division",
  "Dhaka",
  "Chattogram",
  "Rajshahi",
  "Khulna",
  "Barishal",
  "Sylhet",
  "Rangpur",
  "Mymensingh"
]);

const validGenders = new Set(["Any gender", "Male", "Female"]);

const waiting = new Set();
const partners = new Map();
const clients = new Set();
const blockedIps = new Set();

const stats = {
  totalMatches: 0,
  totalMessages: 0,
  blockedAttempts: 0
};

let noticeConfig = {
  enabled: false,
  badge: "Notice",
  text: "",
  linkText: "",
  linkUrl: ""
};

let msgSeq = 1;
let clientSeq = 1;

function getClientIp(req) {
  const forwarded = req?.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  const raw = req?.socket?.remoteAddress || "";
  return raw.replace(/^::ffff:/, "") || "unknown";
}

function send(s, o) {
  if (s && s.readyState === WebSocket.OPEN) {
    s.send(JSON.stringify(o));
  }
}

function broadcastAll(payload) {
  const raw = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(raw);
    }
  }
}

function broadcastOnline() {
  let count = 0;
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) count++;
  }
  broadcastAll({ type: "online", count });
}

function dequeue(s) {
  waiting.delete(s);
}

function end(s, msg = "Your chat partner left.") {
  const p = partners.get(s);
  if (p) {
    partners.delete(s);
    partners.delete(p);
    send(p, { type: "left", message: msg });
  }
}

function divisionMatches(aDiv, bDiv) {
  return aDiv === "Any division" || bDiv === "Any division" || aDiv === bDiv;
}

function genderMatches(aGen, bGen) {
  return aGen === "Any gender" || bGen === "Any gender" || aGen === bGen;
}

function isCompatible(a, b) {
  return (
    a !== b &&
    !blockedIps.has(a.ip) &&
    !blockedIps.has(b.ip) &&
    a.readyState === WebSocket.OPEN &&
    b.readyState === WebSocket.OPEN &&
    divisionMatches(a.division, b.division) &&
    genderMatches(a.gender, b.gender)
  );
}

function match(s) {
  if (blockedIps.has(s.ip)) {
    stats.blockedAttempts++;
    send(s, { type: "blocked", message: "Access restricted by admin." });
    return;
  }

  dequeue(s);
  end(s, "Your partner moved on.");

  let found = null;
  for (const candidate of waiting) {
    if (isCompatible(s, candidate)) {
      found = candidate;
      break;
    }
  }

  if (found) {
    waiting.delete(found);
    partners.set(s, found);
    partners.set(found, s);
    stats.totalMatches++;

    send(s, {
      type: "matched",
      partner: { division: found.division, gender: found.gender }
    });
    send(found, {
      type: "matched",
      partner: { division: s.division, gender: s.gender }
    });
  } else {
    waiting.add(s);
    send(s, {
      type: "waiting",
      message: `Searching (${s.division} • ${s.gender})...`
    });
  }
}

function requireAdmin(req, res, next) {
  if (!ADMIN_KEY) {
    return res.status(503).json({
      ok: false,
      error: "ADMIN_KEY is not configured in environment variables."
    });
  }
  const headerKey = req.headers["x-admin-key"];
  const authHeader = req.headers.authorization;
  const bearerKey =
    typeof authHeader === "string" && authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";
  const provided = typeof headerKey === "string" && headerKey.trim() ? headerKey.trim() : bearerKey;

  if (!provided) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  const a = Buffer.from(provided);
  const b = Buffer.from(ADMIN_KEY);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ ok: false, error: "Invalid admin key" });
  }
  next();
}

function sanitizeUrl(url) {
  if (typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return "";
  } catch {
    return "";
  }
}

app.get("/api/notice", (_, res) => {
  res.json({ ok: true, notice: noticeConfig });
});

app.get("/api/admin/overview", requireAdmin, (_, res) => {
  let activeConnections = 0;
  const sessions = [];

  for (const s of clients) {
    if (s.readyState === WebSocket.OPEN) {
      activeConnections++;
      const partner = partners.get(s);
      sessions.push({
        id: s.sessionId,
        ip: s.ip,
        division: s.division,
        gender: s.gender,
        state: partner ? "matched" : waiting.has(s) ? "waiting" : "idle",
        partnerId: partner ? partner.sessionId : null,
        connectedAt: s.connectedAt
      });
    }
  }

  res.json({
    ok: true,
    stats: {
      activeConnections,
      activeChats: Math.floor(partners.size / 2),
      waitingCount: waiting.size,
      blockedIpCount: blockedIps.size,
      totalMatches: stats.totalMatches,
      totalMessages: stats.totalMessages,
      blockedAttempts: stats.blockedAttempts
    },
    blockedIps: Array.from(blockedIps),
    notice: noticeConfig,
    sessions
  });
});

app.post("/api/admin/ban", requireAdmin, (req, res) => {
  const ip = typeof req.body?.ip === "string" ? req.body.ip.trim().replace(/^::ffff:/, "") : "";
  if (!ip || ip === "unknown") {
    return res.status(400).json({ ok: false, error: "Valid IP is required." });
  }

  blockedIps.add(ip);
  let disconnected = 0;

  for (const s of clients) {
    if (s.ip === ip && s.readyState === WebSocket.OPEN) {
      dequeue(s);
      end(s, "Chat ended due to moderation.");
      send(s, { type: "blocked", message: "Your connection has been blocked by admin." });
      s.close(4003, "Blocked by admin");
      disconnected++;
    }
  }

  res.json({ ok: true, ip, disconnected, blockedIps: Array.from(blockedIps) });
});

app.post("/api/admin/unban", requireAdmin, (req, res) => {
  const ip = typeof req.body?.ip === "string" ? req.body.ip.trim().replace(/^::ffff:/, "") : "";
  if (!ip) {
    return res.status(400).json({ ok: false, error: "IP is required." });
  }
  blockedIps.delete(ip);
  res.json({ ok: true, ip, blockedIps: Array.from(blockedIps) });
});

app.post("/api/admin/notice", requireAdmin, (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  const badge = typeof req.body?.badge === "string" ? req.body.badge.trim().slice(0, 24) || "Notice" : "Notice";
  const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 240) : "";
  const linkText = typeof req.body?.linkText === "string" ? req.body.linkText.trim().slice(0, 40) : "";
  const linkUrl = sanitizeUrl(req.body?.linkUrl || "");

  noticeConfig = {
    enabled: enabled && Boolean(text),
    badge,
    text,
    linkText,
    linkUrl
  };

  broadcastAll({ type: "notice", notice: noticeConfig });
  res.json({ ok: true, notice: noticeConfig });
});

wss.on("connection", (s, req) => {
  const ip = getClientIp(req);
  s.ip = ip;
  s.sessionId = `u_${clientSeq++}`;
  s.connectedAt = new Date().toISOString();
  s.division = "Any division";
  s.gender = "Any gender";
  s.dead = false;

  clients.add(s);
  s.on("pong", () => { s.dead = false; });

  if (blockedIps.has(s.ip)) {
    stats.blockedAttempts++;
    send(s, { type: "blocked", message: "Your connection has been blocked by admin." });
    s.close(4003, "Blocked by admin");
    return;
  }

  send(s, { type: "notice", notice: noticeConfig });
  broadcastOnline();

  s.on("message", (raw) => {
    if (blockedIps.has(s.ip)) {
      stats.blockedAttempts++;
      send(s, { type: "blocked", message: "Your connection has been blocked by admin." });
      return;
    }

    let d;
    try { d = JSON.parse(raw); } catch { return; }

    if (d.type === "find") {
      s.division = validDivisions.has(d.division) ? d.division : "Any division";
      s.gender = validGenders.has(d.gender) ? d.gender : "Any gender";
      match(s);
    }

    if (d.type === "skip") {
      end(s, "Your partner moved to the next person.");
      match(s);
    }

    if (d.type === "typing") {
      const partner = partners.get(s);
      if (partner) {
        send(partner, { type: "typing", isTyping: Boolean(d.isTyping) });
      }
    }

    if (d.type === "message") {
      const t = typeof d.text === "string" ? d.text.trim().slice(0, 1000) : "";
      const partner = partners.get(s);
      if (t && partner && !blockedIps.has(partner.ip)) {
        stats.totalMessages++;
        const msgId = `m_${Date.now()}_${msgSeq++}`;
        const localKey = typeof d.localKey === "string" ? d.localKey : null;
        send(s, { type: "sent", id: msgId, localKey });
        send(partner, { type: "message", id: msgId, text: t });
      }
    }

    if (d.type === "seen") {
      const partner = partners.get(s);
      const ids = Array.isArray(d.ids) ? d.ids.filter((x) => typeof x === "string").slice(0, 50) : [];
      if (partner && ids.length > 0) {
        send(partner, { type: "seen", ids });
      }
    }

    if (d.type === "leave") {
      dequeue(s);
      end(s);
      send(s, { type: "left" });
    }
  });

  s.on("close", () => {
    clients.delete(s);
    dequeue(s);
    end(s);
    broadcastOnline();
  });
});

const timer = setInterval(() => {
  for (const s of wss.clients) {
    if (s.dead) { s.terminate(); continue; }
    s.dead = true;
    s.ping();
  }
}, 30000);

server.listen(process.env.PORT || 3000, "0.0.0.0", () => {
  console.log("Golpo listening on port " + (process.env.PORT || 3000));
});
