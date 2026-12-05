// The Check page: a component's files checked in a built-in design system by /api/check. No model runs.
const $ = (id) => document.getElementById(id);
const MAX_FILES = 5;
const project = $("checkProject");
const list = $("checkFiles");
const error = $("checkError");
const run = $("checkRun");

const EXAMPLE_NAME = { react: "Card.tsx", vue: "Card.vue", svelte: "Card.svelte", angular: "card.component.ts", "web-components": "card.ts", flutter: "card.dart", blazor: "Card.razor", leptos: "card.rs", compose: "Card.kt", vaadin: "Card.java" };
const KIND = { "hard-coded": "Hard-coded value", "invented-token": "Token that doesn't exist", unsafe: "Unsafe code" };

function addFile(name = "", content = "") {
  if (list.children.length >= MAX_FILES) return;
  const n = list.children.length + 1;
  const row = document.createElement("div");
  row.className = "check-file";
  row.innerHTML = `<div class="check-file-head"><input type="text" class="check-name" aria-label="File name ${n}" placeholder="File name, e.g. ${placeholderName()}" spellcheck="false" autocomplete="off">${n > 1 ? '<button type="button" class="link-btn muted check-remove">Remove</button>' : ""}</div><textarea class="check-code" aria-label="Code of file ${n}" spellcheck="false" placeholder="Paste the code here"></textarea>`;
  row.querySelector(".check-name").value = name;
  row.querySelector(".check-code").value = content;
  row.querySelector(".check-remove")?.addEventListener("click", () => {
    row.remove();
    $("checkAdd").hidden = false;
  });
  list.append(row);
  $("checkAdd").hidden = list.children.length >= MAX_FILES;
}

function placeholderName() {
  const adapter = project.selectedOptions[0]?.dataset.adapter;
  return EXAMPLE_NAME[adapter] ?? "Card.tsx";
}

$("checkAdd").addEventListener("click", () => addFile());
project.addEventListener("change", () => {
  for (const input of list.querySelectorAll(".check-name")) input.placeholder = `File name, e.g. ${placeholderName()}`;
});

async function load() {
  addFile();
  const [config, me] = await Promise.all([fetch("/api/config").then((r) => r.json()), fetch("/api/me").then((r) => r.json()).catch(() => ({}))]);
  project.innerHTML = "";
  for (const p of config.projects) {
    const option = new Option(p.label, p.id);
    option.dataset.adapter = p.adapter;
    project.append(option);
  }
  const remembered = localStorage.getItem("tulpar.checkProject");
  if (remembered && config.projects.some((p) => p.id === remembered)) project.value = remembered;
  project.dispatchEvent(new Event("change"));
  if (config.signIn && !me.signedIn) {
    $("checkSignIn").hidden = false;
    run.textContent = "Sign in with GitHub to check";
  }
}

function files() {
  return [...list.querySelectorAll(".check-file")]
    .map((row) => ({ path: row.querySelector(".check-name").value.trim(), content: row.querySelector(".check-code").value }))
    .filter((f) => f.path || f.content.trim());
}

$("checkForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  error.textContent = "";
  if (!$("checkSignIn").hidden) {
    location.href = "/auth/github?next=/check";
    return;
  }
  const sent = files();
  if (!sent.length) return void (error.textContent = "Paste your component's code first.");
  const unnamed = sent.find((f) => !f.path);
  if (unnamed) return void (error.textContent = `Give each file its name, such as ${placeholderName()}: the name tells Tulpar what kind of file it is.`);
  if (!sent.some((f) => f.content.trim())) return void (error.textContent = "Paste your component's code first.");
  localStorage.setItem("tulpar.checkProject", project.value);
  run.disabled = true;
  run.textContent = "Checking…";
  try {
    const response = await fetch("/api/check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: project.value, files: sent }) });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      error.textContent = body.error ?? "The check didn't run. Try again in a minute.";
      if (body.signIn) $("checkSignIn").hidden = false;
      return;
    }
    show(body.findings ?? [], sent);
  } catch {
    error.textContent = "Tulpar didn't answer. Check your connection and try again.";
  } finally {
    run.disabled = false;
    run.textContent = $("checkSignIn").hidden ? "Check again" : "Sign in with GitHub to check";
  }
});

function show(findings, sent) {
  const result = $("checkResult");
  const ul = $("checkList");
  ul.innerHTML = "";
  result.hidden = false;
  result.classList.toggle("clean", !findings.length);
  const system = project.selectedOptions[0]?.textContent ?? "the design system";
  if (!findings.length) {
    $("checkTitle").textContent = "No problems found";
    $("checkSummary").textContent = `No hard-coded values, no invented tokens and nothing unsafe in ${sent.length === 1 ? sent[0].path : `${sent.length} files`}, checked against ${system}.`;
    $("checkNext").textContent = "";
    $("checkCopy").hidden = true;
  } else {
    $("checkTitle").textContent = findings.length === 1 ? "1 problem found" : `${findings.length} problems found`;
    $("checkSummary").textContent = `Checked against ${system}. Each line names the place and the fix.`;
    for (const f of findings) {
      const li = document.createElement("li");
      li.className = `check-item kind-${f.kind}`;
      const where = document.createElement("span");
      where.className = "check-where";
      where.textContent = `${f.file}${f.line ? `:${f.line}` : ""}`;
      const kind = document.createElement("span");
      kind.className = "check-kind";
      kind.textContent = KIND[f.kind] ?? f.kind;
      const message = document.createElement("p");
      message.textContent = f.message;
      li.append(kind, where, message);
      ul.append(li);
    }
    $("checkNext").textContent = "Fix these, or give the list to your AI agent, then check again.";
    const copy = $("checkCopy");
    copy.hidden = false;
    copy.textContent = "Copy the list";
    copy.onclick = async () => {
      const lines = findings.map((f) => `- ${f.file}${f.line ? `:${f.line}` : ""} (${KIND[f.kind] ?? f.kind}): ${f.message}`);
      const text = [`Tulpar found these problems against ${system}. Fix each one with the design system's own components and tokens:`, ...lines].join("
");
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = "Copied";
      } catch {
        copy.textContent = "Couldn't copy: select the list instead";
      }
    };
  }
  result.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  $("checkTitle").focus?.();
}

load().catch(() => {
  project.innerHTML = '<option value="">Couldn\'t load the design systems</option>';
  error.textContent = "Couldn't reach Tulpar. Reload the page to try again.";
});
