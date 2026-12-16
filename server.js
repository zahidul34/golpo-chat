const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const path = require("path");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_, res) => res.json({ ok: true }));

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
const send = (s, o) => {
  if (s && s.readyState === WebSocket.OPEN) s.send(JSON.stringify(o));
};

let msgSeq = 1;

function broadcastOnline() {
  let count = 0;
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) count++;
  }
  const msg = JSON.stringify({ type: "online", count });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(msg);
  }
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
    a.readyState === WebSocket.OPEN &&
    b.readyState === WebSocket.OPEN &&
    divisionMatches(a.division, b.division) &&
    genderMatches(a.gender, b.gender)
  );
}

function match(s) {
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

wss.on("connection", (s) => {
  s.division = "Any division";
  s.gender = "Any gender";
  s.dead = false;
  s.on("pong", () => { s.dead = false; });
  broadcastOnline();

  s.on("message", (raw) => {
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
      if (t && partner) {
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

server.listen(process.env.PORT || 3000, "0.0.0.0", () => console.log("Golpo listening on port " + (process.env.PORT || 3000)));
