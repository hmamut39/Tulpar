# Tulpar for Figma

Select a frame in Figma, press **Generate component**, and get it as code in your design system, built, rendered and checked by tulparsi.com. Then ask for changes in words.

The plugin sends the selected frame to tulparsi.com: its picture (exported by Figma at 2×, or 1× for very large frames) and its JSON data (layers, text, styles and the components it uses), with the component name, the chosen design system, language and styling, and any change requests typed in the panel. Nothing stays on disk after the run; the frame and the results are kept in memory for up to an hour, so changes can be asked for, then deleted. It needs no Figma token. Generations count toward the Tulpar account's free trial or Pro plan.

## Files

- `manifest.json`: the plugin's identity. It may reach `https://tulparsi.com` only (and `http://localhost:4173` while developing).
- `code.js`: runs inside Figma. It reads the selection, exports the picture and keeps the key in Figma's storage on that computer.
- `ui.html`: the panel. It talks to tulparsi.com with the key (`Authorization: Bearer tlp_…`).
- `test/plugin.test.ts`: runs `code.js` against a stand-in for Figma's API.

## Try it in Figma (desktop app)

1. In Figma: **Plugins → Development → Import plugin from manifest…**, and pick `figma-plugin/manifest.json`.
2. Run **Plugins → Development → Tulpar**.
3. Press **Get a key on tulparsi.com**, sign in with GitHub, press **Connect Figma**, copy the key, and paste it into the plugin.
4. Select a frame and press **Generate component**.

## Publish it to the Figma Community

1. In the Figma desktop app: **Plugins → Development → New plugin…**. Choose **Figma design + Dev Mode**, name it **Tulpar**, and save it anywhere. Figma shows a new manifest with an `"id"`.
2. Copy that `"id"` into `figma-plugin/manifest.json` and commit it (done: 1694082041361272922).
3. Import `figma-plugin/manifest.json` (as above), then **Plugins → Development → Manage plugins in development → Tulpar → Publish**.
4. For the listing:
   - **Tagline:** Figma frames to verified code in your design system.
   - **Description:** Select a frame and Tulpar writes it as a component in your team's design system: React, Vue, Angular, Svelte, Web Components, Flutter, Blazor (C#), Leptos (Rust), Jetpack Compose (Kotlin) or Vaadin (Java), with Carbon, MUI, Chakra, Radix, shadcn/ui, PrimeNG, Element Plus, Shoelace, Material 3, MudBlazor, Fluent UI, Thaw or Aura. Before you see the code, Tulpar builds it, renders it and checks it against your frame: components, tokens, layout, text, pixels, tests, interaction states, accessibility and safety. You can then ask for changes to that component in words, and they are checked again.

     **Requires a Tulpar account** (sign in with GitHub at tulparsi.com). The plugin is free to install and includes a free trial with no card; after that, generations need Tulpar Pro, billed by Tulpar at tulparsi.com/pricing, not by Figma. Setup: press "Get a key on tulparsi.com", copy the key and paste it into the plugin. Privacy: tulparsi.com/privacy
   - **Network access:** tulparsi.com only. The plugin sends it the selected frame's picture (PNG) and its JSON data (layers, text, styles and the components it uses), the component name and chosen design system, language and styling, and any change requests the user types; each request carries the user's Tulpar account key. tulparsi.com generates the component, verifies it and returns the code. Nothing stays on disk after the run; the frame and the results are kept in memory for up to an hour, so changes can be asked for, then deleted.
   - **Icon:** `figma-plugin/icon-128.png`.
   - **Cover:** `figma-plugin/cover-1920x1080.png` (made from `cover.html` with `node figma-plugin/render-cover.mjs`).
   - **Support contact:** the support email on tulparsi.com/about.
   - **Data security disclosure** (Figma's form): fill it in to match the network access text above.

Figma reviews new plugins, which usually takes a few days.
