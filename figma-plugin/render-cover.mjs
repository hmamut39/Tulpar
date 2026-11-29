// Renders figma-plugin/cover.html to cover-1920x1080.png, the size Figma Community asks for.
// Run from the repository root: node figma-plugin/render-cover.mjs
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const dir = import.meta.dirname;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.goto(pathToFileURL(join(dir, "cover.html")).href, { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: join(dir, "cover-1920x1080.png") });
await browser.close();
console.log("wrote figma-plugin/cover-1920x1080.png");
