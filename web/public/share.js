// A shared result (/r/<id>): read only, from /api/shares/<id>. Its owner can stop sharing it here.
const $ = (id) => document.getElementById(id);
const id = location.pathname.split("/").pop();
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const LANGUAGE = { tsx: "typescript", ts: "typescript", jsx: "javascript", js: "javascript", mjs: "javascript", vue: "xml", svelte: "xml", html: "xml", css: "css", scss: "scss", less: "less", json: "json", dart: "dart", cs: "csharp", razor: "xml", rs: "rust", kt: "kotlin", java: "java" };
let files = [];

function showFile(i) {
  const content = files[i]?.content ?? "";
  const language = LANGUAGE[(files[i]?.path ?? "").split(".").pop()];
  const code = $("code");
  if (window.hljs && language && window.hljs.getLanguage(language)) code.innerHTML = window.hljs.highlight(content, { language, ignoreIllegals: true }).value;
  else code.textContent = content;
  $("gutter").textContent = content.split("\n").map((_, n) => n + 1).join("\n");
  for (const b of $("fileTabs").querySelectorAll("button")) b.setAttribute("aria-selected", String(Number(b.dataset.file) === i));
}

function selectTab(name) {
  for (const b of document.querySelectorAll("[data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === name));
  for (const p of document.querySelectorAll("[data-panel]")) p.hidden = p.dataset.panel !== name;
}

async function load() {
  const res = await fetch(`/api/shares/${encodeURIComponent(id)}`);
  $("shareLoading").hidden = true;
  if (!res.ok) {
    await res.text().catch(() => ""); // read to the end, so the request is finished rather than left open
    $("shareGone").hidden = false;
    return;
  }
  const s = await res.json();
  document.title = `${s.name} · shared from Tulpar`;
  $("shareName").textContent = s.name;
  const when = new Date(s.sharedAt).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  $("shareMeta").textContent = `${s.project} · ${s.attempts} attempt${s.attempts === 1 ? "" : "s"} · shared ${when}`;
  const [cls, text] = {
    verified: ["pass", "Verified — every check ran and passed."],
    "unchecked-remain": ["skip", "No check failed. Some couldn't be checked; they're listed below."],
    failed: ["fail", "Some checks failed after the last attempt. The files are the best attempt."],
  }[s.status] ?? ["skip", ""];
  $("banner").className = `banner ${cls}`;
  $("banner").textContent = text;
  if (s.designNote) $("banner").insertAdjacentHTML("beforeend", `<span class="asked">${esc(s.designNote)}</span>`);
  if (s.request) $("banner").insertAdjacentHTML("beforeend", `<span class="asked">Changed as asked: “${esc(s.request)}”</span>`);
  $("checks").innerHTML = (s.checks ?? []).map((c) => {
    const icon = { pass: "✓", fail: "✕", "not-checked": "–" }[c.status];
    const what = c.status === "not-checked" ? `${c.title}: not checked — ${c.summary}` : cap(c.summary);
    const details = (c.details ?? []).filter((d) => !d.startsWith("✓")).map((d) => d.replace(/^[✗–]\s*/, ""));
    return `<li class="${c.status}"><span class="icon">${icon}</span><div><div class="what">${esc(what)}</div>${details.length ? `<ul>${details.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>` : ""}</div></li>`;
  }).join("") + ((s.warnings ?? []).length ? `<li class="not-checked"><span class="icon">!</span><div><div class="what">Notes</div><ul>${s.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div></li>` : "");
  $("renderTab").hidden = !s.hasRender;
  if (s.hasRender) $("render").src = `/api/shares/${encodeURIComponent(id)}/render.png`;
  files = s.files ?? [];
  $("fileTabs").innerHTML = files.map((f, i) => `<button type="button" data-file="${i}" aria-selected="${i === 0}">${esc(f.path)}</button>`).join("");
  showFile(0);
  $("shareOwner").hidden = !s.mine;
  $("shareView").hidden = false;
}

document.querySelector(".tabs").addEventListener("click", (e) => {
  const t = e.target.closest("[data-tab]");
  if (t) selectTab(t.dataset.tab);
});
$("fileTabs").addEventListener("click", (e) => {
  const t = e.target.closest("[data-file]");
  if (t) showFile(Number(t.dataset.file));
});
$("copy").addEventListener("click", async () => {
  const i = Number($("fileTabs").querySelector('[aria-selected="true"]')?.dataset.file ?? 0);
  try {
    await navigator.clipboard.writeText(files[i]?.content ?? "");
    $("copy").textContent = "Copied";
    setTimeout(() => ($("copy").textContent = "Copy"), 1500);
  } catch {
    $("copy").textContent = "Select the code to copy";
  }
});
$("unshare").addEventListener("click", async () => {
  if (!confirm("Stop sharing? The link will no longer open this result.")) return;
  const res = await fetch(`/api/shares/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (res.ok) {
    $("shareView").hidden = true;
    $("shareGone").hidden = false;
  }
});

load().catch(() => {
  $("shareLoading").textContent = "Couldn't load the result. Reload the page to try again.";
});
