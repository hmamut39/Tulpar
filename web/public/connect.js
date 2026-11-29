// Connecting the VS Code extension: the signed-in visitor asks for a token for the extension, and
// the browser hands it to VS Code through its own link scheme (vscode://<extension>/auth). The
// extension sent a random state and accepts the token only with that state back.
import { initAccount, showNotice } from "./account.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// Editors that run VS Code extensions, each with its own link scheme.
const SCHEMES = { vscode: "VS Code", "vscode-insiders": "VS Code Insiders", cursor: "Cursor", windsurf: "Windsurf", vscodium: "VSCodium" };
const scheme = Object.hasOwn(SCHEMES, params.get("scheme") ?? "") ? params.get("scheme") : "vscode";
const ext = /^[a-z0-9-]+\.tulpar$/.test(params.get("ext") ?? "") ? params.get("ext") : null;
const state = /^[a-f0-9]{32,64}$/.test(params.get("state") ?? "") ? params.get("state") : null;
// The Figma plugin has no link scheme to hand a key back through: the key is shown here to copy. So for an AI agent
// (Claude Code's plugin, any MCP client): ?app=mcp, or this page opened on its own, not from VS Code.
const fromEditor = !!ext && !!state;
const figma = params.get("app") === "figma";
const agent = !figma && (params.get("app") === "mcp" || !fromEditor);
const copied = figma || agent;
const editor = figma ? "Figma" : agent ? "your AI agent" : SCHEMES[scheme];
if (agent) {
  document.title = "Connect your AI agent · Tulpar";
  document.querySelector(".connect .eyebrow").textContent = "AI agents";
  document.querySelector(".connect h1").textContent = "Connect Claude Code, Cursor or any MCP client";
  $("connectIntro").textContent = "Your agent checks and generates components with your Tulpar account: checks are free, generations use your free trial or Pro plan. Set the key as TULPAR_KEY where your agent runs (the Claude Code plugin reads it), or send it as Authorization: Bearer <key> to https://tulparsi.com/mcp. Opening this from VS Code? Use \"Tulpar: Sign in\" there instead.";
  document.querySelector(".connect-note").firstChild.textContent = "The key acts for your account in your agent. Making a new key replaces the old one. To disconnect every app, use ";
}
if (figma) {
  document.title = "Connect Figma · Tulpar";
  document.querySelector(".connect .eyebrow").textContent = "Figma";
  document.querySelector(".connect h1").textContent = "Connect the Tulpar plugin for Figma";
  $("connectIntro").textContent = "The plugin will generate components with your Tulpar account: your free trial or your Pro plan, the same as this site.";
  document.querySelector(".connect-note").firstChild.textContent = "The key acts for your account in the plugin. Making a new key replaces the old one. To disconnect every app, use ";
}

const config = await (await fetch("/api/config")).json();
await initAccount(config);
$("connectGo").textContent = `Connect ${editor}`;

if (!config.signIn) {
  $("connectStatus").textContent = "Sign-in is not available on this server.";
} else {
  const me = await (await fetch("/api/me")).json();
  if (!me.signedIn) {
    $("connectStatus").textContent = `Sign in to connect ${editor} to your account.`;
    $("connectSignIn").href = `/auth/github?next=${encodeURIComponent(location.pathname + location.search)}`;
    $("connectSignIn").hidden = false;
  } else {
    $("connectStatus").textContent = `Signed in as @${me.login}.`;
    $("connectGo").hidden = false;
  }
}

$("connectGo").addEventListener("click", async () => {
  $("connectGo").disabled = true;
  try {
    const res = await fetch("/api/tokens", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app: figma ? "figma" : agent ? "mcp" : "vscode" }) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || "Could not connect.");
    if (copied) {
      $("keyValue").value = body.token;
      $("connectKey").hidden = false;
      $("connectGo").hidden = true;
      $("connectStatus").textContent = "Your key is ready.";
      $("keyValue").select();
      return;
    }
    location.href = `${scheme}://${ext}/auth?token=${encodeURIComponent(body.token)}&state=${encodeURIComponent(state)}`;
    $("connectStatus").textContent = `Done. Your browser may ask to open ${editor}: allow it, then go back to ${editor}.`;
    $("connectGo").hidden = true;
  } catch (err) {
    showNotice(err.message);
    $("connectGo").disabled = false;
  }
});

$("keyCopy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("keyValue").value);
    $("keyCopy").textContent = "Copied";
  } catch {
    $("keyValue").select();
    $("keyCopy").textContent = "Press Ctrl+C";
  }
});

$("connectRevoke").addEventListener("click", async () => {
  const res = await fetch("/api/tokens/revoke", { method: "POST" });
  const body = await res.json().catch(() => ({}));
  showNotice(res.ok ? `Signed out of ${body.revoked || 0} app(s).` : body.error || "Sign in first.");
});
