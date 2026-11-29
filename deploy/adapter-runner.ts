// The sandbox machine for every build, render and test (deploy/start-sandbox.sh starts it): the same image as the
// server, but with no secrets, no data volume and no way out to the internet. The server connects to it for each
// check (core AdapterHost.connect): the first line names an adapter, which is started here; every later line is
// passed to it, except { tulparFiles }, the files the next call needs, written first at the same paths the server
// has them. When the server hangs up, the process exits, and Fly starts the next check from a clean image.
//
//   node deploy/adapter-runner.ts        serves on PORT (default 8090); TULPAR_RUNNER_LOCAL=1: many checks, no exit

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { dirname, resolve, sep } from "node:path";
import { createInterface } from "node:readline";

const repo = resolve(import.meta.dirname, "..");
const examples = resolve(repo, "examples");
const local = process.env.TULPAR_RUNNER_LOCAL === "1";
const ADAPTERS = new Set(["react", "vue", "angular", "svelte", "web-components", "flutter", "blazor", "leptos", "compose", "vaadin"]);

/** Where a sent file may be written: inside a built-in project, never its manifests or anything outside it. */
export function writable(path: string): boolean {
  const p = resolve(path);
  if (!p.startsWith(examples + sep)) return false;
  const rest = p.slice(examples.length + 1).split(sep);
  if (rest.length < 3) return false;
  return !rest.includes("node_modules") && !rest.includes("..");
}

let busy = 0;

function session(socket: Socket): void {
  busy++;
  socket.setNoDelay(true);
  const lines = createInterface({ input: socket });
  let adapter: ReturnType<typeof spawn> | undefined;
  const done = () => {
    adapter?.kill("SIGKILL");
    busy--;
    // One check per machine start: a machine that has built someone's code builds nothing else.
    if (!local) setTimeout(() => process.exit(0), 100);
  };
  socket.on("close", done);
  socket.on("error", () => socket.destroy());
  lines.on("line", (line) => {
    if (!adapter) {
      let id = "";
      try {
        id = String((JSON.parse(line) as { adapter?: unknown }).adapter ?? "");
      } catch {
        /* not JSON */
      }
      if (!ADAPTERS.has(id)) return socket.destroy();
      adapter = spawn(process.execPath, [resolve(repo, "adapters", id, "src/main.ts")], { cwd: repo, stdio: ["pipe", "pipe", "inherit"] });
      adapter.stdout!.pipe(socket);
      adapter.on("exit", () => socket.end());
      return;
    }
    if (line.startsWith('{"tulparFiles"')) {
      try {
        const { tulparFiles } = JSON.parse(line) as { tulparFiles: { path: string; base64: string }[] };
        for (const f of tulparFiles) {
          if (!writable(f.path)) continue;
          mkdirSync(dirname(f.path), { recursive: true });
          writeFileSync(f.path, Buffer.from(f.base64, "base64"));
        }
      } catch {
        /* a broken file list: the call that needed it fails on its own */
      }
      return;
    }
    adapter.stdin!.write(line + "\n");
  });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const port = Number(process.env.PORT ?? 8090);
  createServer((socket) => {
    // One check at a time; Fly sends the next one to another machine, or waits.
    if (busy && !local) return socket.destroy();
    session(socket);
  }).listen(port, "::", () => console.log(`Adapter sandbox ready on ${port}`));
}
