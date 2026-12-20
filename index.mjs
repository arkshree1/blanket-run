// Blanket Run
// A dispatch board for a winter clothing drive.
// One Lambda serves the page and the API. DynamoDB holds the runs.

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  ScanCommand,
  UpdateCommand,
  PutCommand,
  GetCommand
} from "@aws-sdk/lib-dynamodb";

const TABLE = process.env.TABLE_NAME || "blanket-bundles";
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));

// Characters that cannot be mistaken for each other when read off a phone
// screen in the dark, or written on a slip of paper. No O/0, no I/1/L.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const handoverCode = () =>
  Array.from({ length: 4 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join("");

const SEED = [
  { id: "BR-01", point: "Koramangala 5th Block", area: "South", px: 12.935, py: 77.624,
    contents: "12 blankets, 8 jackets", shelter: "Hope Night Shelter, Ejipura", sx: 12.942, sy: 77.627, people: 20 },
  { id: "BR-02", point: "Indiranagar 100 Feet Road", area: "East", px: 12.971, py: 77.640,
    contents: "25 blankets", shelter: "Seva Ashraya, Domlur", sx: 12.961, sy: 77.638, people: 25 },
  { id: "BR-03", point: "Jayanagar 4th Block", area: "South", px: 12.925, py: 77.583,
    contents: "10 quilts, 15 sweaters", shelter: "Nirmala Shelter, Wilson Garden", sx: 12.946, sy: 77.595, people: 15 },
  { id: "BR-04", point: "Whitefield, Varthur Road", area: "East", px: 12.970, py: 77.750,
    contents: "30 blankets, 12 woollen caps", shelter: "Aasara Home, Marathahalli", sx: 12.956, sy: 77.701, people: 30 },
  { id: "BR-05", point: "Yeshwanthpur Circle", area: "North", px: 13.028, py: 77.550,
    contents: "18 jackets", shelter: "Shanti Shelter, Malleshwaram", sx: 13.003, sy: 77.569, people: 18 },
  { id: "BR-06", point: "Majestic, Gubbi Thotadappa Road", area: "Central", px: 12.977, py: 77.572,
    contents: "40 blankets", shelter: "City Rain Basera, Gandhi Nagar", sx: 12.978, sy: 77.575, people: 40 },
  { id: "BR-07", point: "Banashankari 2nd Stage", area: "South", px: 12.925, py: 77.546,
    contents: "22 blankets, 10 shawls", shelter: "Karunya Home, Kathriguppe", sx: 12.928, sy: 77.545, people: 22 },
  { id: "BR-08", point: "Hebbal Flyover, service road", area: "North", px: 13.035, py: 77.591,
    contents: "16 quilts", shelter: "Mother Teresa Shelter, RT Nagar", sx: 13.021, sy: 77.594, people: 16 }
];

async function listRuns() {
  const out = await db.send(new ScanCommand({ TableName: TABLE }));
  let items = out.Items || [];

  if (items.length === 0) {
    for (const r of SEED) {
      await db.send(new PutCommand({
        TableName: TABLE,
        Item: { ...r, status: "waiting", volunteer: null, code: null, takenAt: null, deliveredAt: null },
        ConditionExpression: "attribute_not_exists(id)"
      }));
    }
    items = SEED.map(r => ({ ...r, status: "waiting", volunteer: null, code: null, takenAt: null, deliveredAt: null }));
  }

  items.sort((a, b) => a.id.localeCompare(b.id));
  return items;
}

// Two volunteers tapping the same run at the same second is the whole problem.
// DynamoDB evaluates the condition and writes in one atomic step, so exactly
// one of them wins and the other is told who beat them.
async function takeRun(id, volunteer) {
  const code = handoverCode();
  try {
    const out = await db.send(new UpdateCommand({
      TableName: TABLE,
      Key: { id },
      UpdateExpression: "SET #s = :out, volunteer = :who, takenAt = :now, code = :code",
      ConditionExpression: "#s = :waiting",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: {
        ":out": "out", ":waiting": "waiting",
        ":who": volunteer, ":now": new Date().toISOString(), ":code": code
      },
      ReturnValues: "ALL_NEW"
    }));
    return { ok: true, run: out.Attributes };
  } catch (err) {
    if (err.name === "ConditionalCheckFailedException") {
      const cur = await db.send(new GetCommand({ TableName: TABLE, Key: { id } }));
      return { ok: false, reason: "gone", volunteer: cur.Item?.volunteer || null, status: cur.Item?.status };
    }
    throw err;
  }
}

// The shelter closes the loop by reading the four characters off the
// volunteer's phone. The condition checks the code, so a run cannot be
// marked delivered by anyone who was not actually there.
async function deliverRun(id, code) {
  try {
    const out = await db.send(new UpdateCommand({
      TableName: TABLE,
      Key: { id },
      UpdateExpression: "SET #s = :done, deliveredAt = :now",
      ConditionExpression: "#s = :out AND code = :code",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: {
        ":done": "delivered", ":out": "out",
        ":code": code.toUpperCase().trim(), ":now": new Date().toISOString()
      },
      ReturnValues: "ALL_NEW"
    }));
    return { ok: true, run: out.Attributes };
  } catch (err) {
    if (err.name === "ConditionalCheckFailedException") {
      const cur = await db.send(new GetCommand({ TableName: TABLE, Key: { id } }));
      if (cur.Item?.status === "delivered") return { ok: false, reason: "already" };
      if (cur.Item?.status === "waiting") return { ok: false, reason: "not-out" };
      return { ok: false, reason: "wrong-code" };
    }
    throw err;
  }
}

async function putBack(id, volunteer) {
  try {
    const out = await db.send(new UpdateCommand({
      TableName: TABLE,
      Key: { id },
      UpdateExpression: "SET #s = :waiting, volunteer = :z, takenAt = :z, code = :z",
      ConditionExpression: "#s = :out AND volunteer = :who",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":waiting": "waiting", ":out": "out", ":who": volunteer, ":z": null },
      ReturnValues: "ALL_NEW"
    }));
    return { ok: true, run: out.Attributes };
  } catch (err) {
    if (err.name === "ConditionalCheckFailedException") return { ok: false, reason: "not-yours" };
    throw err;
  }
}

const json = (code, body) => ({
  statusCode: code,
  headers: { "content-type": "application/json", "cache-control": "no-store" },
  body: JSON.stringify(body)
});

const clean = s => String(s || "").trim().slice(0, 40);

export const handler = async (event) => {
  const path = event.rawPath || "/";
  const method = event.requestContext?.http?.method || "GET";

  try {
    if (path === "/api/runs" && method === "GET") {
      return json(200, { runs: await listRuns(), now: new Date().toISOString() });
    }

    if (method === "POST") {
      const body = JSON.parse(event.body || "{}");

      if (path === "/api/take") {
        if (!body.id || !clean(body.volunteer)) return json(400, { error: "id and volunteer required" });
        const r = await takeRun(body.id, clean(body.volunteer));
        return json(r.ok ? 200 : 409, r);
      }

      if (path === "/api/deliver") {
        if (!body.id || !body.code) return json(400, { error: "id and code required" });
        const r = await deliverRun(body.id, String(body.code));
        return json(r.ok ? 200 : 409, r);
      }

      if (path === "/api/putback") {
        if (!body.id || !clean(body.volunteer)) return json(400, { error: "id and volunteer required" });
        const r = await putBack(body.id, clean(body.volunteer));
        return json(r.ok ? 200 : 409, r);
      }
    }

    return {
      statusCode: 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      body: PAGE
    };
  } catch (err) {
    console.error(err);
    return json(500, { error: err.message });
  }
};



const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Blanket Run - winter drive dispatch, Bengaluru</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
<style>
:root{
  --ink:#101d2e; --line:#15263d; --mut:#5d6b7e; --faint:#8b97a6;
  --paper:#eef1f5; --card:#ffffff; --rule:#d9e0e9;
  --blue:#1853c7; --blue2:#e7eefc;
  --amber:#e0912a; --amber2:#fdf1dc;
  --red:#cf2e26; --red2:#fbe7e5;
  --green:#2d7a4f;
}
*{box-sizing:border-box;margin:0;padding:0}
html{-webkit-text-size-adjust:100%}
body{
  background:var(--paper); color:var(--ink);
  font:400 15px/1.5 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
  -webkit-font-smoothing:antialiased; padding-bottom:40px;
}
.wrap{max-width:820px;margin:0 auto;padding:0 16px}
.lab{font-size:10.5px;font-weight:700;letter-spacing:.15em;text-transform:uppercase;color:var(--mut);margin:26px 0 9px}
.card{background:var(--card);border:2.5px solid var(--line);border-radius:16px}
.hidden{display:none !important}

/* ---------- top bar ---------- */
.top{display:flex;align-items:center;gap:12px;padding:16px 0 0}
.mark{width:34px;height:34px;flex:none}
.brandtx{flex:1;min-width:0}
.brandtx b{display:block;font-size:18px;font-weight:900;letter-spacing:-.025em;line-height:1.1;white-space:nowrap}
.brandtx span{display:block;font-size:8.5px;font-weight:600;letter-spacing:.1em;color:var(--mut);text-transform:uppercase;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.live{display:inline-flex;align-items:center;gap:6px;border:1.5px solid var(--red);color:var(--red);
  background:var(--red2);border-radius:999px;padding:4px 10px;font-size:10.5px;font-weight:700;letter-spacing:.06em;white-space:nowrap}
.dot{width:6px;height:6px;border-radius:50%;background:var(--red);animation:bl 1.6s infinite}
@keyframes bl{0%,100%{opacity:1}50%{opacity:.25}}
.who{display:flex;align-items:center;gap:7px}
.av{width:28px;height:28px;border-radius:50%;flex:none;border:1.5px solid var(--line)}
.who b{font-size:12.5px;font-weight:700;white-space:nowrap;max-width:92px;overflow:hidden;text-overflow:ellipsis}
.evt{display:inline-block;margin-top:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;border:1.5px solid var(--rule);background:#fff;border-radius:8px;
  padding:4px 9px;font-size:10px;font-weight:600;letter-spacing:.04em;color:var(--mut)}

/* ---------- telemetry ---------- */
.tele{padding:12px}
.strip{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center;border:1.5px solid var(--rule);
  background:#f7f9fc;border-radius:9px;padding:7px 10px;font-size:10.5px;font-weight:700;letter-spacing:.05em;color:var(--mut)}
.strip i{font-style:normal;color:var(--blue)}
.spark{display:block;width:100%;height:74px;margin-top:6px}

/* ---------- headline ---------- */
h1{font-size:clamp(28px,7.4vw,40px);font-weight:800;letter-spacing:-.034em;line-height:1.06;margin:18px 0 10px}
h1 em{font-style:normal;color:var(--red)}
.sub{font-size:14.5px;color:var(--mut);line-height:1.55;max-width:46ch}

/* ---------- stat row ---------- */
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin-top:16px}
.st{border:2.5px solid var(--line);border-radius:14px;background:#fff;padding:11px 10px;display:flex;gap:9px;align-items:flex-start}
.st .ic{width:26px;height:26px;border-radius:50%;flex:none;display:grid;place-items:center;font-size:13px}
.st b{display:block;font-size:15px;font-weight:800;letter-spacing:-.01em;line-height:1.15}
.st span{display:block;font-size:10.5px;color:var(--mut);font-weight:500;margin-top:2px;line-height:1.3}
.st.a{background:#fff}.st.a .ic{background:var(--blue2);color:var(--blue)}
.st.b{background:var(--amber2);border-color:var(--amber)}.st.b .ic{background:#fff;color:var(--amber)}
.st.c{background:#fff}.st.c .ic{background:var(--blue2);color:var(--blue)}

/* ---------- map ---------- */
.mapwrap{position:relative;overflow:hidden;padding:0}
#map{display:block;width:100%;height:auto;border-radius:13.5px}
.mctl{position:absolute;top:10px;right:10px;display:flex;gap:6px}
.mbtn{background:#fff;border:1.5px solid var(--line);border-radius:8px;padding:5px 9px;font:700 11px Inter,sans-serif;
  color:var(--ink);cursor:pointer;display:flex;align-items:center;gap:4px;box-shadow:0 1px 3px rgba(16,29,46,.12)}
.mbtn.on{background:var(--ink);color:#fff}
.zoom{position:absolute;right:10px;bottom:40px;display:flex;flex-direction:column;gap:5px}
.zb{width:28px;height:28px;background:#fff;border:1.5px solid var(--line);border-radius:7px;font:700 15px Inter,sans-serif;
  color:var(--ink);cursor:pointer;display:grid;place-items:center;box-shadow:0 1px 3px rgba(16,29,46,.12)}
.tapn{position:absolute;left:50%;transform:translateX(-50%);bottom:10px;background:#fff;border:1.5px solid var(--line);
  border-radius:999px;padding:5px 13px;font-size:10.5px;font-weight:700;letter-spacing:.04em;white-space:nowrap;
  box-shadow:0 2px 6px rgba(16,29,46,.14)}

/* ---------- tabs ---------- */
.tabs{display:flex;gap:7px;overflow-x:auto;padding-bottom:3px;-ms-overflow-style:none;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tab{border:1.5px solid var(--rule);background:#fff;border-radius:9px;padding:6px 12px;font:600 12.5px Inter,sans-serif;
  color:var(--mut);cursor:pointer;white-space:nowrap}
.tab.on{background:var(--amber2);border-color:var(--amber);color:#7a4c07;font-weight:700}

/* ---------- run cards ---------- */
.runs{display:flex;flex-direction:column;gap:10px;margin-top:10px}
.run{display:flex;gap:11px;align-items:center;background:#fff;border:1.5px solid var(--rule);border-radius:14px;padding:10px}
.run.pri{border:2.5px solid var(--blue);padding:9px}
.run.done{opacity:.95}
.thumb{width:74px;height:58px;flex:none;border-radius:9px;overflow:hidden;border:1.5px solid var(--line);background:#dfe5ec}
.thumb svg{display:block;width:100%;height:100%}
.rb{flex:1;min-width:0}
.rtop{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:9.5px;font-weight:700;letter-spacing:.08em;color:var(--mut);text-transform:uppercase}
.rtop .pz{color:var(--red)}
.rt{font-size:13px;font-weight:700;line-height:1.35;margin:3px 0 5px;letter-spacing:-.01em}
.meta{display:flex;flex-wrap:wrap;gap:4px 10px;font-size:11px;color:var(--mut);font-weight:500}
.meta b{font-weight:700;color:var(--ink)}
.ract{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:5px;max-width:132px}
.take{background:var(--blue);color:#fff;border:0;border-radius:9px;padding:9px 13px;font:700 12px Inter,sans-serif;
  cursor:pointer;white-space:nowrap}
.take.sm{background:#fff;color:var(--ink);border:1.5px solid var(--rule);font-weight:600}
.lock{font-size:8.5px;color:var(--faint);font-weight:600;letter-spacing:.03em;white-space:nowrap}
.stamp{border:2px solid var(--line);border-radius:7px;padding:5px 9px;transform:rotate(-7deg);text-align:center;background:#fff}
.stamp b{display:block;font-size:11.5px;font-weight:900;letter-spacing:.06em}
.stamp span{display:block;font-size:6.5px;letter-spacing:.07em;color:var(--mut);font-weight:600}

/* ---------- name field ---------- */
.idbar{display:flex;gap:8px;align-items:center;background:#fff;border:2.5px solid var(--line);border-radius:14px;padding:9px 11px;margin-top:16px}
.idbar label{font-size:10px;font-weight:700;letter-spacing:.12em;color:var(--mut);text-transform:uppercase;white-space:nowrap}
.idbar input{flex:1;min-width:0;border:0;outline:0;font:600 14px Inter,sans-serif;color:var(--ink);background:transparent}
.idbar input::placeholder{color:var(--faint);font-weight:500}

/* ---------- detail view ---------- */
.dtop{display:flex;align-items:center;gap:10px;padding:16px 0 0}
.back{display:inline-flex;align-items:center;gap:5px;background:none;border:0;font:700 12.5px Inter,sans-serif;color:var(--ink);cursor:pointer;white-space:nowrap;flex:none}
.status{flex:1;display:flex;justify-content:center}
.spill{position:relative;display:inline-flex;align-items:center;gap:7px;border:2.5px solid var(--line);border-radius:999px;
  background:#fff;padding:7px 13px;font-size:10.5px;font-weight:800;letter-spacing:.07em;overflow:hidden;white-space:nowrap}
.spill .tri{position:absolute;left:0;right:0;bottom:0;height:3.5px;display:flex}
.spill .tri i{flex:1}
.d1{background:var(--blue)}.d2{background:var(--amber)}.d3{background:var(--red)}
.loc{display:inline-flex;align-items:center;gap:6px;border:1.5px solid var(--rule);background:#f7f9fc;border-radius:7px;
  padding:4px 9px;font-size:9.5px;font-weight:700;letter-spacing:.07em;color:var(--mut);text-transform:uppercase}
.route{font-size:17px;font-weight:800;letter-spacing:-.02em;line-height:1.3;margin:9px 0 11px}
.shots{display:grid;grid-template-columns:1fr 1fr;gap:9px}
.shot{position:relative;border:1.5px solid var(--line);border-radius:10px;overflow:hidden;background:#dfe5ec}
.shot svg{display:block;width:100%;height:auto}
.cap{position:absolute;left:6px;bottom:6px;background:rgba(16,29,46,.82);color:#fff;border-radius:6px;
  padding:3px 7px;font-size:9.5px;font-weight:600;letter-spacing:.01em}
.chips{display:flex;flex-wrap:wrap;gap:7px;margin-top:11px}
.chip{border:1.5px solid var(--rule);background:#fff;border-radius:8px;padding:5px 10px;font-size:11.5px;font-weight:600;color:var(--ink)}
.btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:9px}
.obtn{border:1.5px solid var(--line);background:#fff;border-radius:9px;padding:8px 12px;font:700 12px Inter,sans-serif;
  color:var(--ink);cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:6px}
.okline{display:flex;align-items:center;gap:6px;margin-top:10px;font-size:11.5px;color:var(--mut);font-weight:500}
.okline i{font-style:normal;color:var(--green);font-weight:800}
.gps{display:flex;align-items:center;gap:6px;justify-content:center;border:1.5px solid var(--line);background:#fff;
  border-radius:999px;padding:4px 11px;font-size:9.5px;font-weight:700;letter-spacing:.05em;color:var(--ink);
  position:absolute;left:50%;transform:translateX(-50%);bottom:9px;white-space:nowrap;box-shadow:0 2px 6px rgba(16,29,46,.14)}

/* ---------- ticket ---------- */
.tk{position:relative;background:#fff;border:2.5px solid var(--line);border-radius:16px;margin-top:14px;
  padding:20px 22px 16px;text-align:center;overflow:visible}
.tk .bar{position:absolute;left:-2.5px;right:-2.5px;height:5px;display:flex;overflow:hidden}
.tk .bar.t{top:-2.5px;border-radius:14px 14px 0 0}
.tk .bar.b{bottom:-2.5px;border-radius:0 0 14px 14px}
.tk .bar i{flex:1}
.tk::before,.tk::after{content:"";position:absolute;top:22px;bottom:22px;width:10px;
  background-image:radial-gradient(circle at 5px 11px, var(--paper) 0 3.6px, var(--line) 3.6px 5px, transparent 5.2px);
  background-size:10px 22px;background-repeat:repeat-y}
.tk::before{left:-5.5px}
.tk::after{right:-5.5px}
.tkh{font-size:11.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase}
.codes{display:flex;justify-content:center;align-items:center;gap:9px;margin:13px 0 11px;flex-wrap:wrap}
.cx{width:52px;height:52px;border:2.5px solid var(--line);border-radius:11px;display:grid;place-items:center;
  font-size:26px;font-weight:900;letter-spacing:0}
.cx:nth-child(1){background:var(--blue2);color:var(--blue)}
.cx:nth-child(2){background:var(--amber);color:#fff}
.cx:nth-child(3){background:var(--red);color:#fff}
.cx:nth-child(4){background:var(--blue2);color:var(--blue)}
.cpy{border:1.5px solid var(--line);background:#fff;border-radius:8px;width:30px;height:30px;cursor:pointer;
  display:grid;place-items:center;font-size:13px}
.tkp{font-size:12px;color:var(--mut);line-height:1.5;max-width:40ch;margin:0 auto}
.big{display:block;width:100%;background:var(--blue);color:#fff;border:0;border-radius:11px;padding:13px;
  font:800 14px Inter,sans-serif;letter-spacing:.01em;cursor:pointer;margin-top:13px}
.big.g{background:var(--green)}
.big:disabled{opacity:.45;cursor:not-allowed}
.sec{font-size:9.5px;color:var(--faint);margin-top:7px;font-weight:500}
.kin{width:100%;border:2px solid var(--rule);border-radius:10px;padding:11px;margin-top:11px;text-align:center;
  font:800 20px Inter,sans-serif;letter-spacing:.3em;text-transform:uppercase;outline:0;color:var(--ink)}
.kin:focus{border-color:var(--blue)}

/* ---------- tracker ---------- */
.trk{margin-top:22px;text-align:center}
.trkh{font-size:10.5px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--mut)}
.steps{display:flex;align-items:flex-start;margin-top:13px;position:relative}
.sp{flex:1;position:relative;text-align:center}
.sp .cir{width:17px;height:17px;border-radius:50%;background:#fff;border:2.5px solid var(--rule);margin:0 auto;
  display:grid;place-items:center;font-size:9px;color:#fff;position:relative;z-index:2}
.sp.ok .cir{background:var(--blue);border-color:var(--blue)}
.sp.now .cir{background:var(--amber);border-color:var(--amber)}
.sp .ln{position:absolute;top:8px;height:2.5px;background:var(--rule);z-index:1}
.sp .ln.l{left:0;right:50%}
.sp .ln.r{left:50%;right:0}
.sp .ln.fill{background:var(--blue)}
.sp b{display:block;font-size:12px;font-weight:700;margin-top:7px}
.sp span{display:block;font-size:10px;color:var(--mut);margin-top:1px}

/* ---------- misc ---------- */
.log{text-align:center;font-size:10.5px;color:var(--mut);font-weight:600;margin-top:20px;
  border-top:1.5px solid var(--rule);padding-top:13px;line-height:1.6}
.foot{text-align:center;font-size:9.5px;color:var(--faint);margin-top:9px;letter-spacing:.03em;line-height:1.7}
.up{position:fixed;left:50%;transform:translateX(-50%);bottom:18px;background:var(--ink);color:#fff;
  border-radius:10px;padding:10px 16px;font-size:12.5px;font-weight:600;z-index:60;box-shadow:0 6px 20px rgba(16,29,46,.3);
  max-width:90vw;text-align:center}
.up:empty{display:none}
.up.warn{background:var(--red)}
@media(max-width:470px){
  .take{padding:8px 10px;font-size:11.5px}
  .lock{font-size:7.5px}
  .thumb{width:62px;height:50px}
}
@media(max-width:560px){
  .stats{grid-template-columns:1fr;gap:8px}
  .st{align-items:center}
  .cx{width:46px;height:46px;font-size:23px}
}
@media print{.take,.big,.mctl,.zoom,.tapn,.up,.idbar{display:none}}
</style>
</head>
<body>

<!-- ======================= BOARD ======================= -->
<div id="board" class="wrap">

  <div class="top">
    <svg class="mark" viewBox="0 0 40 40" aria-hidden="true">
      <rect x="4" y="22" width="32" height="6" rx="3" fill="#1853c7"/>
      <rect x="6" y="14.5" width="28" height="6" rx="3" fill="#e0912a"/>
      <rect x="8" y="7" width="24" height="6" rx="3" fill="#cf2e26"/>
      <rect x="4" y="30" width="32" height="4" rx="2" fill="#101d2e"/>
    </svg>
    <div class="brandtx">
      <b>BLANKET.RUN</b>
      <span>Bengaluru winter drive &middot; est. 2026</span>
    </div>
    <div class="live"><i class="dot"></i><span id="clock">LIVE</span></div>
  </div>

  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
    <div class="evt">&#9670; WeMakeDevs &times; AWS Builder Center &middot; Winter Hacks '26</div>
    <div class="who">
      <svg class="av" viewBox="0 0 40 40"><circle cx="20" cy="20" r="20" fill="#e7eefc"/><circle cx="20" cy="16" r="6.5" fill="#1853c7"/><path d="M6 40c2-8 7-11 14-11s12 3 14 11z" fill="#1853c7"/></svg>
      <b id="hname">Volunteer</b>
    </div>
  </div>

  <div class="lab">The night watch telemetry</div>
  <div class="card tele">
    <div class="strip">
      <span><i>&#10052;</i> 14&deg;C NIGHT WATCH</span><span>&middot;</span>
      <span id="needstrip">BUNDLES NEEDED TONIGHT</span><span>&middot;</span>
      <span>CRITICAL WINDOW 18:30&ndash;05:00</span>
    </div>
    <svg class="spark" viewBox="0 0 600 74" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="fg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#1853c7" stop-opacity=".16"/><stop offset="1" stop-color="#1853c7" stop-opacity="0"/>
      </linearGradient></defs>
      <path d="M20 54 L20 28 L120 20 L220 30 L320 34 L420 42 L520 48 L580 52 L580 54 Z" fill="url(#fg)"/>
      <path d="M20 28 L120 20 L220 30 L320 34 L420 42 L520 48 L580 52" fill="none" stroke="#1853c7" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
      <g fill="#1853c7"><circle cx="20" cy="28" r="4"/><circle cx="120" cy="20" r="4"/><circle cx="220" cy="30" r="4"/><circle cx="320" cy="34" r="5.5"/><circle cx="420" cy="42" r="4"/><circle cx="520" cy="48" r="4"/><circle cx="580" cy="52" r="4"/></g>
      <circle cx="320" cy="34" r="2.2" fill="#fff"/>
      <g font-family="Inter,sans-serif" font-size="12" font-weight="700" fill="#5d6b7e">
        <text x="20" y="70">16&deg;C</text>
        <text x="320" y="20" text-anchor="middle" fill="#101d2e">14&deg;C</text>
        <text x="320" y="70" text-anchor="middle">NOW</text>
        <text x="580" y="70" text-anchor="end">11&deg;C 03:00</text>
      </g>
    </svg>
  </div>

  <h1><em id="hcount">0</em> <span id="hword">people are still waiting for a blanket tonight.</span></h1>
  <p class="sub">Warm bundles pile up at collection points while shelters stay short.<br>Claim a run to drive blankets across Bengaluru tonight.</p>

  <div class="stats">
    <div class="st a"><div class="ic">&#128230;</div><div><b id="s1">0 open runs</b><span id="s1b">bundles waiting</span></div></div>
    <div class="st b"><div class="ic">&#128666;</div><div><b id="s2">0 on the road</b><span id="s2b">nobody driving</span></div></div>
    <div class="st c"><div class="ic">&#10004;</div><div><b id="s3">0 delivered</b><span id="s3b">blankets verified</span></div></div>
  </div>

  <div class="lab">High-res interactive dispatch map</div>
  <div class="card mapwrap">
    <svg id="map" viewBox="0 0 680 486" aria-label="Dispatch map of Bengaluru"></svg>
    <div class="mctl">
      <button class="mbtn on" id="mv">&#128506; Map View</button>
      <button class="mbtn" id="lv">&#9776; List View</button>
    </div>
    <div class="zoom"><button class="zb" id="zi">+</button><button class="zb" id="zo">&minus;</button></div>
    <div class="tapn">&#128072; Tap a pin on map to claim run</div>
  </div>

  <div class="idbar">
    <label for="who">Volunteer on shift</label>
    <input id="who" placeholder="type your name to claim a run" autocomplete="name" maxlength="40">
  </div>

  <div class="lab">Interactive manifest / visual run cards</div>
  <div class="tabs">
    <button class="tab on" data-f="all">All Open (0)</button>
    <button class="tab" data-f="waiting">Waiting (0)</button>
    <button class="tab" data-f="out">En Route (0)</button>
    <button class="tab" data-f="delivered">Delivered (0)</button>
  </div>
  <div class="runs" id="runs"></div>

  <div class="log" id="log">Live log loading</div>
  <div class="foot">AWS Lambda &middot; Amazon DynamoDB &middot; ap-south-1 Mumbai &middot; Built for WeMakeDevs &times; AWS Winter Hacks 2026 &middot; Instant conditional-write locks.</div>
</div>

<!-- ======================= DETAIL ======================= -->
<div id="detail" class="wrap hidden">

  <div class="dtop">
    <button class="back" id="back">&larr; Back to Board</button>
    <div class="status">
      <span class="spill" id="spill">&#9679; ON THE ROAD &middot; RUN <span id="drid">BR</span>
        <span class="tri"><i class="d1"></i><i class="d2"></i><i class="d3"></i></span>
      </span>
    </div>
    <div class="who">
      <svg class="av" viewBox="0 0 40 40"><circle cx="20" cy="20" r="20" fill="#e7eefc"/><circle cx="20" cy="16" r="6.5" fill="#1853c7"/><path d="M6 40c2-8 7-11 14-11s12 3 14 11z" fill="#1853c7"/></svg>
      <b id="dname">You</b>
    </div>
  </div>

  <div class="card" style="padding:13px;margin-top:14px">
    <div class="loc">&#128205; <span id="darea">BENGALURU</span> &middot; RUN <span id="drid2">BR</span> ACTIVE</div>
    <div class="route" id="droute">Collection point &rarr; Shelter</div>

    <div class="shots">
      <div class="shot">
        <svg viewBox="0 0 300 190" aria-label="Bundles loaded at the collection point">
          <rect width="300" height="190" fill="#e9eef4"/>
          <rect y="128" width="300" height="62" fill="#cfd8e3"/>
          <rect y="124" width="300" height="5" fill="#b8c4d2"/>
          <circle cx="248" cy="44" r="21" fill="#f3dfae"/>
          <path d="M0 108h300v18H0z" fill="#c3cedb"/>
          <g>
            <path d="M34 150V86c0-16 11-26 27-26h74c15 0 24 7 30 18l14 26h14c11 0 17 7 17 17v29z" fill="#1d2d44"/>
            <path d="M44 92c0-9 6-15 15-15h58v26H44z" fill="#9fb6d4"/>
            <path d="M126 77h14c9 0 14 4 18 11l8 15h-40z" fill="#9fb6d4"/>
            <path d="M163 44l38 14-3 7-38-14z" fill="#45587a"/>
            <path d="M166 50h44c7 0 11 4 11 10v38h-55z" fill="#2b3e5c"/>
            <g>
              <rect x="172" y="88" width="46" height="7" rx="3.5" fill="#cf2e26"/>
              <rect x="172" y="79" width="46" height="7" rx="3.5" fill="#e0912a"/>
              <rect x="172" y="70" width="46" height="7" rx="3.5" fill="#2d7a4f"/>
              <rect x="172" y="61" width="46" height="7" rx="3.5" fill="#1853c7"/>
              <rect x="174" y="52" width="42" height="7" rx="3.5" fill="#b14ea8"/>
            </g>
            <circle cx="72" cy="150" r="17" fill="#101d2e"/><circle cx="72" cy="150" r="7" fill="#9fb6d4"/>
            <circle cx="176" cy="150" r="17" fill="#101d2e"/><circle cx="176" cy="150" r="7" fill="#9fb6d4"/>
          </g>
          <g>
            <circle cx="241" cy="86" r="10" fill="#8a5a3b"/>
            <path d="M231 148v-36c0-10 5-16 10-16s10 6 10 16v36z" fill="#1853c7"/>
            <rect x="228" y="103" width="26" height="13" rx="3" fill="#e0912a"/>
            <rect x="233" y="148" width="7" height="14" fill="#2b3e5c"/><rect x="243" y="148" width="7" height="14" fill="#2b3e5c"/>
          </g>
          <g>
            <circle cx="275" cy="92" r="9" fill="#70482f"/>
            <path d="M266 150v-34c0-9 4-15 9-15s9 6 9 15v34z" fill="#2d7a4f"/>
            <rect x="268" y="150" width="6" height="13" fill="#2b3e5c"/><rect x="277" y="150" width="6" height="13" fill="#2b3e5c"/>
          </g>
        </svg>
        <div class="cap" id="cap1">Bundles</div>
      </div>
      <div class="shot">
        <svg viewBox="0 0 300 190" aria-label="Destination shelter">
          <rect width="300" height="190" fill="#e4ebf2"/>
          <rect y="150" width="300" height="40" fill="#c9d4e0"/>
          <rect x="20" y="40" width="260" height="112" fill="#f2ece0"/>
          <rect x="20" y="40" width="260" height="11" fill="#d8cfbd"/>
          <rect x="14" y="33" width="272" height="9" rx="2" fill="#b9ad96"/>
          <rect x="74" y="56" width="152" height="30" rx="4" fill="#1853c7"/>
          <rect x="79" y="61" width="142" height="20" rx="2" fill="#fff"/>
          <text x="150" y="75" text-anchor="middle" font-family="Inter,sans-serif" font-size="11.5" font-weight="800" fill="#1853c7" id="sheltertx">SHELTER</text>
          <rect x="36" y="98" width="42" height="34" fill="#9fb6d4"/><rect x="36" y="98" width="42" height="34" fill="none" stroke="#7d8ea6" stroke-width="2"/>
          <path d="M57 98v34M36 115h42" stroke="#7d8ea6" stroke-width="2"/>
          <rect x="222" y="98" width="42" height="34" fill="#9fb6d4"/><rect x="222" y="98" width="42" height="34" fill="none" stroke="#7d8ea6" stroke-width="2"/>
          <path d="M243 98v34M222 115h42" stroke="#7d8ea6" stroke-width="2"/>
          <rect x="126" y="98" width="48" height="54" rx="2" fill="#6b4b33"/>
          <rect x="131" y="103" width="38" height="49" fill="#8a6343"/>
          <circle cx="163" cy="128" r="2.6" fill="#f2ece0"/>
          <g stroke="#7d8ea6" stroke-width="3">
            <path d="M8 152v-26M8 126h78M86 152v-26M30 152v-20M52 152v-20M68 152v-20"/>
            <path d="M214 152v-26M214 126h78M292 152v-26M236 152v-20M258 152v-20M274 152v-20"/>
          </g>
          <g><rect x="282" y="112" width="7" height="40" fill="#6b4b33"/><circle cx="286" cy="104" r="17" fill="#2d7a4f"/><circle cx="274" cy="112" r="11" fill="#357f56"/></g>
        </svg>
        <div class="cap">&#127969; Destination shelter</div>
      </div>
    </div>

    <div class="chips" id="dchips"></div>
    <div class="btns">
      <a class="obtn" id="gmap" target="_blank" rel="noopener">&#128506; Open in Google Maps &#8599;</a>
      <button class="obtn" id="callp">&#128222; Call Collection Point</button>
    </div>
    <div class="okline"><i>&#10003;</i> <span id="dpick">Picked up</span></div>
  </div>

  <div class="card mapwrap" style="margin-top:12px">
    <svg id="dmap" viewBox="0 0 680 300" aria-label="Route to the shelter"></svg>
    <div class="gps">&#128752; LIVE GPS ROUTING ACTIVE &middot; <span id="chase">conditional-write lock held</span></div>
  </div>

  <div class="tk">
    <span class="bar t"><i class="d1"></i><i class="d2"></i><i class="d3"></i></span>
    <div class="tkh">&#128273; Give this code to shelter staff on arrival</div>
    <div class="codes" id="codes"></div>
    <p class="tkp">Tell the shelter coordinator at <b id="dshelter">the shelter</b> to enter these 4 characters on their device. Once entered, the run closes instantly.</p>
    <input class="kin" id="kin" placeholder="&#183;&#183;&#183;&#183;" maxlength="4" autocomplete="off" spellcheck="false">
    <button class="big" id="confirm">&#10003; Confirm delivery &amp; handover</button>
    <div class="sec">&#128274; Secured via AWS DynamoDB conditional write. Instant lock.</div>
    <button class="obtn" id="release" style="margin-top:10px">&#8617; Put this run back on the board</button>
    <span class="bar b"><i class="d1"></i><i class="d2"></i><i class="d3"></i></span>
  </div>

  <div class="trk">
    <div class="trkh">3-step visual progress tracker</div>
    <div class="steps">
      <div class="sp ok" id="p1"><span class="ln r fill"></span><div class="cir">&#10003;</div><b>Picked up &#128230;</b><span>Completed</span></div>
      <div class="sp now" id="p2"><span class="ln l fill"></span><span class="ln r"></span><div class="cir"></div><b>Driving &#128666;</b><span>Active</span></div>
      <div class="sp" id="p3"><span class="ln l"></span><div class="cir"></div><b>Handover &#128273;</b><span id="p3s">Awaiting shelter code</span></div>
    </div>
  </div>

  <div class="log" id="dlog"></div>
  <div class="foot">AWS Lambda &middot; Amazon DynamoDB ap-south-1 &middot; Built for WeMakeDevs &times; AWS Winter Hacks 2026 &middot; Instant conditional-write locks.</div>
</div>

<div class="up" id="say"></div>

<script>
function $(s){return document.querySelector(s);}
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){
  return {"&":"&amp;","<":"&lt;",">":"&gt;","\\u0022":"&quot;"}[c];});}
function me(){return ($("#who").value||"").trim();}
function say(m,warn){var e=$("#say");e.textContent=m;e.className="up"+(warn?" warn":"");
  clearTimeout(say.t);say.t=setTimeout(function(){e.textContent="";},4200);}
function mins(iso){return iso?Math.max(0,Math.round((Date.now()-new Date(iso).getTime())/60000)):null;}
function ago(iso){var m=mins(iso);if(m==null)return"";return m<1?"just now":m+"m ago";}
function tick(){$("#clock").textContent="LIVE &#183; ".replace("&#183;","\\u00b7")+
  new Date().toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit",hour12:false,timeZone:"Asia/Kolkata"})+" IST";}

function km(a,b,c,d){var R=6371,t=Math.PI/180;
  var dx=(c-a)*t,dy=(d-b)*t;
  var h=Math.sin(dx/2)*Math.sin(dx/2)+Math.cos(a*t)*Math.cos(c*t)*Math.sin(dy/2)*Math.sin(dy/2);
  return R*2*Math.atan2(Math.sqrt(h),Math.sqrt(1-h));}
function eta(k){return Math.max(3,Math.round(k/18*60));}

var RUNS=[],FILTER="all",OPEN=null,ZOOM=1;
var W=680,H=486,PAD=54,LAT0=12.900,LAT1=13.060,LNG0=77.520,LNG1=77.780;
function mx(l){return PAD+(l-LNG0)/(LNG1-LNG0)*(W-PAD*2);}
function my(l){return H-PAD-(l-LAT0)/(LAT1-LAT0)*(H-PAD*2);}

var AREAS=[
 {n:"HEBBAL",la:13.046,lo:77.600,dy:-30},{n:"YESHWANTHPUR",la:13.030,lo:77.533,dy:34},
 {n:"RT NAGAR",la:13.012,lo:77.622,dy:0},{n:"MAJESTIC",la:12.968,lo:77.560,dy:30},
 {n:"INDIRANAGAR",la:12.992,lo:77.660,dy:0},{n:"WHITEFIELD",la:12.952,lo:77.754,dy:30},
 {n:"MARATHAHALLI",la:12.946,lo:77.694,dy:14},{n:"KORAMANGALA",la:12.926,lo:77.636,dy:30},
 {n:"JAYANAGAR",la:12.906,lo:77.596,dy:22},{n:"BANASHANKARI",la:12.906,lo:77.540,dy:22},
 {n:"SHIVAJI NAGAR",la:13.000,lo:77.596,dy:0}
];

function mapBase(w,h){
  var s="";
  s+='<rect width="'+w+'" height="'+h+'" fill="#eef1f3"/>';
  s+='<g fill="#dfeadb">';
  s+='<ellipse cx="'+mx(77.595)+'" cy="'+my(12.976)+'" rx="34" ry="22"/>';
  s+='<ellipse cx="'+mx(77.585)+'" cy="'+my(12.950)+'" rx="30" ry="20"/>';
  s+='<ellipse cx="'+mx(77.730)+'" cy="'+my(13.010)+'" rx="40" ry="24"/>';
  s+='</g>';
  s+='<g fill="#d3e3f1">';
  s+='<ellipse cx="'+mx(77.675)+'" cy="'+my(12.930)+'" rx="52" ry="26"/>';
  s+='<ellipse cx="'+mx(77.620)+'" cy="'+my(12.985)+'" rx="18" ry="10"/>';
  s+='<ellipse cx="'+mx(77.560)+'" cy="'+my(13.045)+'" rx="22" ry="11"/>';
  s+='</g>';
  var ring='M '+mx(77.560)+' '+my(13.030)+' C '+mx(77.660)+' '+my(13.055)+', '+mx(77.740)+' '+my(12.990)+', '+
    mx(77.735)+' '+my(12.935)+' C '+mx(77.720)+' '+my(12.890)+', '+mx(77.600)+' '+my(12.880)+', '+
    mx(77.540)+' '+my(12.915)+' C '+mx(77.505)+' '+my(12.960)+', '+mx(77.515)+' '+my(13.010)+', '+mx(77.560)+' '+my(13.030)+' Z';
  s+='<path d="'+ring+'" fill="none" stroke="#c6cfd8" stroke-width="9"/>';
  s+='<path d="'+ring+'" fill="none" stroke="#ffffff" stroke-width="5.5"/>';
  var spokes=[[77.566,12.972,77.591,13.050],[77.566,12.972,77.748,12.978],[77.566,12.972,77.585,12.905],
              [77.566,12.972,77.527,12.940],[77.566,12.972,77.645,12.930],[77.645,12.978,77.700,13.030]];
  for(var i=0;i<spokes.length;i++){
    var d="M "+mx(spokes[i][0])+" "+my(spokes[i][1])+" L "+mx(spokes[i][2])+" "+my(spokes[i][3]);
    s+='<path d="'+d+'" stroke="#c6cfd8" stroke-width="7" fill="none" stroke-linecap="round"/>';
    s+='<path d="'+d+'" stroke="#ffffff" stroke-width="4" fill="none" stroke-linecap="round"/>';
  }
  return s;
}

function drawMap(){
  var s=mapBase(W,H);
  var i,r;
  for(i=0;i<AREAS.length;i++){
    s+='<text x="'+mx(AREAS[i].lo)+'" y="'+(my(AREAS[i].la)+AREAS[i].dy)+'" text-anchor="middle" font-family="Inter,sans-serif" '+
       'font-size="10" font-weight="700" letter-spacing="1.1" fill="#8e9bab" '+
       'paint-order="stroke" stroke="#eef1f3" stroke-width="3.5" stroke-linejoin="round">'+AREAS[i].n+'</text>';
  }
  for(i=0;i<RUNS.length;i++){
    r=RUNS[i];
    var hx=mx(r.py),hy=my(r.px),sx2=mx(r.sy),sy2=my(r.sx);
    var vx=sx2-hx,vy=sy2-hy,dist=Math.sqrt(vx*vx+vy*vy)||1;
    if(dist<54){sx2=hx+vx/dist*58+16;sy2=hy+vy/dist*58+42;
                vx=sx2-hx;vy=sy2-hy;dist=Math.sqrt(vx*vx+vy*vy)||1;}
    var bul=Math.max(30,dist*0.26);
    var ux=-vy/dist,uy=vx/dist;
    var ccx=(hx+sx2)/2+ux*bul,ccy=(hy+sy2)/2+uy*bul;
    if(ccy>(hy+sy2)/2){ccx=(hx+sx2)/2-ux*bul;ccy=(hy+sy2)/2-uy*bul;}
    var apx=0.25*hx+0.5*ccx+0.25*sx2,apy=0.25*hy+0.5*ccy+0.25*sy2;
    var dd='M '+hx+' '+hy+' Q '+ccx+' '+ccy+' '+sx2+' '+sy2;
    if(r.status==="out"){
      s+='<path d="'+dd+'" fill="none" stroke="#ffffff" stroke-width="9" stroke-linecap="round"/>';
      s+='<path d="'+dd+'" fill="none" stroke="#1853c7" stroke-width="5" stroke-linecap="round"/>';
      s+='<circle cx="'+apx+'" cy="'+apy+'" r="13" fill="#e0912a" stroke="#101d2e" stroke-width="2.2"/>';
      s+='<text x="'+apx+'" y="'+(apy+4.5)+'" text-anchor="middle" font-size="12">&#128666;</text>';
    }else if(r.status==="delivered"){
      s+='<path d="'+dd+'" fill="none" stroke="#2d7a4f" stroke-width="3" stroke-linecap="round" stroke-dasharray="7 6" opacity=".75"/>';
    }else{
      s+='<path d="'+dd+'" fill="none" stroke="#a9b6c5" stroke-width="2" stroke-linecap="round" stroke-dasharray="3 6"/>';
    }
    var sc=r.status==="delivered"?"#2d7a4f":"#101d2e";
    s+='<g><circle cx="'+sx2+'" cy="'+sy2+'" r="10" fill="#ffffff" stroke="'+sc+'" stroke-width="2.2"/>'+
       '<text x="'+sx2+'" y="'+(sy2+4)+'" text-anchor="middle" font-size="10">&#127969;</text></g>';
  }
  for(i=0;i<RUNS.length;i++){
    r=RUNS[i];
    if(r.status==="delivered")continue;
    var x=mx(r.py),y=my(r.px);
    var fill=r.status==="out"?"#fdf1dc":"#ffffff";
    var strk=r.status==="out"?"#e0912a":"#101d2e";
    var txt=String(r.people);
    var wdt=36+txt.length*8;
    s+='<g class="pin" data-id="'+r.id+'" style="cursor:pointer">';
    s+='<path d="M '+(x-5)+' '+(y+10)+' L '+x+' '+(y+18)+' L '+(x+5)+' '+(y+10)+' Z" fill="'+strk+'"/>';
    s+='<rect x="'+(x-wdt/2)+'" y="'+(y-14)+'" width="'+wdt+'" height="26" rx="13" fill="'+fill+'" stroke="'+strk+'" stroke-width="2.4"/>';
    s+='<text x="'+(x-wdt/2+13)+'" y="'+(y+3.5)+'" text-anchor="middle" font-size="12">&#128230;</text>';
    s+='<text x="'+(x-wdt/2+wdt-13)+'" y="'+(y+4)+'" text-anchor="middle" font-family="Inter,sans-serif" '+
       'font-size="12" font-weight="800" fill="#101d2e">'+txt+'</text>';
    s+='</g>';
  }
  var m=$("#map");
  m.setAttribute("viewBox",(W*(1-1/ZOOM)/2)+" "+(H*(1-1/ZOOM)/2)+" "+(W/ZOOM)+" "+(H/ZOOM));
  m.innerHTML=s;
  var pins=m.querySelectorAll(".pin");
  for(i=0;i<pins.length;i++){
    pins[i].addEventListener("click",function(){
      var id=this.getAttribute("data-id");
      var run=find(id);
      if(run&&run.status==="out"){openRun(id);return;}
      take(id);
    });
  }
}

function drawDMap(r){
  var w=680,h=300;
  var ax=120,ay=200,bx=560,by=90;
  var s='<rect width="'+w+'" height="'+h+'" fill="#eef1f3"/>';
  s+='<g fill="#dfeadb"><ellipse cx="300" cy="220" rx="90" ry="44"/><ellipse cx="610" cy="235" rx="70" ry="38"/></g>';
  s+='<g fill="#d3e3f1"><ellipse cx="470" cy="38" rx="110" ry="30"/></g>';
  var rd=[[0,160,680,118],[250,0,310,300],[0,250,680,268],[480,0,520,300]];
  for(var i=0;i<rd.length;i++){
    var d="M "+rd[i][0]+" "+rd[i][1]+" L "+rd[i][2]+" "+rd[i][3];
    s+='<path d="'+d+'" stroke="#c6cfd8" stroke-width="12" fill="none"/>';
    s+='<path d="'+d+'" stroke="#ffffff" stroke-width="7" fill="none"/>';
  }
  var path="M "+ax+" "+ay+" C 200 200, 220 120, 320 125 C 420 130, 430 95, "+bx+" "+by;
  s+='<path d="'+path+'" fill="none" stroke="#ffffff" stroke-width="12" stroke-linecap="round"/>';
  s+='<path id="rt" d="'+path+'" fill="none" stroke="#1853c7" stroke-width="7" stroke-linecap="round"/>';
  s+='<g><circle cx="'+ax+'" cy="'+ay+'" r="13" fill="#1853c7" stroke="#101d2e" stroke-width="2.5"/>'+
     '<circle cx="'+ax+'" cy="'+ay+'" r="4.5" fill="#fff"/>'+
     '<text x="'+ax+'" y="'+(ay+32)+'" text-anchor="middle" font-family="Inter,sans-serif" font-size="11" font-weight="800" fill="#101d2e">Start</text></g>';
  s+='<g><path d="M '+bx+' '+(by+16)+' l -13 -18 a 16 16 0 1 1 26 0 Z" fill="#cf2e26" stroke="#101d2e" stroke-width="2.5" stroke-linejoin="round"/>'+
     '<text x="'+bx+'" y="'+(by-8)+'" text-anchor="middle" font-size="13">&#127969;</text>'+
     '<text x="'+bx+'" y="'+(by+34)+'" text-anchor="middle" font-family="Inter,sans-serif" font-size="11" font-weight="800" fill="#101d2e">Shelter</text></g>';
  s+='<g><circle cx="330" cy="124" r="15" fill="#fff" stroke="#101d2e" stroke-width="2.5"/><text x="330" y="130" text-anchor="middle" font-size="15">&#128666;</text></g>';
  var k=km(r.px,r.py,r.sx,r.sy);
  var left=(k*0.42).toFixed(1);
  var lbl=left+" km left &#183; "+Math.max(2,Math.round(eta(k)*0.42))+" mins ETA";
  s+='<g><rect x="222" y="56" width="216" height="30" rx="15" fill="#ffffff" stroke="#101d2e" stroke-width="2.5"/>'+
     '<text x="330" y="76" text-anchor="middle" font-family="Inter,sans-serif" font-size="12.5" font-weight="700" fill="#101d2e">'+lbl+'</text></g>';
  $("#dmap").innerHTML=s;
}

function find(id){for(var i=0;i<RUNS.length;i++)if(RUNS[i].id===id)return RUNS[i];return null;}

function thumb(seed){
  var cols=["#cf2e26","#e0912a","#2d7a4f","#1853c7","#b14ea8"];
  var s='<svg viewBox="0 0 120 94" preserveAspectRatio="xMidYMid slice">';
  s+='<rect width="120" height="94" fill="#e9eef4"/><rect y="64" width="120" height="30" fill="#cfd8e3"/>';
  s+='<path d="M10 72V38c0-9 6-14 15-14h40c8 0 13 4 17 10l8 14h8c6 0 10 4 10 9v15z" fill="#1d2d44"/>';
  s+='<rect x="18" y="32" width="30" height="16" rx="2" fill="#9fb6d4"/>';
  for(var i=0;i<4;i++){
    s+='<rect x="'+(60+(seed%2)*2)+'" y="'+(30+i*8)+'" width="38" height="6" rx="3" fill="'+cols[(i+seed)%cols.length]+'"/>';
  }
  s+='<circle cx="34" cy="72" r="10" fill="#101d2e"/><circle cx="34" cy="72" r="4" fill="#9fb6d4"/>';
  s+='<circle cx="86" cy="72" r="10" fill="#101d2e"/><circle cx="86" cy="72" r="4" fill="#9fb6d4"/>';
  s+='</svg>';
  return s;
}

function parts(c){return String(c||"").split(",").map(function(x){return x.trim();}).filter(Boolean);}

function render(){
  var i,r,waiting=0,out=0,done=0,people=0,bundles=0,doneppl=0;
  for(i=0;i<RUNS.length;i++){
    r=RUNS[i];
    if(r.status==="waiting"){waiting++;people+=r.people;bundles+=r.people;}
    else if(r.status==="out"){out++;people+=r.people;}
    else {done++;doneppl+=r.people;}
  }
  var still=people;
  $("#hcount").textContent=still;
  $("#hword").textContent=(still===1?"person is":"people are")+" still waiting for a blanket tonight.";
  $("#needstrip").textContent=still+" BUNDLES NEEDED TONIGHT";

  $("#s1").textContent=waiting+(waiting===1?" open run":" open runs");
  $("#s1b").textContent=bundles+" bundles waiting";
  $("#s2").textContent=out+" on the road";
  var driver=null;for(i=0;i<RUNS.length;i++)if(RUNS[i].status==="out"){driver=RUNS[i];break;}
  $("#s2b").textContent=driver?(driver.volunteer+" driving "+driver.id):"nobody driving yet";
  $("#s3").textContent=done+" delivered";
  $("#s3b").textContent=doneppl+" blankets verified";

  var tabs=document.querySelectorAll(".tab");
  var counts={all:RUNS.length,waiting:waiting,out:out,delivered:done};
  var names={all:"All Runs",waiting:"Waiting",out:"En Route",delivered:"Delivered"};
  for(i=0;i<tabs.length;i++){
    var f=tabs[i].getAttribute("data-f");
    tabs[i].textContent=names[f]+" ("+counts[f]+")";
    tabs[i].className="tab"+(f===FILTER?" on":"");
  }

  var html="",n=0;
  for(i=0;i<RUNS.length;i++){
    r=RUNS[i];
    if(FILTER!=="all"&&r.status!==FILTER)continue;
    n++;
    var k=km(r.px,r.py,r.sx,r.sy);
    var pri=(r.status==="out");
    var pz=(r.people>=35&&r.status==="waiting");
    html+='<div class="run'+(pri?" pri":"")+(r.status==="delivered"?" done":"")+'">';
    html+='<div class="thumb">'+thumb(i)+'</div>';
    html+='<div class="rb">';
    html+='<div class="rtop"><span>'+esc(r.id)+'</span><span>&middot;</span><span>'+esc(r.area)+' Bengaluru</span>';
    if(pri)html+='<span>&middot;</span><span class="pz">Priority dispatch</span>';
    else if(pz)html+='<span>&middot;</span><span class="pz">Largest load</span>';
    else if(r.status==="delivered")html+='<span>&middot;</span><span>(Delivered)</span>';
    html+='</div>';
    html+='<div class="rt">'+esc(r.point)+' &rarr; '+esc(r.shelter)+'</div>';
    html+='<div class="meta"><span>&#128230; <b>'+esc(r.contents)+'</b></span>'+
          '<span>&#128100; '+r.people+' people</span>'+
          '<span>&#9201; '+eta(k)+' min drive</span>'+
          '<span>&#128739; '+k.toFixed(1)+' km</span>';
    if(r.status==="out"&&r.volunteer)html+='<span>&#128666; '+esc(r.volunteer)+' &middot; '+ago(r.takenAt)+'</span>';
    html+='</div></div>';
    html+='<div class="ract">';
    if(r.status==="waiting"){
      html+='<button class="take'+(pri?"":"")+'" data-take="'+esc(r.id)+'">Take this run &rarr;</button>';
      html+='<span class="lock">&#128274; AWS DynamoDB 1-click lock</span>';
    }else if(r.status==="out"){
      html+='<button class="take" data-open="'+esc(r.id)+'">Open run &rarr;</button>';
      html+='<span class="lock">&#128273; Code '+esc(r.code||"")+'</span>';
    }else{
      html+='<div class="stamp"><b>DELIVERED</b><span>HANDOVER CODE VERIFIED</span></div>';
    }
    html+='</div></div>';
  }
  if(!n)html='<div class="run"><div class="rb"><div class="rt">Nothing in this view.</div></div></div>';
  $("#runs").innerHTML=html;

  var btns=$("#runs").querySelectorAll("[data-take]");
  for(i=0;i<btns.length;i++)btns[i].addEventListener("click",function(){take(this.getAttribute("data-take"));});
  var obs=$("#runs").querySelectorAll("[data-open]");
  for(i=0;i<obs.length;i++)obs[i].addEventListener("click",function(){openRun(this.getAttribute("data-open"));});

  var log=[];
  for(i=0;i<RUNS.length;i++){
    r=RUNS[i];
    if(r.status==="out")log.push(r.volunteer+" en route "+r.id+" ("+ago(r.takenAt)+")");
    if(r.status==="delivered")log.push((r.volunteer||"A volunteer")+" delivered "+r.id+" ("+ago(r.deliveredAt)+")");
  }
  $("#log").innerHTML="<b>Live log:</b> "+(log.length?esc(log.join("  \\u00b7  ")):"no runs claimed yet tonight");
  drawMap();
  if(OPEN)paintDetail();
}

function paintDetail(){
  var r=find(OPEN);
  if(!r){closeRun();return;}
  var k=km(r.px,r.py,r.sx,r.sy);
  $("#drid").textContent=r.id;$("#drid2").textContent=r.id;
  $("#darea").textContent=r.area.toUpperCase()+" BENGALURU";
  $("#droute").innerHTML=esc(r.point)+' <span style="color:#1853c7">&rarr;</span> '+esc(r.shelter);
  $("#dshelter").textContent=r.shelter;
  $("#cap1").innerHTML="&#128230; "+esc(r.contents);
  $("#sheltertx").textContent=r.shelter.split(",")[0].toUpperCase().slice(0,18);
  $("#dname").textContent=r.volunteer||"You";
  $("#dpick").textContent="Picked up at "+r.point+" \\u00b7 heading to "+r.shelter;

  var ps=parts(r.contents),ch="",i;
  for(i=0;i<ps.length;i++)ch+='<span class="chip">&#128230; '+esc(ps[i])+'</span>';
  ch+='<span class="chip">&#9201; ETA '+eta(k)+' mins</span>';
  ch+='<span class="chip">&#128739; '+k.toFixed(1)+' km</span>';
  ch+='<span class="chip">&#128100; '+r.people+' people</span>';
  $("#dchips").innerHTML=ch;

  $("#gmap").href="https://www.google.com/maps/dir/?api=1&origin="+r.px+","+r.py+"&destination="+r.sx+","+r.sy+"&travelmode=driving";

  var code=String(r.code||"----"),cs="";
  for(i=0;i<code.length;i++)cs+='<span class="cx">'+esc(code.charAt(i))+'</span>';
  cs+='<button class="cpy" id="cpy" title="Copy code">&#128203;</button>';
  $("#codes").innerHTML=cs;
  $("#cpy").addEventListener("click",function(){
    if(navigator.clipboard)navigator.clipboard.writeText(code);
    say("Handover code "+code+" copied");
  });

  var del=(r.status==="delivered");
  $("#spill").firstChild.textContent=del?"\\u25cf DELIVERED \\u00b7 RUN ":"\\u25cf ON THE ROAD \\u00b7 RUN ";
  $("#confirm").disabled=del;
  $("#confirm").className="big"+(del?" g":"");
  $("#confirm").innerHTML=del?"&#10003; Delivered and verified":"&#10003; Confirm delivery &amp; handover";
  $("#p3").className="sp"+(del?" ok":"");
  $("#p2").className="sp"+(del?" ok":" now");
  $("#p3s").textContent=del?"Completed":"Awaiting shelter code";
  $("#p3").querySelector(".ln.l").className="ln l"+(del?" fill":"");
  $("#chase").textContent=del?"run closed":"conditional-write lock held by "+(r.volunteer||"you");
  $("#dlog").innerHTML="<b>Live log:</b> "+esc(r.id+" claimed "+ago(r.takenAt)+(del?(" \\u00b7 delivered "+ago(r.deliveredAt)):""));
  drawDMap(r);
}

function openRun(id){
  OPEN=id;
  $("#board").className="wrap hidden";
  $("#detail").className="wrap";
  window.scrollTo(0,0);
  try{history.pushState({id:id},"","/run/"+id.toLowerCase());}catch(e){}
  paintDetail();
}
function closeRun(){
  OPEN=null;
  $("#detail").className="wrap hidden";
  $("#board").className="wrap";
  try{history.pushState({},"","/");}catch(e){}
  window.scrollTo(0,0);
}

function post(u,b){return fetch(u,{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify(b)}).then(function(r){return r.json().then(function(j){return {s:r.status,j:j};});});}

function take(id){
  if(!me()){say("Type your name first so the shelter knows who is coming",true);$("#who").focus();return;}
  post("/api/take",{id:id,volunteer:me()}).then(function(x){
    if(x.j.ok){say(id+" is yours. Handover code "+x.j.run.code);load().then(function(){openRun(id);});}
    else{say(x.j.volunteer?(id+" was just taken by "+x.j.volunteer):(id+" is no longer available"),true);load();}
  }).catch(function(){say("Network problem, try again",true);});
}
function deliver(){
  var r=find(OPEN);if(!r)return;
  var c=($("#kin").value||"").trim().toUpperCase();
  if(c.length!==4){say("Enter the 4 characters the shelter reads back",true);$("#kin").focus();return;}
  post("/api/deliver",{id:r.id,code:c}).then(function(x){
    if(x.j.ok){say(r.id+" delivered and verified");$("#kin").value="";load();}
    else if(x.j.reason==="wrong-code")say("That code does not match this run",true);
    else if(x.j.reason==="already")say("This run was already closed",true);
    else say("This run is not out for delivery",true);
    load();
  }).catch(function(){say("Network problem, try again",true);});
}
function release(){
  var r=find(OPEN);if(!r)return;
  post("/api/putback",{id:r.id,volunteer:r.volunteer||me()}).then(function(x){
    if(x.j.ok){say(r.id+" is back on the board");closeRun();}
    else say("Only the volunteer holding this run can put it back",true);
    load();
  }).catch(function(){say("Network problem, try again",true);});
}

function load(){
  return fetch("/api/runs").then(function(r){return r.json();}).then(function(d){
    RUNS=d.runs||[];render();
  }).catch(function(){say("Could not reach the dispatch board",true);});
}

document.addEventListener("DOMContentLoaded",function(){
  tick();setInterval(tick,1000);
  var tabs=document.querySelectorAll(".tab");
  for(var i=0;i<tabs.length;i++)tabs[i].addEventListener("click",function(){
    FILTER=this.getAttribute("data-f");render();});
  $("#who").addEventListener("input",function(){
    var v=me();$("#hname").textContent=v||"Volunteer";
    try{localStorage.setItem("br-who",v);}catch(e){}});
  try{var sv=localStorage.getItem("br-who");if(sv){$("#who").value=sv;$("#hname").textContent=sv;}}catch(e){}
  $("#back").addEventListener("click",closeRun);
  $("#confirm").addEventListener("click",deliver);
  $("#release").addEventListener("click",release);
  $("#callp").addEventListener("click",function(){say("Collection point desk: this demo does not dial out");});
  $("#kin").addEventListener("keydown",function(e){if(e.key==="Enter")deliver();});
  $("#zi").addEventListener("click",function(){ZOOM=Math.min(2.4,ZOOM*1.3);drawMap();});
  $("#zo").addEventListener("click",function(){ZOOM=Math.max(1,ZOOM/1.3);drawMap();});
  $("#lv").addEventListener("click",function(){
    $("#lv").className="mbtn on";$("#mv").className="mbtn";
    document.querySelector(".runs").scrollIntoView({behavior:"smooth"});
    setTimeout(function(){$("#lv").className="mbtn";$("#mv").className="mbtn on";},900);});
  $("#mv").addEventListener("click",function(){
    document.querySelector(".mapwrap").scrollIntoView({behavior:"smooth"});});
  window.addEventListener("popstate",function(){if(OPEN)closeRun();});
  load();setInterval(function(){if(!document.hidden)load();},10000);
});
</script>
</body>
</html>`;
