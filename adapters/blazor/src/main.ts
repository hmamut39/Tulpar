#!/usr/bin/env node
// Tulpar adapter for Blazor (C#). Speaks the adapter protocol on stdio; uses the .NET SDK as a tool.

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { PROTOCOL_VERSION, serve, type ProjectParams, type TestRunResult } from "@tulpar/core";
import { closeBrowser, closeProbeBrowser, mergeTokens, probeTokens, readTokens, serving, tokenPrefix, type RenderConfig, type TokenConfig } from "@tulpar/web-kit";
import { build, type HarnessConfig } from "./build.ts";
import { indexComponents } from "./components.ts";
import { dotnetBin } from "./sdk.ts";
import { analyze, blazorHooks, render } from "./verify.ts";
import { sourcesBeside } from "./tests.ts";

interface Config {
  /** The NuGet packages that are the design system, e.g. ["MudBlazor"]. */
  packages?: string[];
  tokens?: TokenConfig;
  render?: RenderConfig;
  harness?: HarnessConfig;
  /** CSS selectors of component roots, for controls that pass data-figma-id to an inner element. */
  roots?: string[];
  /** Extra rules for the model, in the design system's own terms. */
  rules?: string[];
  /** One line of the design system's markup, shown to the model, e.g. <MudButton Variant="Variant.Filled">Save</MudButton>. */
  example?: string;
  /**
   * Whether the .NET runner can run this project's bUnit tests: it holds one design system's packages (MudBlazor's,
   * deploy/dotnet-runner.ts). False for another, whose tests are then not checked rather than failed for want of its package.
   */
  runnerTests?: boolean;
}

const config = (p: ProjectParams) => p.config as Config;
const prefix = (p: ProjectParams) => tokenPrefix(config(p).tokens);
const sdkFound = !!dotnetBin();
const notInstalled = "the .NET SDK is not installed (set TULPAR_DOTNET_ROOT)";

serve({
  initialize: () => ({
    id: "blazor",
    protocolVersion: PROTOCOL_VERSION,
    detects: ["*.csproj:Microsoft.AspNetCore.Components"],
    capabilities: {
      index: sdkFound,
      tokens: sdkFound,
      links: false,
      emit: false,
      build: sdkFound,
      render: sdkFound ? { supported: true, hostOS: ["linux", "windows", "macos"] } : { supported: false, hostOS: [], reason: notInstalled },
      runtimeStyleProvenance: true,
      staticProvenance: true,
      // bUnit, the usual test library, runs the component on the host; generated code runs only in the sandbox.
      // On the .NET runner: bUnit runs the component in .NET's memory, so never here.
      tests: !!process.env.TULPAR_DOTNET_RUNNER,
      forceStates: sdkFound ? ["hover", "pressed", "focus"] : [],
      themes: false,
    },
  }),

  index: (params) => indexComponents(params.root, config(params).packages ?? []),

  // The theme's variables, as the design system writes them when it starts: read from an empty page.
  tokens: async (params) => {
    const c = config(params);
    if (!c.tokens) return { adapter: "blazor", modes: [], tokens: [], gaps: ['No "tokens" configured.'] };
    const set = readTokens(params.root, c.tokens, [], "blazor");
    if (!c.tokens.runtime) return set;
    const dir = join(params.root, ".tulpar", "probe");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Probe.razor"), "<div></div>\n");
    const built = await build({ ...params, entry: ".tulpar/probe/Probe.razor", frame: { width: 200, height: 200 } }, c.harness ?? {});
    if (!built.ok) return { ...set, gaps: [...set.gaps, `Theme tokens not read: the probe page did not build (${built.log.split("\n")[0]})`] };
    return mergeTokens(set, await serving(built.artifact as string, (url) => probeTokens(url, c.render ?? {}, blazorHooks(), c.tokens!.runtime!)));
  },

  build: (params) => build(params, config(params).harness ?? {}),

  render: (params) => render(params, config(params).render ?? {}, prefix(params), config(params).roots),

  analyze: (params) => analyze(params.root, params.entry, prefix(params)),

  // The component and its test go to the .NET runner, which runs them and says how each test ended.
  test: async (params) => {
    const runner = process.env.TULPAR_DOTNET_RUNNER;
    if (!runner) return { status: "unsupported", reason: "no .NET runner is configured (TULPAR_DOTNET_RUNNER)" };
    if (config(params).runnerTests === false) return { status: "unsupported", reason: `the .NET runner does not have ${config(params).packages?.[0] ?? "this design system"} yet` };
    const file = join(params.root, params.entry);
    const sources = sourcesBeside(dirname(file), basename(file));
    try {
      const res = await fetch(`${runner}/test`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: basename(params.root), sources }), signal: AbortSignal.timeout(420_000) });
      return (await res.json()) as TestRunResult;
    } catch (err) {
      return { status: "failed", reason: `The .NET runner did not answer: ${(err as Error).message}` };
    }
  },

  conventions: (params) => {
    const c = config(params);
    const pkg = c.packages?.[0] ?? "the design system";
    const p = prefix(params);
    const token = p ? `var(--${p}-…, <its value>)` : "var(--token-name, <its value>)";
    return {
      language: "C# (Razor)",
      framework: `Blazor with ${pkg}`,
      files: [
        { path: "{name}.razor", role: "component", description: "The component, with no required parameters; it renders the whole design. Any logic goes in an @code block in this file." },
        { path: "{name}.razor.css", role: "styles", description: "Scoped styles for the component's own layout (design-system components style themselves)." },
        ...(process.env.TULPAR_DOTNET_RUNNER && c.runnerTests !== false ? [{ path: "{name}Test.cs", role: "test" as const, description: `Its tests (bUnit with xUnit): public class {name}Test : BunitContext, whose constructor sets up the design system's services (${[...(c.harness?.services ?? []).map((s) => s.replace(/^builder\./, "")), "JSInterop.Mode = JSRuntimeMode.Loose;"].join(" ")}); each [Fact] renders it with Render<{name}>(), finds elements with cut.Find("[data-figma-id='…']"), clicks with .Click(), and asserts with Assert.Equal on TextContent.Trim().` }] : []),
      ],
      entry: "{name}.razor",
      rules: [
        `Use ${pkg}'s components by their Razor tags; the namespaces are already imported, so write no @using for them. A generic component must be told its type (T="string"), as its markup shows.`,
        `Put data-figma-id="<id>" on the root element and on every element or component that renders a Figma instance or text layer: ${pkg}'s components pass it through to their root element.`,
        `Colours, type and spacing come from the theme, through the components' own parameters or a stylesheet token written with its value as the fallback: ${token}. No hex, rgb or px literals in {name}.razor.css or in style attributes.`,
        `{name}.razor.css is scoped to this file's plain HTML elements: to reach inside a design-system component's markup, use ::deep from a plain parent element. Never override a design-system component's look with it; set its parameters.`,
        `Bind inputs with @bind-Value (and @bind-Checked or the parameter the component's API lists) to fields in @code, so the component stays interactive.`,
        `A Razor attribute value that is C# is written with @ where the API takes an expression (@bind-Value="email"); enums are written Enum.Value, as the component's API names them.`,
        ...(c.rules ?? []),
      ],
      importExample: c.example ?? `<${pkg.split(".").at(-1)}Button>Save</${pkg.split(".").at(-1)}Button>`,
    };
  },

  links: () => ({ adapter: "blazor", links: [], gaps: ["Blazor has no Code Connect files to read yet."] }),

  shutdown: async () => {
    await closeProbeBrowser();
    await closeBrowser();
    return null;
  },
});
