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
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Blanket Run - winter drive dispatch, Bengaluru</title>
<meta name="description" content="Live dispatch board for a winter clothing drive. Volunteers take a run, drive it to the shelter, and the shelter closes it with a handover code.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,600;9..144,700&family=Public+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root{
    --paper:#f7f4ed; --panel:#efe9dc; --night:#15120e; --night-2:#201b14;
    --ink:#161411; --ink-2:#5f584c; --ink-3:#8c8477;
    --cream:#f2ece0; --cream-2:#b8ac98;
    --rule:#d5cdbd; --rule-soft:#e4ddce; --rule-dark:#3a3127;
    --madder:#bb3f1d; --madder-deep:#a8381c; --moss:#4e8a63; --amber:#c98a24;
    --serif:"Fraunces",Georgia,serif;
    --sans:"Public Sans",-apple-system,"Segoe UI",Roboto,sans-serif;
    --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
  body{background:var(--paper);color:var(--ink);font:400 16px/1.55 var(--sans)}
  @media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
  .w{max-width:1280px;margin:0 auto;padding:0 clamp(18px,3.5vw,44px)}
  :focus-visible{outline:2px solid var(--madder);outline-offset:3px}

  /* ============ HERO : deep field ============ */
  .hero{background:var(--night);color:var(--cream);position:relative;overflow:hidden}
  .hero::after{content:"";position:absolute;left:0;right:0;bottom:0;height:5px;
    background:linear-gradient(90deg,var(--madder) 0 33%,var(--amber) 33% 66%,var(--moss) 66% 100%)}
  .nav{display:flex;align-items:center;gap:18px;padding:22px 0;flex-wrap:wrap}
  .logo{font:700 23px/1 var(--serif);letter-spacing:-.015em;color:var(--cream)}
  .logo em{font-style:normal;color:var(--madder)}
  .place{font:500 10.5px/1 var(--sans);text-transform:uppercase;letter-spacing:.2em;
    color:var(--cream-2);border-left:1px solid var(--rule-dark);padding-left:18px}
  .navright{margin-left:auto;display:flex;align-items:center;gap:16px}
  .pulse{display:flex;align-items:center;gap:7px;font:500 10.5px/1 var(--sans);
    text-transform:uppercase;letter-spacing:.18em;color:var(--cream-2)}
  .pip{width:7px;height:7px;border-radius:50%;background:var(--moss);animation:bl 2.4s infinite}
  @keyframes bl{0%,100%{opacity:1}50%{opacity:.15}}
  @media (prefers-reduced-motion:reduce){.pip{animation:none}}
  .clock{font:500 12px/1 var(--mono);color:var(--cream-2);font-variant-numeric:tabular-nums}

  .heroGrid{display:grid;grid-template-columns:1.05fr .95fr;gap:clamp(26px,4vw,64px);
    padding:clamp(26px,4vw,52px) 0 clamp(40px,5vw,72px);align-items:center}
  .kicker{font:500 11px/1 var(--sans);text-transform:uppercase;letter-spacing:.2em;
    color:var(--madder);margin-bottom:22px}
  h1{font:400 clamp(34px,5.1vw,66px)/1.06 var(--serif);letter-spacing:-.022em;color:var(--cream)}
  h1 .big{font-weight:700;color:var(--madder);font-variant-numeric:tabular-nums}
  .lede{font:400 clamp(15px,1.3vw,17.5px)/1.6 var(--sans);color:var(--cream-2);
    max-width:46ch;margin-top:22px}
  .cta{display:flex;gap:12px;margin-top:30px;flex-wrap:wrap}
  .cta a{display:inline-block;font:600 14.5px/1 var(--sans);padding:15px 26px;
    text-decoration:none;border:1.5px solid var(--cream);border-radius:2px;transition:.14s}
  .cta a.solid{background:var(--cream);color:var(--night)}
  .cta a.solid:hover{background:var(--madder);border-color:var(--madder);color:var(--cream)}
  .cta a.hollow{color:var(--cream);border-color:var(--rule-dark)}
  .cta a.hollow:hover{border-color:var(--cream)}

  .ticker{margin-top:38px;border-top:1px solid var(--rule-dark);padding-top:18px}
  .track{display:flex;height:9px;border:1px solid var(--rule-dark);background:var(--night-2)}
  .seg{height:100%;transition:width .4s ease}
  .seg.wait{background:repeating-linear-gradient(45deg,var(--madder) 0 3px,transparent 3px 7px)}
  .seg.road{background:var(--madder)} .seg.done{background:var(--moss)}
  .keys{display:flex;gap:26px;margin-top:12px;flex-wrap:wrap;
    font:500 10.5px/1 var(--sans);text-transform:uppercase;letter-spacing:.14em;color:var(--cream-2)}
  .keys b{font:600 15px/1 var(--mono);color:var(--cream);margin-right:7px;font-variant-numeric:tabular-nums}

  .mapwrap{background:var(--night-2);border:1px solid var(--rule-dark);padding:16px}
  .maphead{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:12px;gap:10px}
  .maphead h2{font:500 10.5px/1 var(--sans);text-transform:uppercase;letter-spacing:.18em;color:var(--cream-2)}
  .maphead span{font:400 10.5px/1 var(--mono);color:#6d6453}
  svg.map{width:100%;height:auto;display:block}
  .legend{display:flex;gap:18px;margin-top:13px;flex-wrap:wrap;
    font:400 11px/1 var(--sans);color:var(--cream-2)}
  .legend i{display:inline-block;width:17px;border-top:2px solid;margin-right:7px;vertical-align:middle}
  .legend .w2 i{border-top-style:dashed;border-color:var(--madder)}
  .legend .r2 i{border-color:var(--madder);border-top-width:3px}
  .legend .d2 i{border-color:var(--moss)}

  /* ============ BOARD : paper ============ */
  .board{background:var(--paper);padding:clamp(34px,4.5vw,60px) 0 clamp(40px,5vw,70px)}
  .shead{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;
    flex-wrap:wrap;border-bottom:2px solid var(--ink);padding-bottom:16px}
  .shead h2{font:600 clamp(24px,2.6vw,33px)/1 var(--serif);letter-spacing:-.015em}
  .shead p{font:400 14px/1.5 var(--sans);color:var(--ink-2);max-width:40ch}
  .tools{display:flex;align-items:center;gap:20px;flex-wrap:wrap;padding:16px 0;
    border-bottom:1px solid var(--rule)}
  .tools label{font:500 10.5px/1 var(--sans);text-transform:uppercase;letter-spacing:.16em;color:var(--ink-2)}
  input[type=text]{font:400 14.5px/1 var(--sans);color:var(--ink);background:transparent;border:0;
    border-bottom:1.5px solid var(--ink);padding:7px 2px;min-width:160px;border-radius:0}
  input[type=text]::placeholder{color:var(--ink-3)}
  input[type=text]:focus{outline:0;border-bottom-color:var(--madder)}
  .tabs{display:flex;gap:18px;margin-left:auto;flex-wrap:wrap}
  .tabs button{background:none;border:0;padding:0 0 4px;cursor:pointer;color:var(--ink-2);
    font:500 13px/1 var(--sans);border-bottom:2px solid transparent}
  .tabs button[aria-pressed=true]{color:var(--ink);border-bottom-color:var(--madder)}

  ol.manifest{list-style:none}
  .run{display:grid;grid-template-columns:68px 1fr 244px;gap:18px;padding:17px 0;
    border-bottom:1px solid var(--rule-soft);align-items:start;transition:background .12s}
  .run:hover,.run.sel{background:#efe7d8}
  .rid{font:500 12px/1.5 var(--mono);letter-spacing:.04em;color:var(--madder-deep)}
  .run.out .rid{color:var(--ink-2)} .run.done .rid{color:#2f5d43}
  .rid .age{display:block;font-size:10.5px;color:var(--ink-3);letter-spacing:0;margin-top:4px}
  .rid .age.late{color:#9a6a12;font-weight:600}
  .where{font:600 16px/1.25 var(--sans)}
  .meta{font:400 11.5px/1 var(--sans);text-transform:uppercase;letter-spacing:.12em;
    color:var(--ink-3);margin-top:6px}
  .load{font:400 14px/1.45 var(--sans);margin-top:8px;color:var(--ink-2)}
  .load b{color:var(--ink);font-weight:500}
  .load .sep{color:var(--rule);padding:0 7px}
  .arrow{color:var(--madder-deep);font-weight:700}
  .act{display:flex;flex-direction:column;gap:9px;align-items:flex-start}
  .btn{font:600 13.5px/1 var(--sans);padding:11px 16px;cursor:pointer;background:var(--ink);
    color:var(--paper);border:1.5px solid var(--ink);border-radius:2px}
  .btn:hover{background:var(--madder-deep);border-color:var(--madder-deep)}
  .btn:disabled{opacity:.4;cursor:wait}
  .btn.quiet{background:transparent;color:var(--ink);border-color:var(--rule)}
  .btn.quiet:hover{background:transparent;color:var(--madder-deep);border-color:var(--madder-deep)}
  .btn.sm{font-size:12.5px;padding:9px 12px}
  .stamp{display:inline-block;transform:rotate(-2.2deg);transform-origin:left center;
    border:1.5px solid var(--madder-deep);color:var(--madder-deep);padding:5px 9px;
    font:500 10px/1.15 var(--mono);letter-spacing:.13em;text-transform:uppercase}
  .stamp.done{border-color:#2f5d43;color:#2f5d43;transform:rotate(1.4deg)}
  .stamp span{display:block;font-size:12px;letter-spacing:.05em;margin-top:2px}
  .handover{display:flex;gap:6px;align-items:center;flex-wrap:wrap;max-width:100%}
  .handover input{font:600 13px/1 var(--mono);letter-spacing:.2em;text-transform:uppercase;width:74px}
  .yours{font:400 12px/1.4 var(--sans);color:var(--ink-2);border-left:2px solid var(--madder-deep);padding-left:10px}
  .yours b{display:block;font:600 15px/1.2 var(--mono);letter-spacing:.18em;color:var(--ink);margin-top:3px}
  .none{padding:44px 0;color:var(--ink-2)}

  /* ============ HOW : dark band, asymmetric ============ */
  .how{background:var(--night);color:var(--cream);padding:clamp(44px,5.5vw,82px) 0}
  .howGrid{display:grid;grid-template-columns:1fr 1fr;gap:clamp(30px,4.5vw,70px);align-items:start}
  .how h2{font:400 clamp(27px,3.3vw,42px)/1.12 var(--serif);letter-spacing:-.018em;max-width:16ch}
  .how h2 em{font-style:normal;color:var(--madder)}
  .how .body{font:400 15.5px/1.65 var(--sans);color:var(--cream-2);max-width:44ch;margin-top:20px}
  .steps{display:flex;flex-direction:column;gap:2px}
  .step{display:grid;grid-template-columns:62px 1fr;gap:18px;padding:19px 0;
    border-top:1px solid var(--rule-dark);align-items:baseline}
  .step:last-child{border-bottom:1px solid var(--rule-dark)}
  .step .n{font:700 27px/1 var(--serif);color:var(--madder);font-variant-numeric:tabular-nums}
  .step h3{font:600 16px/1.3 var(--sans);color:var(--cream)}
  .step p{font:400 14px/1.55 var(--sans);color:var(--cream-2);margin-top:6px}
  .codeDemo{margin-top:30px;border:1px solid var(--rule-dark);background:var(--night-2);padding:22px}
  .codeDemo .lbl{font:500 10.5px/1 var(--sans);text-transform:uppercase;
    letter-spacing:.17em;color:var(--cream-2)}
  .codeDemo .big{font:700 40px/1 var(--mono);letter-spacing:.22em;color:var(--cream);margin-top:12px}
  .codeDemo p{font:400 13.5px/1.55 var(--sans);color:var(--cream-2);margin-top:14px;max-width:38ch}

  /* ============ FOOT ============ */
  footer{background:var(--night-2);color:var(--cream-2);border-top:1px solid var(--rule-dark)}
  footer .w{display:grid;grid-template-columns:1.3fr 1fr 1fr;gap:30px;padding:34px 0 44px}
  footer h4{font:600 10.5px/1 var(--sans);text-transform:uppercase;letter-spacing:.17em;
    color:var(--cream);margin-bottom:11px}
  footer p{font-size:13.5px;line-height:1.65}
  footer a{color:var(--madder);text-decoration:none;border-bottom:1px solid transparent}
  footer a:hover{border-bottom-color:var(--madder)}

  #say{position:fixed;left:0;right:0;bottom:0;background:var(--ink);color:var(--paper);
    font:500 14.5px/1.4 var(--sans);padding:15px 22px;transform:translateY(100%);
    transition:transform .16s ease-out;z-index:60}
  #say.up{transform:translateY(0)}
  #say.warn{background:var(--madder-deep)}
  @media (prefers-reduced-motion:reduce){#say,.seg{transition:none}}

  @media (max-width:1040px){
    .heroGrid{grid-template-columns:1fr;gap:34px}
    .howGrid{grid-template-columns:1fr;gap:34px}
    footer .w{grid-template-columns:1fr 1fr}
  }
  @media (max-width:700px){
    .place{border-left:0;padding-left:0}
    .run{grid-template-columns:1fr;gap:11px;padding:18px 0}
    .rid{display:flex;gap:12px;align-items:baseline}
    .rid .age{margin-top:0}
    .act{flex-direction:row;align-items:center;flex-wrap:wrap}
    .tabs{margin-left:0;width:100%}
    footer .w{grid-template-columns:1fr}
    .cta a{flex:1;text-align:center}
  }
  @media print{
    .hero,.how,footer,.tools,.act,#say{display:none !important}
    body{background:#fff}
    .run{grid-template-columns:60px 1fr 150px;page-break-inside:avoid}
    .run::after{content:"Signed";font:9pt var(--sans);color:#555;border-bottom:1px solid #000;
      display:block;min-width:140px;padding-top:24px}
  }
</style>
</head>
<body>

<section class="hero">
  <div class="w">
    <nav class="nav">
      <div class="logo">Blanket<em>.</em>Run</div>
      <div class="place">Bengaluru winter drive</div>
      <div class="navright">
        <div class="pulse"><span class="pip"></span><span>Board live</span></div>
        <div class="clock" id="clock"></div>
      </div>
    </nav>

    <div class="heroGrid">
      <div>
        <div class="kicker">Donation drive dispatch</div>
        <h1 id="headline">Loading the board.</h1>
        <p class="lede">Blankets pile up at collection points while shelters a few
        kilometres away stay short. This board shows every bundle in the city, who is
        driving it, and whether it actually arrived.</p>
        <div class="cta">
          <a class="solid" href="#board">Open the board</a>
          <a class="hollow" href="#how">How a run works</a>
        </div>
        <div class="ticker">
          <div class="track" role="img" aria-label="Progress of the drive">
            <div class="seg wait" id="sw"></div>
            <div class="seg road" id="sr"></div>
            <div class="seg done" id="sd"></div>
          </div>
          <div class="keys">
            <span><b id="k-wait">0</b>waiting</span>
            <span><b id="k-road">0</b>on the road</span>
            <span><b id="k-done">0</b>delivered</span>
          </div>
        </div>
      </div>

      <div class="mapwrap">
        <div class="maphead">
          <h2>Tonight across the city</h2>
          <span id="mapcount"></span>
        </div>
        <svg class="map" id="map" viewBox="0 0 400 350" aria-label="Collection points and shelters"></svg>
        <div class="legend">
          <span class="w2"><i></i>waiting</span>
          <span class="r2"><i></i>on the road</span>
          <span class="d2"><i></i>delivered</span>
        </div>
      </div>
    </div>
  </div>
</section>

<section class="board" id="board">
  <div class="w">
    <div class="shead">
      <h2>The manifest</h2>
      <p>Every bundle waiting at a collection point, and the shelter it is going to.</p>
    </div>
    <div class="tools">
      <label for="who">Volunteer</label>
      <input id="who" type="text" placeholder="your name" autocomplete="name" maxlength="40">
      <div class="tabs" id="tabs">
        <button data-f="all" aria-pressed="true">All</button>
        <button data-f="waiting" aria-pressed="false">Waiting</button>
        <button data-f="out" aria-pressed="false">On the road</button>
        <button data-f="done" aria-pressed="false">Delivered</button>
        <button data-f="mine" aria-pressed="false">Mine</button>
      </div>
    </div>
    <ol class="manifest" id="manifest"></ol>
    <div class="none" id="none" hidden></div>
  </div>
</section>

<section class="how" id="how">
  <div class="w howGrid">
    <div>
      <h2>A board that says delivered should <em>mean</em> delivered.</h2>
      <p class="body">Most volunteer boards stop at "claimed". That is the moment the
      board stops being true, because nobody records what actually reached the shelter.
      Blanket Run closes the loop with four characters.</p>
      <div class="codeDemo">
        <div class="lbl">Handover code</div>
        <div class="big" id="demoCode">K7QM</div>
        <p>The volunteer reads these out at the shelter. Until someone there types them
        in, the run stays open. A delivery cannot be marked by anyone who was not present.</p>
      </div>
    </div>
    <div class="steps">
      <div class="step"><div class="n">01</div>
        <div><h3>Take a run</h3><p>The board locks the bundle to you the moment you tap.
        If someone tapped a second earlier, you are told who, and nothing is double booked.</p></div></div>
      <div class="step"><div class="n">02</div>
        <div><h3>Collect and drive</h3><p>Your name shows on the run so the collection
        point knows who is coming. The map line turns solid while you are on the road.</p></div></div>
      <div class="step"><div class="n">03</div>
        <div><h3>Hand over</h3><p>Read your four characters at the shelter. They type them
        in and the run closes for everyone, instantly.</p></div></div>
      <div class="step"><div class="n">04</div>
        <div><h3>Nothing goes quiet</h3><p>Any run out for more than ninety minutes is
        flagged for a chase, so a forgotten bundle surfaces instead of disappearing.</p></div></div>
    </div>
  </div>
</section>

<footer>
  <div class="w">
    <div>
      <h4>Blanket Run</h4>
      <p>Built for Winter Hacks 2026 on the Bharat Builds Tour. Sample drive data for
      Bengaluru. <a href="#" id="printbtn">Print the collection point sheet</a>.</p>
    </div>
    <div>
      <h4>Running on</h4>
      <p>AWS Lambda serves the page and the API. Amazon DynamoDB stores the runs, in the
      Mumbai region.</p>
    </div>
    <div>
      <h4>The hard part</h4>
      <p>Two volunteers tapping the same run in the same second is settled by one
      DynamoDB conditional write. Exactly one of them wins.</p>
    </div>
  </div>
</footer>

<div id="say" role="status" aria-live="polite"></div>

<script>
var runs=[],filter="all",busy=null,sel=null;
function $(s){return document.querySelector(s);}
function me(){return $("#who").value.trim();}
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){
  return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c];});}

$("#who").value=localStorage.getItem("br-who")||"";
$("#who").addEventListener("input",function(e){localStorage.setItem("br-who",e.target.value);render();});
$("#tabs").addEventListener("click",function(e){
  var b=e.target.closest("button"); if(!b)return;
  filter=b.dataset.f;
  Array.prototype.forEach.call($("#tabs").children,function(x){
    x.setAttribute("aria-pressed",String(x===b));});
  render();});
$("#printbtn").addEventListener("click",function(e){e.preventDefault();window.print();});

function tick(){$("#clock").textContent=new Date().toLocaleTimeString("en-IN",
  {hour:"2-digit",minute:"2-digit",hour12:false})+" IST";}
tick();setInterval(tick,20000);

var sayT;
function say(m,warn){var el=$("#say");el.textContent=m;el.className="up"+(warn?" warn":"");
  clearTimeout(sayT);sayT=setTimeout(function(){el.className="";},5000);}
function mins(iso){return iso?Math.max(0,Math.round((Date.now()-new Date(iso).getTime())/60000)):null;}

var LAT0=12.905,LAT1=13.055,LNG0=77.525,LNG1=77.765,W=400,H=350,PAD=24;
function mx(l){return PAD+(l-LNG0)/(LNG1-LNG0)*(W-PAD*2);}
function my(l){return H-PAD-(l-LAT0)/(LAT1-LAT0)*(H-PAD*2);}
function drawMap(){
  var g=[],i,x,y;
  for(i=0;i<=5;i++){
    x=PAD+i*(W-PAD*2)/5; y=PAD+i*(H-PAD*2)/5;
    g.push('<line x1="'+x+'" y1="'+PAD+'" x2="'+x+'" y2="'+(H-PAD)+'" stroke="#2e271e" stroke-width="1"/>');
    g.push('<line x1="'+PAD+'" y1="'+y+'" x2="'+(W-PAD)+'" y2="'+y+'" stroke="#2e271e" stroke-width="1"/>');
  }
  runs.forEach(function(r){
    if(r.px==null)return;
    var x1=mx(r.py),y1=my(r.px),x2=mx(r.sy),y2=my(r.sx),on=sel===r.id;
    var col=r.status==="delivered"?"#4e8a63":"#bb3f1d";
    var wd=r.status==="out"?2.6:1.5;
    var dash=r.status==="waiting"?' stroke-dasharray="4 3"':'';
    g.push('<line x1="'+x1+'" y1="'+y1+'" x2="'+x2+'" y2="'+y2+'" stroke="'+col+'" stroke-width="'+
      (on?wd+1.5:wd)+'" opacity="'+(on?1:(r.status==="delivered"?.55:.85))+'"'+dash+'/>');
  });
  runs.forEach(function(r){
    if(r.px==null)return;
    var x1=mx(r.py),y1=my(r.px),x2=mx(r.sy),y2=my(r.sx),on=sel===r.id;
    var col=r.status==="delivered"?"#4e8a63":"#bb3f1d";
    g.push('<circle cx="'+x2+'" cy="'+y2+'" r="'+(on?5:3.6)+'" fill="#201b14" stroke="'+col+'" stroke-width="1.7"/>');
    g.push('<rect x="'+(x1-(on?5:3.9))+'" y="'+(y1-(on?5:3.9))+'" width="'+(on?10:7.8)+'" height="'+
      (on?10:7.8)+'" fill="'+col+'"/>');
    g.push('<rect x="'+(x1-11)+'" y="'+(y1-11)+'" width="22" height="22" fill="transparent" '+
      'style="cursor:pointer" onmouseenter="hover(\\''+r.id+'\\')" onmouseleave="hover(null)"><title>'+
      esc(r.id)+' '+esc(r.point)+'</title></rect>');
    if(on) g.push('<text x="'+(x1+9)+'" y="'+(y1-9)+'" font-family="ui-monospace,monospace" '+
      'font-size="10" fill="#f2ece0">'+esc(r.id)+'</text>');
  });
  $("#map").innerHTML=g.join("");
}
function hover(id){sel=id;drawMap();
  Array.prototype.forEach.call(document.querySelectorAll(".run"),function(el){
    el.classList.toggle("sel",el.dataset.id===sel);});}

function load(){return fetch("/api/runs").then(function(r){return r.json();})
  .then(function(d){runs=d.runs||[];render();}).catch(function(){});}

function render(){
  var who=me();
  var wait=runs.filter(function(r){return r.status==="waiting";});
  var road=runs.filter(function(r){return r.status==="out";});
  var done=runs.filter(function(r){return r.status==="delivered";});
  var cold=wait.reduce(function(n,r){return n+(r.people||0);},0);
  var tot=runs.length||1;

  $("#headline").innerHTML = cold>0
    ? '<span class="big">'+cold+'</span> people are still waiting for a blanket tonight.'
    : (road.length>0
       ? 'Every bundle is <span class="big">on the road</span>.'
       : 'The whole drive is <span class="big">delivered</span>.');

  $("#k-wait").textContent=wait.length; $("#k-road").textContent=road.length;
  $("#k-done").textContent=done.length;
  $("#sw").style.width=(wait.length/tot*100)+"%";
  $("#sr").style.width=(road.length/tot*100)+"%";
  $("#sd").style.width=(done.length/tot*100)+"%";
  $("#mapcount").textContent=runs.length+" runs";
  var anyCode=road.filter(function(r){return r.code;})[0];
  if(anyCode) $("#demoCode").textContent=anyCode.code;

  var list=runs;
  if(filter==="waiting")list=wait; if(filter==="out")list=road;
  if(filter==="done")list=done;
  if(filter==="mine")list=runs.filter(function(r){return who&&r.volunteer===who;});

  $("#none").hidden=list.length>0;
  $("#none").textContent=filter==="mine"
    ?(who?"You have not taken a run yet.":"Put your name in to see your runs.")
    :"Nothing in this list.";

  $("#manifest").innerHTML=list.map(function(r){
    var mine=who&&r.volunteer===who;
    var cls=r.status==="delivered"?"done":r.status==="out"?"out":"open";
    var age="",act,m;
    if(r.status==="out"){m=mins(r.takenAt);
      if(m!=null)age='<span class="age'+(m>=90?" late":"")+'">out '+
        (m<60?m+"m":Math.floor(m/60)+"h "+(m%60)+"m")+(m>=90?" - chase":"")+'</span>';}
    if(r.status==="waiting"){
      act='<button class="btn"'+(busy===r.id?" disabled":"")+' onclick="take(\\''+r.id+'\\')">'+
        (busy===r.id?"Taking":"Take this run")+'</button>';
    }else if(r.status==="out"){
      act='<div class="stamp">Run out<span>'+esc(r.volunteer)+'</span></div>'+
        '<div class="handover"><input id="c-'+r.id+'" type="text" maxlength="4" placeholder="code" '+
        'aria-label="Handover code for '+esc(r.id)+'">'+
        '<button class="btn quiet sm" onclick="deliver(\\''+r.id+'\\')">Mark delivered</button></div>';
      if(mine)act+='<div class="yours">Read this out at the shelter<b>'+esc(r.code)+'</b></div>'+
        '<button class="btn quiet sm" onclick="putback(\\''+r.id+'\\')">Put it back</button>';
    }else{
      act='<div class="stamp done">Delivered<span>'+esc(r.volunteer)+'</span></div>';
    }
    return '<li class="run '+cls+'" data-id="'+esc(r.id)+'" onmouseenter="hover(\\''+r.id+
      '\\')" onmouseleave="hover(null)"><div class="rid">'+esc(r.id)+age+'</div><div>'+
      '<div class="where">'+esc(r.point)+'</div>'+
      '<div class="meta">'+esc(r.area)+' Bengaluru</div>'+
      '<div class="load"><b>'+esc(r.contents)+'</b><span class="sep">/</span>'+esc(r.people)+' people</div>'+
      '<div class="load"><span class="arrow">&rarr;</span> '+esc(r.shelter)+'</div></div>'+
      '<div class="act">'+act+'</div></li>';
  }).join("");
  drawMap();
}

function post(u,b){return fetch(u,{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify(b)}).then(function(r){return r.json();});}
function take(id){
  var who=me(); if(!who){say("Put your name in first.");$("#who").focus();return;}
  busy=id;render();
  post("/api/take",{id:id,volunteer:who}).then(function(d){
    busy=null;
    if(d.ok)say("Run "+id+" is yours. Handover code "+d.run.code+".");
    else if(d.volunteer)say(d.volunteer+" took this one a moment before you.",true);
    else say("That run is no longer open.",true);
    return load();});
}
function deliver(id){
  var box=document.getElementById("c-"+id),code=(box.value||"").trim();
  if(code.length!==4){say("Type the four characters from the volunteer's phone.");box.focus();return;}
  post("/api/deliver",{id:id,code:code}).then(function(d){
    if(d.ok)say("Run "+id+" delivered.");
    else if(d.reason==="already")say("Already marked delivered.",true);
    else if(d.reason==="not-out")say("Nobody has taken this run yet.",true);
    else say("That code does not match this run.",true);
    return load();});
}
function putback(id){
  post("/api/putback",{id:id,volunteer:me()}).then(function(d){
    if(d.ok)say("Run "+id+" is back on the board.");
    else say("You can only put back a run you took.",true);
    return load();});
}
load();setInterval(load,4000);
</script>
</body>
</html>`;
