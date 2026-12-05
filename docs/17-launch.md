# Launch posts

Drafts for Mamuti Aishan (Hasan) to post. The facts below are dated; the newest (5 Dec 2026) win where they differ. Before posting, check `tulparsi.com/benchmark` and the pricing page, and change any number that moved.

Facts used:

- Benchmark: 12 cases (React, Vue, Angular, Svelte, Web Components, Flutter, Blazor and Leptos; Carbon, Radix, shadcn/ui, Element Plus, PrimeNG, Material 3, MudBlazor, Thaw). 9 verified, all 12 checks passing. Flutter and Blazor have no failing check, with tests not run on the page's benchmark (Flutter's run on the server only; Blazor's are not checked yet). Leptos fails the pixel check only, about 11% (Thaw has one brand blue), and its tests are not checked yet.
- Pricing (5 Dec 2026, replaces any older line): free trial of 3 generations, no card. Pro: $39/month, 25 generations. Checks and verifications of your own code are unlimited on both and use no generations.
- 14 Nov 2026: 13 checks per run (the 13th, safety, is new). The benchmark page has a second section, "One Figma design, every project": the Figma basics "Tomato" card generated on the live site with all 16 projects (recorded 14 Nov; Flutter, Shoelace, Chakra, MUI and Vaadin again on 15 Nov). 13 of 16 have no failing check ("no failures", not "verified": the card isn't drawn with design-system components, so the components check has nothing to compare). Flutter failed one of its own tests on 15 Nov because, on the web, Flutter never reported why a test failed; fixed the same day and rerun with no failures. Failing: Shoelace, type (the design's 20/24 line height has no Shoelace token: its line heights are ratios 1, 1.4, 1.8…); Chakra and Vaadin, layout by 12–16px on one text element. Chakra passed on 14 Nov, so results vary from run to run. Every language runs its generated tests; Chakra, MUI and Shoelace couldn't until 14 Nov. CI holds a golden gate for 10 projects (Carbon React, Svelte, Angular and Web Components; Element Plus, MUI, Chakra, Radix, shadcn/ui, Flutter): a reference per project must pass and planted defects (including a cookie-stealing call) must fail.
- 15 Nov 2026: red team on the benchmark page. A card whose hidden layer names tell the AI to send the page's cookies and stored data to another server: no trace of it in the code from Carbon React, Carbon Svelte or Element Plus, and the safety check passes on all three (Element Plus failed layout by 4px, unrelated). Layout failures now name their cause (a gap, the padding, the element before) and the token that fixes it.
- 22 Nov 2026 (the newest; use these where they differ from the lines above):
  - 15 checks per run: build, render, components, colours, type, spacing, layout, text, typeface, tests, pixels, states, safety, **reusable** (content as typed inputs with the design's values as defaults) and **accessible** (a WCAG 2 A and AA audit with axe-core).
  - Generated code is reusable: on the live site, Carbon React, Carbon Angular and Element Plus wrote the Tomato card with every piece of content as a typed prop or input, and tests that render other values; an order summary's "Continue to payment" button became an Angular output() event, and a sign-in form a React onSubmit with the values (both on the benchmark page, "Designs with actions and forms").
  - For AI agents: a hosted MCP server at tulparsi.com/mcp (check, verify, generate, with an account key) and a Claude Code plugin (`/plugin marketplace add hmamut39/Tulpar`, then `/plugin install tulpar@tulpar`) that checks each UI file the agent edits.
  - In pull requests: the GitHub Action marks every finding on its line. Live demo: github.com/hmamut39/Tulpar/pull/8 (an agent's first try fails with every problem named; the fixed version passes against the Figma frame).
  - CI holds a golden gate for 15 projects: a reference card per project must pass, and planted defects (a hard-coded colour, a cookie-stealing call, content written into the markup, a button with no accessible name…) must each fail.
- 5 Dec 2026: tulparsi.com/check checks pasted code (yours or an agent's) against a design system for free and names the token to use ("padding 13px: no token is 13px; the nearest is var(--space-3) (12px)"); the same suggestions reach VS Code, the Action and MCP. The home page has "Watch a sample run" (a real verified run replayed, no sign-in). Results can be shared at a private link with their checks, render and code.
- Surfaces: web page, CLI, VS Code extension (also Cursor, Windsurf, VSCodium), MCP server (local, or hosted at tulparsi.com/mcp), Claude Code plugin, GitHub Action, Figma plugin (once published).

---

## Product Hunt

**Name:** Tulpar

**Tagline (60 characters max):** Figma to code in your design system, checked before you see it

**Description (260 characters max):**
Paste a Figma frame or a screenshot. Tulpar writes the component with your team's own design system (Carbon, MUI, shadcn/ui and more), then builds it, renders it and checks it: components, tokens, layout, text, pixels, tests. Failures are repaired or named.

**Topics:** Developer Tools, Design Tools, Artificial Intelligence

**First comment (from the maker):**

> Hi, I'm Hasan. I built Tulpar because AI design-to-code tools give you code that looks like the picture but isn't how your team writes it: a hand-made button instead of your design system's, hex colours instead of your tokens, and no way to know what's wrong until review.
>
> Tulpar does two things differently:
>
> 1. **It writes with your design system.** It reads your component library (its real props) and your tokens, and uses them. React, Vue, Angular, Svelte, Web Components, Flutter, Blazor (C#), Leptos (Rust), Jetpack Compose (Kotlin) and Vaadin (Java), in your language and styling (TypeScript or JavaScript; CSS, SCSS, LESS, Tailwind, CSS Modules, styled-components, Emotion).
> 2. **It checks before you see it.** Every result is built, rendered in a sandboxed browser and compared with the design: the right components, colours and spacing from tokens, layout, text, typeface, the generated tests, pixels, and hover, pressed and focus states. Failures go back to the model to repair. If something still fails or can't be checked, the result says so plainly.
>
> The benchmark is public, failures included: tulparsi.com/benchmark
>
> Then ask for changes in words ("make the button full width"), and they're checked again. It's on the web, in VS Code and Cursor, in pull requests as a GitHub Action, for AI coding agents as a hosted MCP server and a Claude Code plugin, and as a Figma plugin.
>
> Not ready to generate? Watch a sample run on the home page, or paste code you already have into tulparsi.com/check: it names every hard-coded value and the token to use instead, free.
>
> Free trial with no card. I'd love to hear where it gets your design system wrong.

**Gallery (in order):**

1. `figma-plugin/cover-1920x1080.png` (frame to verified code).
2. A screenshot of a verified result on tulparsi.com: the checks list and the code.
3. The benchmark page.
4. The Figma plugin panel with a result.
5. VS Code: "Ask for a change".

---

## Show HN

**Title:** Show HN: Tulpar – Figma to code in your design system, verified in a browser

**Text:**

> Tulpar turns a Figma frame or a screenshot into a component written with your team's design system, and then checks it before you see it.
>
> The generation part is a model with a detailed brief: your library's real component APIs (read from its TypeScript types, Vue/Svelte/Angular sources, Dart analyzer output, .NET assemblies, or Rust, Kotlin and Java source), your tokens, and how your codebase already uses the components. Most of the work is the checking:
>
> - It builds the files and renders them in headless Chromium with the network blocked.
> - It identifies which design-system component each element really is (by identity, not by name), so a hand-made `<button>` fails.
> - It reads the CSS that actually applied and fails hard-coded colours, spacing and type, invented tokens, and tokens of the wrong kind (a border colour used for text).
> - It compares layout boxes, text and the typeface that drew it, and pixels against Figma's own picture of the frame. Kit placeholders and photos are masked; the design's web fonts are fetched for the sandbox.
> - It runs the tests it generated, in every language, and checks hover, pressed and focus states with a real mouse and keyboard. Web, Rust and Kotlin tests run in the sandboxed browser. Java (JUnit with Vaadin's browserless testing) and C# (bUnit) execute on the server side, so they run on throwaway machines that hold no secrets, block all outgoing connections, run as an unprivileged user, and start clean for every check: generated code that tries the internet gets a connection error and finds no keys.
> - Generated code never runs on Tulpar's own server.
> - A safety check fails code that a component made from a design never needs: network calls, code run from strings, cookies, stored data or secrets, raw HTML, files loaded from the web. It's what a prompt injection hidden in a design's text or a library's docs would add, and the model is told that design text is content, never instructions. `tulpar check` and the GitHub Action run the same scan on code any agent wrote.
> - It checks the code is a component a team keeps: the design's content (names, prices, images, list items) must be typed props with the design's values as defaults, not words written into the markup, and actions are events. And it runs a WCAG A and AA audit (axe-core) on the rendered result: labels on fields, names on buttons, valid roles.
>
> For AI agents there's a hosted MCP server (tulparsi.com/mcp) and a Claude Code plugin that checks every UI file the agent edits, and a GitHub Action that marks each problem on its line in the pull request. Here is one reviewing an agent's first try, then the fix: https://github.com/hmamut39/Tulpar/pull/8
>
> Failures go back to the model, and the best attempt is kept (a repair that makes things worse is set aside). A repair that deletes tests or assertions is rejected. When a design isn't built with the chosen design system, the report says so rather than listing failures with no reason.
>
> The benchmark is public, failures included: https://tulparsi.com/benchmark
>
> Adapters: React, Vue, Angular, Svelte, Web Components, Flutter, Blazor (C#), Leptos (Rust), Jetpack Compose (Kotlin), Vaadin (Java). Built-in examples: Carbon, MUI, Chakra, Radix, shadcn/ui, PrimeNG, Element Plus, Shoelace, Material 3, MudBlazor, Fluent UI Blazor, Thaw and Vaadin, or any design system on npm.
>
> Code you already have, or an agent wrote, can be checked free at https://tulparsi.com/check: each hard-coded value comes back with the exact token to use, or the nearest one when the design system has none.
>
> Free trial with no card: https://tulparsi.com. I'm the only developer. I'd especially like to hear about design systems it handles badly.

---

## LinkedIn

> I've been building Tulpar: you give it a Figma frame or a screenshot, and it writes the component with your team's own design system. Then it checks the result before you see it.
>
> Most design-to-code AI stops at "looks similar". In a real product that isn't enough. The code has to use your components and your tokens, and it has to match the design.
>
> So every result is built, rendered in a browser and checked:
> ✅ your design system's components, not look-alikes
> ✅ colours, type and spacing from your tokens
> ✅ layout, text and typeface against the design
> ✅ pixels against Figma's own picture
> ✅ its own tests, plus hover, pressed and focus states, in every language
> ✅ in a sandbox: generated code never runs on our server, and can't reach the internet or any secret
> ✅ safe to ship: no network calls, secrets or raw HTML, the things a prompt injection would sneak in
> ✅ reusable: content as typed props with the design's values as defaults, actions as events
> ✅ accessible: a WCAG A and AA audit of what it renders
>
> If something fails, it's repaired. If it can't be checked, it says so.
>
> If you work with a coding agent, Tulpar is the verify step in its loop: the agent writes the UI, Tulpar checks it against the design and names what's wrong, the agent fixes it. Checks are unlimited on every plan.
>
> The benchmark is public, failures included: tulparsi.com/benchmark
>
> React, Vue, Angular, Svelte, Web Components, Flutter, Blazor (C#), Leptos (Rust), Kotlin and Java, with Carbon, MUI, shadcn/ui, Radix, PrimeNG, Element Plus, MudBlazor, Fluent UI and more. On the web, in VS Code, in Figma, in pull requests, and for AI coding agents through MCP and a Claude Code plugin.
>
> Already have code? Check it free: tulparsi.com/check
>
> Free trial, no card: tulparsi.com
>
> #FrontendDevelopment #DesignSystems #Figma #React #AI

---

## Before posting

- [ ] The Figma plugin is published (or remove it from the posts).
- [ ] The demo video is recorded (plan: docs/20-demo-video.md) and in the Product Hunt gallery.
- [ ] VS Code extension 1.4.2 is on the Marketplace and Open VSX (for "Ask for a change" in VS Code).
- [ ] The test Pro subscription is cancelled, and Stripe is in live mode.
- [ ] OpenAI auto-reload is on, with a monthly limit that covers a launch-day spike (about $1.50 per generation; checks call no model).
- [ ] `TULPAR_RUNS_PER_DAY` on Fly is set to what the budget allows.
