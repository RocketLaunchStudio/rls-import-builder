// Opens every story of a checked build in a sandboxed frame, under the Lab's own content header for outside code
// (rls-design-system functions/_lib/lab.mjs, contentPolicy), and records what draws and what fails. Runs only on a
// throwaway runner with no secrets: the stories are the library's code.
//
//   node crawl.mjs <checked folder> <out folder>
//
// Writes <out>/results.json and one picture per item (its first state) in <out>/shots/.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {chromium} from "playwright";

const [dir, outDir] = process.argv.slice(2);
const items = JSON.parse(fs.readFileSync(path.join(dir, "items.json"), "utf8")).items;
fs.mkdirSync(path.join(outDir, "shots"), {recursive: true});

const TYPES = {html: "text/html; charset=utf-8", css: "text/css", js: "text/javascript", mjs: "text/javascript",
  json: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  webp: "image/webp", gif: "image/gif", avif: "image/avif", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2",
  ttf: "font/ttf", otf: "font/otf", wasm: "application/wasm", txt: "text/plain", md: "text/plain", mp4: "video/mp4",
  webm: "video/webm", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", vtt: "text/vtt"};
const PORT = 8799;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const policy = `sandbox allow-scripts; default-src ${ORIGIN} 'unsafe-inline' 'unsafe-eval' data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors ${ORIGIN}`;
const ROOM = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#121212}iframe{border:0;width:1280px;height:800px;display:block}</style>
<iframe id="f" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, ORIGIN);
  if (url.pathname === "/room") { res.writeHead(200, {"Content-Type": "text/html"}); return res.end(ROOM); }
  const rel = decodeURIComponent(url.pathname).replace(/^\/c\//, "");
  const file = path.resolve(dir, rel);
  if (!url.pathname.startsWith("/c/") || !file.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, {"Content-Security-Policy": "sandbox"});
    return res.end("not here");
  }
  res.writeHead(200, {"Content-Type": TYPES[path.extname(file).slice(1).toLowerCase()] || "application/octet-stream",
    "Content-Security-Policy": policy, "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"});
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(PORT, "127.0.0.1", r));

const browser = await chromium.launch();
const page = await browser.newPage({viewport: {width: 1280, height: 800}});
let log = [];
page.on("console", m => { if (m.type() === "error" || /Content Security Policy|Refused to/i.test(m.text())) log.push(m.text().slice(0, 400)); });
page.on("pageerror", e => log.push("pageerror: " + String(e.message || e).slice(0, 400)));
const offOrigin = [];
page.on("request", r => { if (!r.url().startsWith(ORIGIN) && !/^(data|blob|about):/.test(r.url())) offOrigin.push(r.url()); });
await page.goto(`${ORIGIN}/room`);
const frameEl = await page.$("#f");

async function open(src) {
  log = [];
  const before = offOrigin.length;
  await page.evaluate(s => { document.getElementById("f").src = s; }, `/c/${src}`);
  const started = Date.now();
  let state = "timeout";
  for (;;) {
    const f = await frameEl.contentFrame();
    try {
      state = await f.evaluate(() => {
        const c = document.body ? document.body.className : "";
        if (/sb-show-errordisplay/.test(c)) return "error";
        if (/sb-show-nopreview/.test(c)) return "nopreview";
        if (/sb-show-main/.test(c)) {
          const root = document.getElementById("storybook-root") || document.getElementById("root");
          return root && (root.children.length || root.textContent.trim()) ? "drawn" : "blank";
        }
        return "loading";
      });
    } catch { state = "loading"; }
    if (state !== "loading" && state !== "blank") break;
    if (Date.now() - started > 15000) { if (state === "loading") state = "timeout"; break; }
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(250);
  let reason = "";
  if (state === "error") {
    const f = await frameEl.contentFrame();
    reason = await f.evaluate(() => (document.getElementById("error-message")?.textContent || "").trim()).catch(() => "");
  }
  return {state, ok: state === "drawn", reason: reason.slice(0, 300), ms: Date.now() - started,
    console: [...new Set(log)].slice(0, 10), offOrigin: offOrigin.slice(before).slice(0, 10)};
}

const results = {};
let n = 0;
for (const it of items) {
  const states = {};
  for (const [i, st] of it.states.entries()) {
    states[st.id] = await open(st.src);
    if (i === 0 && states[st.id].ok) await frameEl.screenshot({path: path.join(outDir, "shots", `${it.id}.png`)}).catch(() => {});
    n++;
  }
  const good = Object.values(states).filter(s => s.ok).length;
  const first = states[it.states[0].id];
  results[it.id] = {status: good ? "live" : "does not open",
    reason: good ? "" : `no story draws in the Lab's sandbox (${first.state}${first.reason ? `: ${first.reason}` : ""})`,
    drawn: good, of: it.states.length, states};
  console.log(`${it.id}: ${good} of ${it.states.length} draw`);
}
fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify({schema: "import-crawl v1", policy: policy.replaceAll(ORIGIN, "<host>"),
  browser: `chromium ${browser.version()}`, stories: n, items: results}, null, 1));
const live = Object.values(results).filter(r => r.status === "live").length;
console.log(`crawl: ${live} of ${items.length} items draw; ${n} stories opened`);
await browser.close();
server.close();
