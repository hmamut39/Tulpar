// A project: a directory with a tulpar.json, and the adapter it names.

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AdapterHost, type Conventions, type ProjectParams } from "@tulpar/core";

export interface Project {
  root: string;
  config: { adapter: string; figma?: { fileKey?: string }; [section: string]: unknown };
  params: ProjectParams;
}

export async function loadProject(dir: string): Promise<Project> {
  const root = resolve(dir);
  const config = JSON.parse(await readFile(join(root, "tulpar.json"), "utf8"));
  return { root, config, params: { root, config: (config[config.adapter] as Record<string, unknown>) ?? {} } };
}

/** Adapters that only hand code to their own private machines, and so run here even when a sandbox is set. */
const CLIENT_ONLY = new Set(["compose", "vaadin"]);

/**
 * Start the project's adapter. Adapters are separate programs; the core only talks to them over stdio, or, where
 * TULPAR_ADAPTER_RUNNER names a sandbox machine (the server), over a connection to it: the code an adapter builds
 * and runs then never runs on the machine that holds the keys and the accounts. The sandbox has the built-in
 * projects only (it is the same image); a design system added from npm lives on the server's volume, so it is not
 * offered there until it can be sent along.
 */
export function startAdapter(project: Project): Promise<AdapterHost> {
  const runner = process.env.TULPAR_ADAPTER_RUNNER;
  // Compose's and Vaadin's adapters build and run nothing themselves: they read the source and hand it to their own
  // private machines (the Compose builder, the Java runner), which already hold no secrets and block every way out.
  // They stay here; every adapter that builds or runs code on its own machine goes to the sandbox.
  if (runner && !CLIENT_ONLY.has(project.config.adapter)) {
    if (!project.root.startsWith(resolve(import.meta.dirname, "../../examples"))) {
      return Promise.reject(new Error("Design systems added from npm are paused while every build moves to a sandbox machine."));
    }
    return AdapterHost.connect(runner, project.config.adapter);
  }
  const main = resolve(import.meta.dirname, "../../adapters", project.config.adapter, "src/main.ts");
  return AdapterHost.start(process.execPath, [main]);
}

export async function withAdapter<T>(project: Project, fn: (host: AdapterHost) => Promise<T>): Promise<T> {
  const host = await startAdapter(project);
  try {
    return await fn(host);
  } finally {
    await host.stop();
  }
}

/**
 * The project's own rules (its tulpar.json section's "rules", in the design system's terms) join the adapter's,
 * whether or not the adapter passes them on: every framework's team can teach the model what it needs.
 */
export function withProjectRules(project: Project, conventions: Conventions): Conventions {
  const own = Array.isArray(project.params.config.rules) ? (project.params.config.rules as unknown[]).filter((r): r is string => typeof r === "string") : [];
  const missing = own.filter((r) => !conventions.rules.includes(r));
  return missing.length ? { ...conventions, rules: [...conventions.rules, ...missing] } : conventions;
}
