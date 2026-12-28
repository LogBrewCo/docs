import { afterAll, expect, test } from "bun:test";
import { chromium } from "playwright";

type Rect = { left: number; right: number; top: number; bottom: number; width: number; height: number };

const baseLayoutCss = `
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, sans-serif; }
  #sidebar {
    position: fixed;
    left: 0;
    top: 0;
    bottom: 0;
    width: 19rem;
    display: flex;
    flex-direction: column;
  }
  #sidebar-content { flex: 1; min-width: 0; min-height: 0; }
  #sidebar-content > div { width: 100%; height: 100%; padding: 1.5rem 1.75rem; overflow: auto; }
  .sidebar-top { display: flex; justify-content: space-between; align-items: center; }
  .sidebar-search { display: flex; flex-direction: column; gap: 1rem; margin-top: 1.5rem; }
  #search-bar-entry { display: flex; width: 100%; align-items: center; justify-content: space-between; padding: 0 0.75rem 0 0.875rem; border: 0; }
  [data-switch="pill"] { position: relative; display: flex; align-items: center; justify-content: space-between; }
  .switch-option { display: flex; align-items: center; justify-content: center; border: 0; padding: 0; }
  #navbar-transition-maple {
    position: fixed;
    top: 0;
    left: 19rem;
    right: 0;
    width: 100%;
    z-index: 20;
    display: flex;
    padding-inline: 3rem;
  }
  #navbar-transition-maple .nav-tabs {
    position: relative;
    display: flex;
    align-items: center;
    height: 100%;
    width: 100%;
    gap: 1.5rem;
  }
  #navbar-transition-maple .nav-tabs-item { display: inline-flex; align-items: center; text-decoration: none; }
`;

const markup = (lang: "en" | "ar") => {
  const dir = lang === "ar" ? "rtl" : "ltr";
  const searchLabel = lang === "ar" ? "ابحث..." : "Search...";
  const tabs = lang === "ar" ? ["الإرشادات", "المرجع", "وثائق للوكلاء"] : ["Guides", "Reference", "Docs for agents"];
  return `<!doctype html>
<html lang="${lang}" dir="${dir}" class="dark">
<head><meta charset="utf-8"><style>${baseLayoutCss}</style></head>
<body>
  <nav id="sidebar" aria-label="Pages">
    <div id="sidebar-content">
      <div>
        <div class="sidebar-top">
          <a href="#top"><img class="nav-logo" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" alt=""></a>
          <div role="group" aria-label="Theme preference" data-switch="pill">
            <button data-theme-preference-value="system" type="button" aria-label="Switch to system theme" class="switch-option" aria-pressed="false"></button>
            <button data-theme-preference-value="light" type="button" aria-label="Switch to light theme" class="switch-option" aria-pressed="false"></button>
            <button data-theme-preference-value="dark" type="button" aria-label="Switch to dark theme" class="switch-option" aria-pressed="true"></button>
          </div>
        </div>
        <div class="sidebar-search">
          <button type="button" id="search-bar-entry">${searchLabel}</button>
        </div>
      </div>
    </div>
  </nav>
  <div id="navbar-transition-maple" class="fixed top-0">
    <div class="nav-tabs">
      ${tabs.map((label) => `<a href="#top" class="nav-tabs-item">${label}</a>`).join("")}
    </div>
  </div>
</body>
</html>`;
};

const overlap = (a: Rect, b: Rect) => {
  const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return x > 1 && y > 1 ? { x, y } : null;
};

const channel = process.env["PLAYWRIGHT_CHANNEL"];
const browser = await chromium.launch(channel ? { channel } : {});
afterAll(() => browser.close());

for (const lang of ["en", "ar"] as const) {
  for (const width of [1024, 1280, 1440]) {
    test(`desktop header controls stay clear of each other in ${lang} at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        const url = lang === "ar" ? "http://127.0.0.1/ar/introduction" : "http://127.0.0.1/introduction";
        await page.route("**/*", (route) => {
          if (route.request().url() === url) {
            return route.fulfill({ contentType: "text/html", body: markup(lang) });
          }
          return route.abort();
        });
        await page.goto(url);
        await page.addStyleTag({ path: "style.css" });
        await page.addScriptTag({ path: "ask.js" });

        const metrics = await page.evaluate(() => {
          const sidebar = document.querySelector("#sidebar");
          const logo = document.querySelector("#sidebar-content a");
          const pill = document.querySelector('#sidebar-content [data-switch="pill"]');
          const search = document.querySelector("#search-bar-entry");
          const ask = document.querySelector("#navbar-transition-maple .lb-ask");
          if (!sidebar || !logo || !pill || !search || !ask) {
            throw new Error("Missing expected header controls");
          }
          const [sidebarRect, logoRect, pillRect, searchRect, askRect] = [sidebar, logo, pill, search, ask].map(
            (el): Rect => {
              const box = el.getBoundingClientRect();
              return {
                left: box.left,
                right: box.right,
                top: box.top,
                bottom: box.bottom,
                width: box.width,
                height: box.height,
              };
            },
          );
          if (!sidebarRect || !logoRect || !pillRect || !searchRect || !askRect) {
            throw new Error("Missing header control rectangles");
          }
          const controls = [
            ...document.querySelectorAll('#sidebar-content a, #sidebar-content button, #navbar-transition-maple a, #navbar-transition-maple button'),
          ].map((el) => {
            const box = el.getBoundingClientRect();
            return {
              label: el.getAttribute("aria-label") ?? el.textContent.trim(),
              rect: {
                left: box.left,
                right: box.right,
                top: box.top,
                bottom: box.bottom,
                width: box.width,
                height: box.height,
              },
            };
          });
          return {
            scrollOverflow: document.documentElement.scrollWidth - innerWidth,
            sidebar: sidebarRect,
            logo: logoRect,
            pill: pillRect,
            search: searchRect,
            ask: askRect,
            controls,
          };
        });

        expect(metrics.scrollOverflow).toBeLessThanOrEqual(0);
        expect(metrics.pill.left).toBeGreaterThanOrEqual(metrics.sidebar.left - 1);
        expect(metrics.pill.right).toBeLessThanOrEqual(metrics.sidebar.right + 1);
        expect(metrics.pill.bottom).toBeLessThanOrEqual(metrics.search.top - 8);
        expect(overlap(metrics.logo, metrics.pill)).toBeNull();
        expect(overlap(metrics.pill, metrics.ask)).toBeNull();
        expect(metrics.ask.height).toBeGreaterThanOrEqual(44);
        expect(metrics.search.height).toBeGreaterThanOrEqual(44);

        for (let i = 0; i < metrics.controls.length; i += 1) {
          const a = metrics.controls[i];
          if (!a) continue;
          expect(a.rect.height).toBeGreaterThanOrEqual(44);
          for (let j = i + 1; j < metrics.controls.length; j += 1) {
            const b = metrics.controls[j];
            if (!b) continue;
            expect(overlap(a.rect, b.rect)).toBeNull();
          }
        }
      } finally {
        await page.close();
      }
    });
  }
}
