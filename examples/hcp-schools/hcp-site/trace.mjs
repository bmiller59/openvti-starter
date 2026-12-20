/**
 * "What is happening": a running log of one visit, for people watching the demo who are not technical. Off unless
 * the site runs with SCHOOL_TRACE=1 (server.mjs); when off, nothing is recorded and the page is as before.
 *
 * Each line is something the site itself saw (session.mjs: the CLI's events file, its output, the questions it wrote,
 * the buttons pressed). A step that happens between the phone and the vault, out of the site's sight, is shown only
 * when the next thing the site sees implies it, and is marked `reported: true` ("reported by your phone").
 *
 * A line holds plain words and, when the code names one, a technical name (a trust task type or the plugin's command)
 * with a `label` saying what kind of name it is ("Trust Task", "Command", "Code flow", "Keyring message"). A step with
 * no confirmed name has neither.
 * It never holds a value from the person's profile, the notes' text, a DID, a link, a grant id or the match number's
 * digits: counts and field names only. `clean` enforces the shape and blanks anything that looks like an address or a
 * link, as a second guard.
 *
 * @module examples/hcp-schools/hcp-site/trace
 */

/** The most lines kept: the oldest go first. */
export const TRACE_CAP = 100;

/** The three parties, in their fixed colours (the sidebar's CSS). */
export const PARTIES = Object.freeze({
  site: "Website",
  phone: "Keyring (your phone)",
  vta: "Your vault (VTA)",
});

const MAX_TEXT = 300;
/** DIDs and links never reach the log, whatever a caller passes. */
const scrub = (v) =>
  String(v ?? "")
    .replace(/\bdid:[a-z0-9]+:\S+/gi, "[address]")
    .replace(/\bhttps?:\/\/\S+/gi, "[link]")
    .slice(0, MAX_TEXT);

/** One line in its only allowed shape. */
export function clean(e) {
  const party = (p) => (Object.hasOwn(PARTIES, p) ? p : "site");
  const out = { from: party(e?.from), to: party(e?.to ?? e?.from), say: scrub(e?.say) };
  if (e?.tech) {
    out.tech = scrub(e.tech);
    if (e?.label) out.label = scrub(e.label);
  }
  if (e?.more) out.more = scrub(e.more);
  if (e?.reported) out.reported = true;
  return out;
}

/** The log: `add` a line (stamped with `seq` and `at`), `list` a copy, `clear` for a new visitor. */
export function createTraceLog({ cap = TRACE_CAP, now = () => new Date() } = {}) {
  let seq = 0;
  const lines = [];
  return {
    add(e) {
      lines.push({ seq: ++seq, at: now().toISOString(), ...clean(e) });
      if (lines.length > cap) lines.splice(0, lines.length - cap);
    },
    list: () => lines.map((l) => ({ ...l })),
    clear() {
      lines.length = 0;
    },
  };
}

const hhmm = (iso) => (iso && !Number.isNaN(Date.parse(iso)) ? `${new Date(iso).toISOString().slice(11, 16)} UTC` : null);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The words for each step the site sees. Technical names are only those the code confirms: the plugin's command
 * (session.mjs), the one-scan code's flow type and the phone's answer (vta-agent-memory src/connect/hcp/vta_ask.rs),
 * and the HCP trust tasks the CLI sends and receives (src/hcp/uris.rs). `task-consent/decision/0.2` is confirmed only in
 * a recorded transcript. The vault holding the request, the form fill, read again, stopped, failed and the not-asked
 * lines send no message the site can name, so they have no technical line.
 */
export const STEP = {
  start: ({ mode }) =>
    mode === "one-scan"
      ? { from: "site", say: "You pressed Fill with Keyring. The website gets a one-time code ready." }
      : { from: "site", say: "The website starts a new request to your vault." },
  codeShown: () => ({
    from: "site",
    to: "phone",
    say: "The website shows a code. Scan it with Keyring.",
    label: "Code flow",
    tech: "/vti/flow/vta-ask/0.1",
    more: "The code says who is asking and how to reach it. It carries none of your data.",
  }),
  phoneSaidYes: () => ({
    from: "phone",
    to: "site",
    say: "You scanned the code and said yes. Your phone told the website which vault to ask.",
    label: "Keyring message",
    tech: "keyring/hcp/vta-answer/1.0",
    reported: true,
  }),
  requestSent: ({ mode, digits }) => ({
    from: "site",
    to: "vta",
    say:
      (mode === "one-scan"
        ? "The website sent its request to your vault."
        : "The website sent its request to your vault, which passes it to your phone. No scan needed.") +
      (digits ? ` A ${digits}-digit number is on the page, so you can check it is the same request.` : ""),
    label: "Trust Task",
    tech: "hcp/grants/request/0.1",
  }),
  held: () => ({
    from: "vta",
    to: "phone",
    say: "Your vault is holding the request while you decide on your phone.",
    more: "Nothing is shared until you approve.",
  }),
  approvedOnPhone: () => ({
    from: "phone",
    to: "vta",
    say: "You checked the number and approved on your phone.",
    label: "Trust Task",
    tech: "task-consent/decision/0.2",
    reported: true,
  }),
  granted: ({ until, fields }) => ({
    from: "vta",
    to: "site",
    say:
      `Your vault gave the website access${hhmm(until) ? ` until ${hhmm(until)}` : ""}` +
      (fields?.length ? `, for what it asked to read: ${fields.join(", ")}.` : "."),
    label: "Trust Task",
    tech: "hcp/grants/request/0.1#response",
    more: "The website learns only that it may read. Your vault checks the grant on every question.",
  }),
  asked: ({ question }) => ({
    from: "site",
    to: "vta",
    say: `The website asks your vault: “${question}”`,
    label: "Trust Task",
    tech: "hcp/entries/query/0.1",
  }),
  answered: ({ count, isError }) => ({
    from: "vta",
    to: "site",
    say: isError
      ? "Your vault refused this question."
      : count
        ? `Your vault answered with ${plural(count, "note")} from your profile.`
        : "Your vault had nothing to share for this question.",
    label: "Trust Task",
    tech: "hcp/entries/query/0.1#response",
    more: "Only what the grant allows. The notes' text is not shown here.",
  }),
  formFilled: ({ filled, total, by }) => ({
    from: "site",
    say:
      `The website filled ${filled.length} of ${plural(total, "field")} from your notes` +
      (by === "model" ? " with an AI model" : " with its own rules") +
      (filled.length ? `: ${filled.join(", ")}.` : "."),
    more: "Check each answer before you submit.",
  }),
  confirmed: () => ({
    from: "site",
    say: "You checked what arrived and pressed Confirm. Only now may the website use it.",
    more: "Until then the website only shows what arrived; it fills in nothing and writes nothing.",
  }),
  declinedNotes: () => ({
    from: "site",
    to: "vta",
    say: "You said this was not right and gave the access back. The website kept nothing it read.",
    label: "Trust Task",
    tech: "hcp/grants/relinquish/0.1",
  }),
  readAgain: () => ({ from: "site", say: "You pressed Read my profile again. The website asks the same questions." }),
  revokedOnPhone: () => ({
    from: "phone",
    to: "vta",
    say: "You tapped Revoke on your phone.",
    label: "Trust Task",
    tech: "hcp/grants/revoke/0.1",
    reported: true,
  }),
  revoked: () => ({
    from: "vta",
    to: "site",
    say: "Your vault told the website its access has ended.",
    label: "Trust Task",
    tech: "hcp/grants/revoked/0.1",
    more: "The website cannot read your profile any more. To read again it has to ask, and you have to approve.",
  }),
  stopped: () => ({ from: "site", say: "The website's connection to your vault stopped. It can no longer read your profile." }),
  failed: ({ words }) => ({ from: "site", say: `Not connected. ${words ?? ""}`.trim() }),
  notAsked: () => ({ from: "site", say: "The website did not ask your vault: it has no access left after Revoke." }),
  askAgain: () => ({
    from: "site",
    say: "You pressed Ask to read again. The website sends a new request to the same vault.",
  }),
};

const CSS = `
.tw{display:flex;align-items:flex-start}
.tw>main{flex:1;min-width:0}
.trace{--t-bg:#f6f7f9;--t-panel:#fff;--t-fg:#1c2330;--t-mute:#5d6778;--t-line:#dde1e8;--t-site:#b4491f;--t-site-bg:#fbeee7;--t-phone:#1f6f5c;--t-phone-bg:#e3f3ee;--t-vta:#3d4fb5;--t-vta-bg:#e8ebfa;--t-hl:#fff6d6;--t-label:#1d4ed8;
width:640px;flex:none;position:sticky;top:0;max-height:100vh;display:flex;flex-direction:column;background:var(--t-bg);color:var(--t-fg);border-left:1px solid var(--t-line);font-size:1.25rem;transition:width .2s}
@media (prefers-color-scheme:dark){.trace{--t-bg:#12161d;--t-panel:#1a202a;--t-fg:#e8ecf3;--t-mute:#9aa5b8;--t-line:#2c3544;--t-site:#f0946b;--t-site-bg:#3a2419;--t-phone:#6fd0b4;--t-phone-bg:#16322b;--t-vta:#9aa8ff;--t-vta-bg:#232a52;--t-hl:#3b3516;--t-label:#8fb4ff;color-scheme:dark}}
.trace.closed{width:56px}
.trace .th{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:14px 16px;border-bottom:1px solid var(--t-line)}
.trace .th h2{font:600 22px system-ui,sans-serif;margin:0;color:var(--t-fg);white-space:nowrap}
.trace button{font:inherit;font-size:16px;border:1px solid var(--t-line);background:var(--t-panel);color:var(--t-fg);border-radius:6px;padding:6px 12px;cursor:pointer}
.trace button:focus-visible{outline:2px solid var(--t-vta);outline-offset:2px}
.trace .ttech{margin-left:auto;white-space:nowrap}
.trace .tb{padding:16px;display:flex;flex-direction:column;gap:16px;overflow:auto;min-height:0}
.trace .legend{display:flex;gap:8px;flex-wrap:wrap}
.trace .chip{font-size:16px;padding:4px 12px;border-radius:999px;font-weight:600}
.trace .c-site{background:var(--t-site-bg);color:var(--t-site)}.trace .c-phone{background:var(--t-phone-bg);color:var(--t-phone)}.trace .c-vta{background:var(--t-vta-bg);color:var(--t-vta)}
.trace ol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:16px}
.trace li{border:2px solid var(--t-line);background:var(--t-panel);border-radius:12px;padding:20px 22px;min-height:150px;justify-content:center;display:flex;flex-direction:column;gap:12px}
.trace li.on{background:var(--t-hl);border-color:var(--t-fg)}
.trace li.future{opacity:.6}
.trace li.empty{min-height:0}
.trace .who{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.trace .who time{margin-left:auto;font:16px ui-monospace,Menlo,monospace;color:var(--t-mute)}
.trace .arrow{color:var(--t-mute)}
.trace .say{font-weight:600;font-size:26px;line-height:1.3}
.trace .rep{font-size:16px;color:var(--t-phone);font-style:italic}
.trace .tech{font:16px ui-monospace,Menlo,monospace;color:var(--t-mute);display:none;overflow-wrap:anywhere}
.trace .tech b{font:600 16px system-ui,sans-serif;color:var(--t-label)}
.trace.show-tech .tech{display:block}
.trace .more{font-size:20px;line-height:1.4;color:var(--t-mute);display:none}.trace li.on .more{display:block}
.trace .empty{color:var(--t-mute)}
.trace .rail{display:none;flex-direction:column;gap:8px;align-items:center;padding:12px 0}
.trace .dot{width:14px;height:14px;border-radius:50%;background:var(--t-phone)}.trace .dot.now{background:var(--t-site);outline:4px solid var(--t-site-bg)}
.trace .count{writing-mode:vertical-rl;margin-top:8px;font-size:15px;color:var(--t-mute)}
.trace.closed .tb,.trace.closed .th h2,.trace.closed .ttech{display:none}
.trace.closed .rail{display:flex}
.trace.closed .th{padding:12px 6px;justify-content:center}
@media (max-width:760px){.tw{flex-direction:column;align-items:stretch}.trace,.trace.closed{width:auto;position:static;max-height:none;transition:none;border-left:0;border-top:1px solid var(--t-line)}.trace.closed .rail{flex-direction:row;flex-wrap:wrap;padding:8px 12px}.trace.closed .count{writing-mode:horizontal-tb;margin:0 0 0 8px}.trace.closed .th{justify-content:flex-start}}
@media (prefers-reduced-motion:reduce){.trace{transition:none}}
`;

/**
 * The sidebar for `lines` (a copy of the log): its CSS, its HTML and its script. The lines are drawn by the script
 * with textContent only (no HTML from a line is ever parsed), and it fetches /trace.json for new ones.
 */
export function traceSidebar(lines) {
  const data = JSON.stringify(lines ?? []).replace(/</g, "\\u003c");
  const parties = JSON.stringify(PARTIES);
  const html = `<aside class="trace show-tech" id="trace" aria-labelledby="trace-title">
<div class="th"><button type="button" id="trace-toggle" aria-expanded="true" aria-controls="trace-body" aria-label="Collapse What is happening">❯</button><h2 id="trace-title">What is happening</h2><button type="button" class="ttech" id="trace-tech" aria-pressed="true">Hide technical names</button></div>
<div class="tb" id="trace-body"><div class="legend"><span class="chip c-site">${PARTIES.site}</span><span class="chip c-phone">${PARTIES.phone}</span><span class="chip c-vta">${PARTIES.vta}</span></div>
<ol id="trace-log" role="log" aria-live="polite" aria-label="Steps so far, newest last"></ol></div>
<div class="rail" id="trace-rail" aria-hidden="true"></div>
</aside>`;
  const script = `<script>
(function(){var lines=${data},P=${parties};
var side=document.getElementById('trace'),log=document.getElementById('trace-log'),rail=document.getElementById('trace-rail'),body=document.getElementById('trace-body'),tog=document.getElementById('trace-toggle'),tech=document.getElementById('trace-tech');
function get(k){try{return localStorage.getItem(k)}catch(e){return null}}
function put(k,v){try{localStorage.setItem(k,v)}catch(e){}}
function el(tag,cls,text){var n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=String(text);return n}
function chip(p){return el('span','chip c-'+p,P[p]||P.site)}
function clock(iso){var d=new Date(iso);return isNaN(d)?'':d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}
function setOpen(open){side.classList.toggle('closed',!open);tog.setAttribute('aria-expanded',String(open));tog.setAttribute('aria-label',open?'Collapse What is happening':'Open What is happening');tog.textContent=open?'❯':'❮';put('hcpTraceOpen',open?'1':'0');if(open){fit();body.scrollTop=body.scrollHeight}}
function setTech(on){side.classList.toggle('show-tech',on);tech.setAttribute('aria-pressed',String(on));tech.textContent=(on?'Hide':'Show')+' technical names';put('hcpTraceHideTech',on?'0':'1')}
function draw(){log.textContent='';rail.textContent='';
if(!lines.length)log.appendChild(el('li','empty','Nothing yet. Press Fill with Keyring to start.'));
lines.forEach(function(l,i){var last=i===lines.length-1,li=el('li',last?'on':'');if(last)li.setAttribute('aria-current','step');
var who=el('div','who');who.appendChild(chip(l.from));if(l.to&&l.to!==l.from){who.appendChild(el('span','arrow','→'));who.appendChild(chip(l.to))}
var t=el('time','',clock(l.at));t.setAttribute('datetime',l.at);who.appendChild(t);li.appendChild(who);
li.appendChild(el('span','say',l.say));if(l.reported)li.appendChild(el('span','rep','reported by your phone'));
if(l.tech){var tc=el('span','tech');if(l.label)tc.appendChild(el('b','tl',l.label+':'));tc.appendChild(document.createTextNode((l.label?' ':'')+l.tech));li.appendChild(tc)}if(l.more)li.appendChild(el('span','more',l.more));log.appendChild(li)});
lines.slice(-12).forEach(function(l,i,a){rail.appendChild(el('span','dot'+(i===a.length-1?' now':'')))});
rail.appendChild(el('span','count',lines.length+(lines.length===1?' step':' steps')));
fit();body.scrollTop=body.scrollHeight}
var head=side.querySelector('.th'),narrow=window.matchMedia('(max-width:760px)');
function fit(){if(narrow.matches){body.style.maxHeight='';return}var top=Math.max(0,side.getBoundingClientRect().top);body.style.maxHeight=Math.max(160,window.innerHeight-top-head.offsetHeight)+'px'}
window.addEventListener('scroll',fit,{passive:true});window.addEventListener('resize',fit);
tog.addEventListener('click',function(){setOpen(side.classList.contains('closed'))});
tech.addEventListener('click',function(){setTech(!side.classList.contains('show-tech'))});
setOpen(get('hcpTraceOpen')!=='0');setTech(get('hcpTraceHideTech')!=='1');draw();
function key(a){return a.length+':'+(a.length?a[a.length-1].seq:0)}
setInterval(function(){fetch('/trace.json').then(function(r){return r.json()}).then(function(n){var a=n.lines||[];if(key(a)!==key(lines)){lines=a;draw()}}).catch(function(){})},2000);})();
</script>`;
  return { css: CSS, html, script };
}
