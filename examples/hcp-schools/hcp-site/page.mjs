/**
 * The page of a demo school site. A made-up school asks the person's VTA,
 * through Keyring, to read their profile, and fills its enrollment form from what it may read.
 *
 * Settings (environment): SCHOOL_NAME, SCHOOL_PROGRAM, SCHOOL_INITIALS, SCHOOL_COLOR, SCHOOL_ACCENT, SCHOOL_FIELDS
 * (comma list from: name, grade, courses, activities, awards), SCHOOL_TOWN. The form is filled by a Claude model when
 * ANTHROPIC_API_KEY is set (model-fill.mjs, run by native-session.mjs), else by `fill` below.
 *
 * @module examples/hcp-schools/hcp-site/page
 */
import { qrSvg } from "./qr.mjs";
import { traceSidebar } from "./trace.mjs";

const env = (k, d) => (process.env[k] && process.env[k].trim()) || d;
export const SITE_NAME = env("SCHOOL_NAME", "Round Rock High School");
const PROGRAM = env("SCHOOL_PROGRAM", "Transfer enrollment · Fall 2027");
const INITIALS = env("SCHOOL_INITIALS", "RR");
const COLOR = env("SCHOOL_COLOR", "#0b3d2e");
const ACCENT = env("SCHOOL_ACCENT", "#f5c542");
const TOWN = env("SCHOOL_TOWN", "Round Rock, Texas");
export const FIELDS = env("SCHOOL_FIELDS", "name,grade,courses").split(",").map((f) => f.trim());
/** The school's own reason, shown to the visitor. It is not sent: the request's purpose is a URI (server.mjs). */
const PURPOSE_TEXT = env("SCHOOL_PURPOSE_TEXT", "");
export const OPERATOR = `${SITE_NAME} (fictional)`;

export const FIELD_INFO = {
  name: { label: "Student's full name", match: /^(name|student|full name)\s*:\s*(.+)$/i },
  grade: { label: "Grade entering", match: /^(grade|grade level|year)\s*:\s*(.+)$/i },
  courses: { label: "Courses completed (with grades)", match: /^(courses?|completed courses|transcript)\s*:\s*(.+)$/i },
  activities: { label: "Activities", match: /^(activities|clubs|sports)\s*:\s*(.+)$/i },
  awards: { label: "Awards", match: /^(awards?|honou?rs?)\s*:\s*(.+)$/i },
};

export const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

const hhmm = (iso) => (iso ? `${new Date(iso).toISOString().slice(11, 16)} UTC` : "unknown");

/** Every text the school may read now, newest answer per question, no repeats. */
export function readTexts(s) {
  const latest = new Map();
  for (const a of s.answers ?? []) latest.set(a.question, a);
  const out = [];
  for (const a of latest.values()) for (const t of a.texts ?? []) if (!out.includes(t)) out.push(t);
  return out;
}

/** Field values from the texts. A label may start a note ("Grade: 10") or sit inside one long note
 * ("Name: Maya Grade: 10 Courses: …"); the colon is optional. Each value runs to the next label. */
const LABELS = {
  name: ["full name", "student", "name"],
  grade: ["grade level", "grade", "year"],
  courses: ["completed courses", "transcript", "courses", "course"],
  activities: ["activities", "activity", "clubs", "sports"],
  awards: ["awards", "award", "honors", "honours"],
};
/** Label words that count only before a colon: alone at the start of a note they are as likely to begin a sentence. */
const COLON_ONLY = ["student", "year"];
/** A grade said in words: the school year's name, or the ordinal before "grade". */
const GRADE_WORDS = {
  freshman: "9",
  sophomore: "10",
  junior: "11",
  senior: "12",
  ninth: "9",
  tenth: "10",
  eleventh: "11",
  twelfth: "12",
};
export function fill(texts) {
  const all = Object.entries(LABELS).flatMap(([field, words]) => words.map((w) => ({ field, w })));
  all.sort((a, b) => b.w.length - a.w.length);
  const alt = all.map((x) => x.w.replace(/ /g, "\\s+")).join("|");
  const re = new RegExp(`(?:^|[\\s,;.])(${alt})\\s*:?\\s+`, "gi");
  const v = {};
  for (const t of texts) {
    const text = ` ${String(t).trim()}`;
    // Without a colon a label counts only at the start of a line ("Activities robotics club"),
    // so a sentence such as "has won awards in it" is not read as an "Awards" label.
    // "Student" and "Year" are labels only with a colon: "Student council treasurer" is an activity, not a name.
    const hits = [...text.matchAll(re)].filter(
      (m) =>
        m[0].includes(":") ||
        (!COLON_ONLY.includes(m[1].toLowerCase()) && (m.index === 0 || text[m.index] === "\n")),
    );
    hits.forEach((m, i) => {
      const word = m[1].toLowerCase().replace(/\\s+/g, " ");
      const field = all.find((x) => x.w === word)?.field;
      const from = m.index + m[0].length;
      const to = i + 1 < hits.length ? hits[i + 1].index : text.length;
      const val = text.slice(from, to).trim().replace(/[,;]$/, "").trim();
      if (field && FIELDS.includes(field) && val && !v[field]) v[field] = val;
    });
  }
  // Plain sentences, as an agent writes a note: "Sam is a 10th-grade student.",
  // "I currently have grades as C in math and B in English", "Enjoys gymnastics.",
  // "Interested in robotics and has won awards in it." Used only where no labelled note filled a field.
  const cap = (s) => s.trim().replace(/^\w/, (c) => c.toUpperCase());
  const acts = [];
  for (const t of texts) {
    const s = String(t).trim();
    let m;
    if ((m = s.match(/^(?:my name is\s+)?([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)\s+is\s+an?\s+(\d{1,2})(?:st|nd|rd|th)?[-\s]grade/))) {
      v.name ??= m[1];
      v.grade ??= m[2];
    } else if ((m = s.match(/\b(?:in|entering)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)[-\s]grade/i))) v.grade ??= m[1];
    if (/\bgrades?\b/i.test(s)) {
      const pairs = [...s.matchAll(/\b([A-F][+-]?)\s+in\s+([A-Za-z][A-Za-z ]*?)(?=\s+and\s+|[,;.]|$)/g)];
      if (pairs.length) v.courses ??= pairs.map((p) => `${cap(p[2])} (${p[1]})`).join(", ");
    }
    const topic = s.match(/\b(?:enjoys|likes|interested in|does|plays)\s+([a-z][a-z ]*?)(?=\s+and\s+|[,;.]|$)/i)?.[1];
    if (topic && !/\bfavou?rite\b|\btea\b|\bseat\b/i.test(s)) acts.push(cap(topic));
    if (/\bwon\b.*\bawards?\b|\bawards?\b.*\bwon\b/i.test(s)) {
      const about = s.match(/awards?\s+in\s+([a-z][a-z ]*?)(?=[,;.]|$)/i)?.[1];
      const field = about && !/^it$/i.test(about) ? about : topic;
      v.awards ??= field ? `${cap(field)} awards` : "Awards (see profile)";
    }
  }
  // First-person notes, as a person or an agent writes them in a profile: "My name is Sam.",
  // "I take Biology and I got a B.", "I got an A in Algebra 2.", "I'm in 10th grade.",
  // "I won first place at the regional science fair.", "I play soccer." Also only where nothing above filled a field.
  const courses = [];
  const awards = [];
  for (const t of texts) {
    for (const raw of String(t).split(/(?<=[.!?])\s+|\n+/)) {
      const s = raw.trim();
      let m;
      if ((m = s.match(/\b[Mm]y name is\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)*)/u))) v.name ??= m[1];
      if ((m = s.match(/\b(\d{1,2})(?:st|nd|rd|th)[-\s]?grade(?:r)?\b/i) ?? s.match(/\bgrade\s+(\d{1,2})\b/i))) v.grade ??= m[1];
      // "I'm a sophomore.", "I am in tenth grade."
      if ((m = s.match(/\ban?\s+(freshman|sophomore|junior|senior)\b/i) ?? s.match(/\b(ninth|tenth|eleventh|twelfth)[-\s]grade(?:r)?\b/i)))
        v.grade ??= GRADE_WORDS[m[1].toLowerCase()];
      // "Biology: B+", a course and its letter grade as a label line of its own.
      if ((m = s.match(/^([\p{Lu}][\p{L}0-9 &]*?)\s*:\s*([A-F][+-]?)\.?$/u)) && !Object.values(LABELS).flat().includes(m[1].toLowerCase()))
        courses.push(`${cap(m[1])} (${m[2].toUpperCase()})`);
      if ((m = s.match(/\bI\s+(?:take|took|am taking|have taken|completed|finished)\s+(.+?)\s+and\s+(?:I\s+)?(?:got|have|received|earned|get)\s+an?\s+([A-F][+-]?)(?=[\s,;.!]|$)/i)))
        courses.push(`${cap(m[1])} (${m[2].toUpperCase()})`);
      else
        for (const p of s.matchAll(/\b(?:(?:got|have|received|earned|get)|(?<=\band))\s+an?\s+([A-F][+-]?)\s+in\s+([\p{L}0-9][\p{L}0-9 ]*?)(?=\s+and\s+|[,;.!]|$)/giu))
          courses.push(`${cap(p[2])} (${p[1].toUpperCase()})`);
      if ((m = s.match(/\b(?:won|received|earned|got|took)\s+((?:first|second|third|1st|2nd|3rd)\s+place|an?\s+[\p{L} ]*?(?:award|prize|medal)|[\p{L} ]*?(?:award|prize|medal))(?:\s+(?:at|in|for)\s+(?:the\s+)?([\p{L}0-9 ]+?))?(?=[,;.!]|$)/iu)))
        awards.push(m[2] ? `${cap(m[1].replace(/^an?\s+/i, ""))}, ${m[2].trim()}` : cap(m[1].replace(/^an?\s+/i, "")));
      if ((m = s.match(/\bI\s+(?:play|do|am in|joined|belong to|am on|am a member of)\s+(?:the\s+)?([\p{L} ]+?)(?=[,;.!]|$)/iu)) && !/\bgrade\b/i.test(m[1]))
        acts.push(cap(m[1]));
    }
  }
  if (courses.length) v.courses ??= [...new Set(courses)].join(", ");
  if (awards.length) v.awards ??= [...new Set(awards)].join("; ");
  if (acts.length && !v.activities) v.activities = [...new Set(acts)].join(", ");
  return v;
}

/** A note shown on one line: whitespace folded, cut at `n` characters. */
const short = (t, n = 140) => {
  const one = String(t).replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

function form(values, state, sources = {}) {
  const disabled = state !== "filled";
  const rows = FIELDS.filter((f) => FIELD_INFO[f])
    .map((f) => {
      const val = values[f] ?? "";
      const filledClass = val ? " filled" : "";
      // A value the model read keeps the profile mark and names the note it came from.
      const note = val && sources[f] ? sources[f] : null;
      const title = note ? ` title="${esc(`From: ${note}`)}"` : "";
      return `<label class="field${filledClass}"><span>${esc(FIELD_INFO[f].label)}</span>
<input type="text" name="${f}" value="${esc(val)}"${title} ${disabled ? "disabled" : "required"} placeholder="${state === "filled" ? "Not in your profile — type it" : "—"}">
${val ? `<small class="from">From your Keyring profile</small>` : ""}${note ? `\n<small class="note">From: “${esc(short(note))}”</small>` : ""}</label>`;
    })
    .join("\n");
  return `<form class="app" onsubmit="event.preventDefault();try{sessionStorage.setItem('submitted','1')}catch(e){};document.getElementById('done').hidden=false;this.hidden=true;">
${rows}
${state === "filled" ? `<button class="primary" type="submit">Submit application</button>` : ""}
</form>
<div id="done" class="done" hidden><b>Application received.</b> Thank you. The Admissions Office will be in touch. <span class="muted">(Demo: nothing was sent anywhere.)</span></div>`;
}

function steps(active, scan) {
  const names = [scan ? "Scan with Keyring" : "Enter your VTA's address", "Approve on your phone", "Your form fills in", "Submit"];
  return `<ol class="steps">${names.map((n, i) => `<li class="${i < active ? "done" : i === active ? "now" : ""}">${esc(n)}</li>`).join("")}</ol>`;
}

/** A re-ask with no scan: the request went straight to the person's phone. */
function askedAgain(s) {
  return `${steps(1, false)}
<section class="card">
<h2>Request sent to your phone</h2>
<p>We asked to read your profile${s.again ? " again" : ""}. Open <b>Keyring</b>: the request is waiting for you.</p>
${s.matchNumber ? `<p>If it asks for a number, type:</p><p class="number">${esc(s.matchNumber)}</p>\n` : ""}<p class="muted">Waiting for your approval…</p>
</section>`;
}

function body(s) {
  const scan = s.mode ? s.mode === "one-scan" : Boolean(s.oneScan);
  switch (s.phase) {
    case "idle": {
      const error = s.error ? `<p class="error">${esc(s.error)}</p>` : "";
      return `${steps(0, scan)}
<section class="card">
<h2>Enroll with Keyring</h2>
<p>${
        s.oneScan
          ? "No typing, no account. Scan once with Keyring and we fill in this form from your own profile, only after you approve."
          : "No account. Paste your VTA's address, approve on your phone, and we fill in this form from your own profile."
      }</p>${PURPOSE_TEXT ? `\n<p class="muted">Why we ask: ${esc(PURPOSE_TEXT)}.</p>` : ""}
${form({}, "empty")}
${
  s.oneScan
    ? `<form method="post" action="/start"><input type="hidden" name="how" value="one-scan">
<button class="primary big" type="submit">Fill with Keyring</button></form>`
    : `<form method="post" action="/start"><label>Your VTA's address<input name="vta" type="text" required maxlength="512" placeholder="did:webvh:…" autocomplete="off"></label>
<button class="primary big" type="submit">Fill with Keyring</button></form>
<p class="muted">Keyring then shows our request in its Requests list: approve it there.</p>`
}
${error}
<p class="privacy">🔒 You decide. We can read only what you approve, for a limited time, and you can take it back whenever you like.</p>
</section>`;
    }
    case "starting":
      return `${steps(0, scan)}<section class="card"><h2>${scan ? "Preparing your code…" : "Sending your request…"}</h2><p class="muted">One moment.</p></section>`;
    case "asking":
      if (s.mode === "paste") return askedAgain(s);
      return `${steps(0, scan)}
<section class="card split">
<div class="qr">${s.qr ? qrSvg(s.qr, 5) : `<p class="muted">Code coming…</p>`}</div>
<div><h2>Scan with Keyring</h2>
<p>Open <b>Keyring</b> and scan this code.</p>
<p>Your phone asks if <b>${esc(SITE_NAME)}</b> may send you a request. Tap <b>Yes</b>. We get only the address to send it to.</p>
<details class="muted"><summary>Can't scan?</summary><p>Copy this link into Keyring instead:</p><textarea readonly rows="4">${esc(s.link)}</textarea></details>
<form method="post" action="/reset"><button type="submit" class="link">Make a new code</button></form>
</div></section>
${form({}, "empty")}`;
    case "waiting":
      if (s.mode === "paste") return askedAgain(s);
      return `${steps(1, scan)}
<section class="card">
<h2>Approve on your phone</h2>
<p>Keyring shows our request: <b>${esc(SITE_NAME)}</b> wants to read your profile for enrollment.</p>
${s.mode === "one-scan" && s.matchNumber ? `<p>If it asks for a number, type:</p><p class="number">${esc(s.matchNumber)}</p>` : ""}
<p class="muted">Waiting for your approval…</p>
</section>
${form({}, "empty")}`;
    case "arrived": {
      const texts = readTexts(s);
      return `${steps(2, scan)}
<section class="card">
<p class="badge ok">✓ Access granted until ${esc(hhmm(s.grant?.until))}</p>
<h2>Is this yours? Check what arrived</h2>
<p>This is what your VTA sent ${esc(SITE_NAME)}. <b>We have not used it.</b> Nothing is filled in until you confirm.</p>
<ul class="arrived">${texts.map((t) => `<li>${esc(t)}</li>`).join("") || "<li class=muted>Nothing was sent: your VTA has no notes of the kind this school asked for.</li>"}</ul>
<form method="post" action="/confirm" class="inline"><button class="primary big" type="submit">Yes, this is mine: confirm</button></form>
<form method="post" action="/decline" class="inline"><button type="submit" class="link">No, give the access back</button></form>
</section>
${form({}, "empty")}`;
    }
    case "approved": {
      const texts = readTexts(s);
      // The session's extraction for these notes (model-fill.mjs), else the rules while it runs or when it is not there.
      const done = s.extracted && s.extracted.key === JSON.stringify(texts) ? s.extracted : null;
      const values = done ? done.values : fill(texts);
      const sources = done?.sources ?? {};
      // "Filling in your form…" until the first answers, and, with a model, until it has read them the first time.
      const reading = (s.answers ?? []).length === 0 || (Boolean(s.ai) && !s.extracted);
      return `${steps(reading ? 2 : 3, scan)}
<section class="card">
<p class="badge ok">✓ Access granted until ${esc(hhmm(s.grant?.until))}</p>
<h2>${reading ? "Filling in your form…" : "Check your details"}</h2>
${form(values, reading ? "empty" : "filled", sources)}
${s.ai ? `<p class="muted ai">This school uses an AI model to read the notes you share into this form; check each answer before you submit.</p>\n` : ""}<details class="receipt"><summary>What we read from your profile${s.reads ? ` (${s.reads} ${s.reads === 1 ? "read" : "reads"}, last at ${esc(hhmm(s.lastReadAt))})` : ""}</summary>
<ul>${texts.map((t) => `<li>${esc(t)}</li>`).join("") || "<li class=muted>Nothing yet.</li>"}</ul>
<p class="muted">We read only while your approval lasts. You can see the same list in Keyring, and end our access there at any time.</p>
<form method="post" action="/read-again"><button type="submit" class="link">Read my profile again</button></form>
</details>
</section>`;
    }
    case "ended":
      return `<section class="card">
<p class="badge stop">Access ended ${esc(hhmm(s.ended?.at))}</p>
<h2>${s.ended?.reason === "revoked" ? `You ended ${esc(SITE_NAME)}'s access` : s.ended?.reason === "relinquished" ? `You gave the access back` : s.ended?.reason === "expired" ? `The access you gave ${esc(SITE_NAME)} has run out` : "Our connection to your profile stopped"}</h2>
<p><b>${esc(SITE_NAME)} can no longer read your profile.</b> To read it again we would have to ask you, and you would have to approve.</p>
<p class="muted">What you already submitted in your application stays with our Admissions Office, like any form you hand in.</p>
<form method="post" action="/ask-again-phone"><button type="submit" class="primary">Ask to read again</button></form>
<p class="muted">Demo: sends a new request straight to the student's phone. No scan needed, because we know where to send it from last time.</p>
<form method="post" action="/reset"><button type="submit" class="link">Start a new application</button></form>
</section>`;
    case "failed":
      return `<section class="card"><h2>Not connected</h2><p>${esc(s.failure?.words)}</p>
<form method="post" action="/reset"><button type="submit" class="primary">Try again</button></form></section>`;
    default:
      return `<p>Unknown state.</p>`;
  }
}

/**
 * The page for state `s`. `trace`, when given (the site runs with SCHOOL_TRACE=1), is the visit's log of steps, shown
 * in the "What is happening" sidebar (trace.mjs); without it the page has no sidebar and no trace script.
 */
export function renderPage(s, { trace } = {}) {
  const side = Array.isArray(trace) ? traceSidebar(trace) : null;
  const watch = JSON.stringify({ phase: s.phase, reads: s.reads ?? 0, answers: (s.answers ?? []).length, qr: s.qr ? `${s.qr.length} rows` : null, n: s.matchNumber ?? null, p: Boolean(s.pendingKey) }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(SITE_NAME)} · Enroll</title>
<link rel="icon" href="data:,">
<style>
:root{--c:${COLOR};--a:${ACCENT};--ink:#1c1f24;--muted:#5d6470;--line:#e3e6ea;--bg:#f7f6f2}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:var(--ink);background:var(--bg)}
.demo{background:#fff3cd;color:#5c4400;font-size:.8rem;text-align:center;padding:.35rem 1rem}
header{background:var(--c);color:#fff}
.bar{max-width:62rem;margin:0 auto;padding:.9rem max(16px,env(safe-area-inset-left));display:flex;align-items:center;gap:.9rem;flex-wrap:wrap}
.crest{width:2.8rem;height:2.8rem;border-radius:50%;background:var(--a);color:var(--c);display:grid;place-items:center;font:700 1.05rem Georgia,'Times New Roman',serif;border:3px solid #fff}
.name{font:700 1.25rem Georgia,'Times New Roman',serif}
.town{font-size:.8rem;opacity:.85}
nav{margin-left:auto;display:flex;gap:1.1rem;font-size:.9rem}
nav span{opacity:.9}
.hero{background:linear-gradient(0deg,rgba(0,0,0,.25),rgba(0,0,0,.25)),var(--c);color:#fff;border-top:4px solid var(--a)}
.hero .in{max-width:62rem;margin:0 auto;padding:1.6rem max(16px,env(safe-area-inset-left))}
.hero h1{font:700 1.9rem Georgia,'Times New Roman',serif;margin:0 0 .3rem}
.hero p{margin:0;opacity:.92}
main{max-width:62rem;margin:0 auto;padding:1.2rem max(16px,env(safe-area-inset-left)) 3rem}
.steps{display:flex;gap:.5rem;list-style:none;padding:0;margin:0 0 1rem;flex-wrap:wrap;counter-reset:s}
.steps li{counter-increment:s;font-size:.85rem;padding:.35rem .7rem;border-radius:999px;background:#fff;border:1px solid var(--line);color:var(--muted)}
.steps li::before{content:counter(s) ". "}
.steps li.now{border-color:var(--c);color:var(--c);font-weight:600}
.steps li.done{background:var(--c);color:#fff;border-color:var(--c)}
.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:1.2rem 1.3rem;margin-bottom:1rem}
.card h2{font:700 1.25rem Georgia,'Times New Roman',serif;margin:.2rem 0 .6rem;color:var(--c)}
.split{display:flex;gap:1.5rem;flex-wrap:wrap;align-items:center}
.split>div{flex:1 1 16rem;min-width:0}
.qr svg{width:260px;max-width:100%;height:auto;border:10px solid #fff;outline:1px solid var(--line)}
.app{display:grid;gap:.8rem;margin:.8rem 0}
.field{display:grid;gap:.25rem}
.field span{font-weight:600;font-size:.9rem}
.field input{font:inherit;padding:.6rem .7rem;border:1px solid var(--line);border-radius:8px;background:#fafbfc}
.field.filled input{background:#eef7f1;border-color:#9cc9ad}
.from{color:#2f7a4e;font-size:.78rem}
.note{color:var(--muted);font-size:.76rem;overflow-wrap:anywhere}
.ai{font-size:.85rem;margin:.2rem 0 .6rem}
button{font:inherit;cursor:pointer}
.primary{background:var(--c);color:#fff;border:0;border-radius:8px;padding:.7rem 1.2rem;font-weight:600}
.primary.big{font-size:1.05rem;padding:.85rem 1.4rem}
.link{background:none;border:0;color:var(--c);text-decoration:underline;padding:.3rem 0}
.number{font:700 2.6rem/1 ui-monospace,Menlo,monospace;letter-spacing:.35rem;color:var(--c);margin:.3rem 0 .8rem}
.badge{display:inline-block;font-size:.82rem;font-weight:600;padding:.3rem .65rem;border-radius:999px;margin:0}
.badge.ok{background:#e6f4ea;color:#1e6b3a}
.badge.stop{background:#fdecea;color:#9b1c1c}
.receipt{margin-top:.6rem;font-size:.9rem}
.receipt summary{cursor:pointer;color:var(--c);font-weight:600}
.privacy{color:var(--muted);font-size:.88rem;margin-top:.8rem}
.muted{color:var(--muted)}
.error{color:#9b1c1c;font-weight:600}
.done{background:#e6f4ea;border:1px solid #9cc9ad;border-radius:8px;padding:.8rem 1rem}
textarea{width:100%;font:.75rem ui-monospace,Menlo,monospace}
footer{color:var(--muted);font-size:.8rem;text-align:center;padding:1.5rem 1rem}
${side ? side.css : ""}form.inline{display:inline-block;margin:.4rem .8rem .2rem 0}ul.arrived{background:#fff;border:1px solid var(--line);border-radius:8px;padding:.7rem 1.6rem}
</style></head>
<body>
<div class="demo">Demo school, made-up data only · ${esc(OPERATOR)} · runs on this computer</div>
<header><div class="bar"><div class="crest">${esc(INITIALS)}</div><div><div class="name">${esc(SITE_NAME)}</div><div class="town">${esc(TOWN)}</div></div>
<nav><span>About</span><span>Academics</span><span>Athletics</span><span><b>Admissions</b></span></nav></div></header>
<div class="hero"><div class="in"><h1>${esc(PROGRAM.split("·")[0].trim())}</h1><p>${esc(PROGRAM)} · Office of Admissions</p></div></div>
${side ? `<div class="tw">` : ""}<main>
${body(s)}
</main>
${side ? `${side.html}</div>\n` : ""}<footer>${esc(SITE_NAME)} is a made-up school for a Keyring demo. Your profile stays on your own VTA; this page can only read what you approve.</footer>
<script>
(function(){var now=${watch};
try{if(sessionStorage.getItem('submitted')==='1'&&now.phase==='approved'){var f=document.querySelector('form.app');var d=document.getElementById('done');if(f&&d){f.hidden=true;d.hidden=false}}}catch(e){}
if(now.phase==='ended'||now.phase==='idle'){try{sessionStorage.removeItem('submitted')}catch(e){}}
setInterval(function(){fetch('/state.json').then(function(r){return r.json()}).then(function(n){
var a=n.answers||0;if(n.phase!==now.phase||(n.reads||0)!==now.reads||a!==now.answers||(n.qr||null)!==now.qr||(n.matchNumber||null)!==now.n||Boolean(n.filling)!==now.p)location.reload();}).catch(function(){});},2000);})();
</script>
${side ? `${side.script}\n` : ""}</body></html>`;
}
