// Core side of the adapter protocol: start an adapter process (or connect to one on a sandbox machine) and call it.

import { spawn } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { PROTOCOL_VERSION, type AdapterManifest, type Methods, type MethodName, type Response } from "./protocol.ts";

/** Names of variables that hold credentials: API keys, tokens, secrets, passwords, access codes. */
const SECRET = /(SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|_KEY$|_PAT$|ACCESS_CODE|CREDENTIAL|STRIPE|OPENAI|DATABASE_URL)/i;

/** The environment with every credential removed. */
export function withoutSecrets(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET.test(k)));
}

export class AdapterError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** Where an adapter's messages go and come from: a local process's stdio, or a connection to a sandbox machine. */
interface Channel {
  input: Writable;
  output: Readable;
  /** Diagnostics, kept for the error when the adapter goes away. */
  errors?: Readable;
  /** Called once when the adapter is gone, with its exit code when it had one. */
  onGone: (fn: (code: number | null, why?: string) => void) => void;
  end: () => void;
}

/** A file sent to a sandbox machine before a call: its absolute path there (the same as here) and its bytes. */
export interface SentFile {
  path: string;
  base64: string;
}

/** What a sandbox machine is sent with a call: the folder of the call's entry (the generated component and its test). */
const SENT_LIMIT = 8 * 1024 * 1024;
export function filesFor(params: unknown): SentFile[] {
  const p = params as { root?: unknown; entry?: unknown };
  if (typeof p?.root !== "string" || typeof p.entry !== "string") return [];
  const folder = dirname(join(p.root, p.entry));
  const out: SentFile[] = [];
  let total = 0;
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (/^(node_modules|bin|obj|target|build|out|\.dart_tool)$/.test(name)) continue;
      const path = join(dir, name);
      const s = statSync(path);
      if (s.isDirectory()) {
        if (depth < 4) walk(path, depth + 1);
      } else if (s.isFile() && (total += s.size) <= SENT_LIMIT) {
        out.push({ path, base64: readFileSync(path).toString("base64") });
      }
    }
  };
  walk(folder, 0);
  return out;
}

export class AdapterHost {
  readonly #channel: Channel;
  readonly #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  #nextId = 1;
  #stderr = "";
  /** Set once the adapter is stopping or gone; later calls fail at once instead of hanging. */
  #closed?: AdapterError;
  #remote = false;
  manifest?: AdapterManifest;

  private constructor(channel: Channel) {
    this.#channel = channel;
    // The reader passes on its input's errors (a reset connection): they are told by onGone, never left unheard.
    createInterface({ input: channel.output })
      .on("line", (line) => this.#onLine(line))
      .on("error", () => {});
    channel.errors?.on("data", (chunk) => (this.#stderr = (this.#stderr + chunk).slice(-4000)));
    channel.onGone((code, why) => {
      const err = new AdapterError(-1, `Adapter exited (code ${code}). ${why ?? ""}${this.#stderr.trim()}`.trim());
      this.#closed ??= err;
      for (const p of this.#pending.values()) p.reject(err);
      this.#pending.clear();
    });
  }

  /** Start an adapter executable and perform the initialize handshake. */
  static async start(command: string, args: string[], cwd?: string): Promise<AdapterHost> {
    // Adapters build and run code the server did not write: they get the environment without its secrets, and
    // so does every tool they start (npm, Vite, dotnet, cargo, flutter), which inherit theirs.
    const proc = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: withoutSecrets(process.env) });
    return new AdapterHost({
      input: proc.stdin!,
      output: proc.stdout!,
      errors: proc.stderr!,
      onGone: (fn) => proc.on("exit", (code) => fn(code)),
      end: () => proc.stdin!.end(),
    }).#handshake();
  }

  /**
   * Connect to an adapter on a sandbox machine (deploy/adapter-runner.ts), which holds no secrets and no data, so the
   * code an adapter builds and runs never runs beside them. The first line names the adapter; then come the messages a
   * local adapter gets, each call preceded by the files it needs (the folder of its entry), which the machine writes
   * at the same paths before it reads the call.
   */
  static async connect(address: string, adapter: string, tries = 4): Promise<AdapterHost> {
    // A sandbox machine that is still starting (or just finishing its last check) can drop a connection before it
    // answers: nothing has run yet then, so the connection is made again.
    for (let attempt = 1; ; attempt++) {
      try {
        return await AdapterHost.#connectOnce(address, adapter);
      } catch (err) {
        if (attempt >= tries) throw err;
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }

  static async #connectOnce(address: string, adapter: string): Promise<AdapterHost> {
    const url = new URL(address);
    const socket = connect({ host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port) });
    // Errors are told by the handlers below (and as a closed connection); an unheard one must not end the process.
    socket.on("error", () => {});
    try {
      await new Promise<void>((done, failed) => {
        socket.once("connect", done);
        socket.once("error", failed);
      });
    } catch (err) {
      throw new AdapterError(-1, `The sandbox (${url.host}) could not be reached: ${(err as Error).message}`);
    }
    socket.setNoDelay(true);
    socket.write(JSON.stringify({ adapter }) + "\n");
    let gone = false;
    const host = new AdapterHost({
      input: socket,
      output: socket,
      onGone: (fn) => {
        const once = (why: string) => {
          if (gone) return;
          gone = true;
          fn(null, why);
        };
        socket.on("close", () => once("The sandbox closed the connection. "));
        socket.on("error", (e) => once(`The sandbox connection failed: ${e.message}. `));
      },
      end: () => socket.end(),
    });
    host.#remote = true;
    return host.#handshake();
  }

  /** Whether the adapter runs on a sandbox machine. */
  get remote(): boolean {
    return this.#remote;
  }

  async #handshake(): Promise<this> {
    this.manifest = await this.call("initialize", { protocolVersion: PROTOCOL_VERSION });
    if (this.manifest.protocolVersion !== PROTOCOL_VERSION) {
      await this.stop();
      throw new AdapterError(-1, `Adapter ${this.manifest.id} speaks protocol ${this.manifest.protocolVersion}, core speaks ${PROTOCOL_VERSION}.`);
    }
    return this;
  }

  call<M extends MethodName>(method: M, params: Methods[M]["params"]): Promise<Methods[M]["result"]> {
    if (this.#closed) return Promise.reject(this.#closed);
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      if (this.#remote) {
        const files = filesFor(params);
        if (files.length) this.#channel.input.write(JSON.stringify({ tulparFiles: files }) + "\n");
      }
      this.#channel.input.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  async stop(): Promise<void> {
    if (this.#closed) return;
    try {
      await this.call("shutdown", {});
    } finally {
      this.#closed ??= new AdapterError(-1, "Adapter was stopped.");
      this.#channel.end();
    }
  }

  #onLine(line: string): void {
    if (!line.trim()) return;
    let msg: Response;
    try {
      msg = JSON.parse(line);
    } catch {
      this.#stderr += `\n[non-JSON on stdout] ${line.slice(0, 200)}`;
      return;
    }
    const pending = this.#pending.get(msg.id);
    if (!pending) return;
    this.#pending.delete(msg.id);
    if (msg.error) pending.reject(new AdapterError(msg.error.code, msg.error.message));
    else pending.resolve(msg.result);
  }
}
