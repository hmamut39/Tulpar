# Demo video

A plan for Hasan to record: about 90 seconds, for the launch (Product Hunt gallery, LinkedIn, X, YouTube) and the
home page. Every shot is of the real product; nothing is mocked. The script below is the voice-over. Read it, or
show it as captions if you'd rather not speak (most people watch with the sound off, so captions go on either way).

## Before recording

- **Screen:** 1920×1080, browser at 100% zoom, light mode, bookmarks bar hidden, other tabs closed. Notifications
  off (Windows: Focus assist on).
- **Recorder:** OBS Studio (free) or the Windows Snipping Tool's video mode. 30 fps is enough.
- **Account:** signed in on tulparsi.com, with at least 2 generations left. The recording uses 2 generations
  (one generation and one change), about $3 of OpenAI cost.
- **Input:** the sign-in screenshot, `eval/fixtures/signin.png`, copied to the Desktop. It is the same input as the
  home page's sample, so the result is known to verify with Carbon React.
- **Clean up afterwards:** if you press Share in shot 6, press "Stop sharing" on that page once the video is done.
- **Takes:** record each shot as its own clip. A generation takes several minutes: record its start and its end,
  and cut the waiting (keep a second of the progress list moving, then jump; the caption says "sped up").

## Shots

| # | Time | On screen | Voice-over / caption |
|---|------|-----------|----------------------|
| 1 | 0:00–0:06 | The sign-in screenshot, full screen. | "Your designer sends this. Your team builds with IBM Carbon." |
| 2 | 0:06–0:16 | tulparsi.com. Drop the screenshot on the form, choose **React · @carbon/react**, name it `SignInCard`, press **Generate**. | "Drop it into Tulpar and pick your design system." |
| 3 | 0:16–0:28 | The progress list: Read → Write → Build, render, test and check. If it shows "checks failed — repairing", keep that moment. Caption: *sped up*. | "Tulpar writes it with Carbon's own components and tokens, then builds it, renders it in a sandbox, runs its tests and checks it against the design. When a check fails, it repairs it." |
| 4 | 0:28–0:42 | The result: the green **Verified** banner, scroll the 15 checks slowly, then the **Preview** tab, then the **Code** tab (pause on the `@carbon/react` import and a `var(--cds-…)` token in the CSS). | "Fifteen checks, before you see it: real components, not look-alikes; colours, type and spacing from tokens; layout, text and pixels against the design; safe, reusable and accessible." |
| 5 | 0:42–0:54 | Under the result, **Ask for a change**: type `make the button full width`, press **Change it**, cut to the new result, Verified again. | "Ask for a change in plain words. It's checked again." |
| 6 | 0:54–1:02 | Press **Share**, then **Copy link**. Open the link in a new tab: the shared page. | "Share it with your team: one link, the checks and the code." |
| 7 | 1:02–1:16 | tulparsi.com/check. Paste a component an AI agent wrote, with a hard-coded colour and padding (the snippet below). Press **Check**: the findings name the token to use. Press **Copy the list**. | "Already have code? Yours or your AI agent's: Tulpar checks it against your design system, names the token to use, and it's free." |
| 8 | 1:16–1:24 | Quick cuts, two seconds each: the Install page cards (VS Code, Claude Code, GitHub Action). | "In VS Code, in your pull requests, and as the verify step for your coding agent." |
| 9 | 1:24–1:30 | End card: the Tulpar logo, `tulparsi.com`, "Free trial, no card". | "Tulpar. Design in, verified code out. tulparsi.com." |

### The snippet for shot 7

Paste as two files on the Check page: `Card.tsx` and `Card.css`, with **React · @carbon/react** chosen.

```tsx
import "./Card.css";
export default function Card({ title }: { title: string }) {
  return <section className="card"><h3>{title}</h3></section>;
}
```

```css
.card {
  color: #ff0000;
  padding: 16px;
  background: #f4f4f4;
}
```

The check finds three hard-coded values and names the fix for each: `var(--cds-spacing-05)` for the padding,
`var(--cds-background)` for the background, and the nearest Carbon colour for the red. (Seen on 5 December 2026;
if the wording has changed since, keep what it says.)

## Cuts

- **Full, 90 s:** the home page, YouTube, the Product Hunt gallery video.
- **Short, 30 s, for LinkedIn and X:** shots 2, 3 (5 s), 4 (10 s), 7 (8 s) and the end card. Caption: "Figma or a
  screenshot in, verified code in your design system out."
- **GIF, 8 s, for the README and Product Hunt:** shot 4 only, the checks scrolling to the Verified banner.

## Description text

> Tulpar turns a Figma frame or a screenshot into a component built with your team's own design system (IBM Carbon,
> MUI, shadcn/ui, Element Plus and more), then builds it, renders it in a sandbox, runs its tests and checks it
> against the design before you see it: 15 checks, and failures are repaired or named. Already have code? Check it
> free at tulparsi.com/check. Free trial, no card: https://tulparsi.com

## Rules for the video

- Show only real results, recorded on tulparsi.com. If a check fails on the day, keep it in or record again: never
  edit a result.
- Say "sped up" wherever time is cut.
- No customer code, no private Figma files, no API keys or account keys on screen. The Figma token field stays empty:
  the screenshot needs none.
