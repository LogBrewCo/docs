import { expect, test } from "bun:test";
import { chromium } from "playwright";

test("keyboard users can retry, follow a citation, and ask again without sending the question", async () => {
  const channel = process.env["PLAYWRIGHT_CHANNEL"];
  const browser = await chromium.launch(channel ? { channel } : {});
  try {
    const page = await browser.newPage();
    const requests: string[] = [];
    const index = "http://127.0.0.1/answers/ar.json";
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url === "http://127.0.0.1/ar/quickstart") {
        return route.fulfill({ contentType: "text/html", body:
          '<html lang="ar" dir="rtl"><body><div><button id="search-bar-entry-mobile">بحث</button></div></body></html>' });
      }
      requests.push(url);
      if (url !== index) return route.abort();
      if (requests.length === 1) return route.fulfill({ status: 503, body: "" });
      return route.fulfill({ path: "answers/ar.json" });
    });
    await page.goto("http://127.0.0.1/ar/quickstart");
    await page.addScriptTag({ path: "ask.js" });
    const ask = page.getByRole("button", { name: "اسأل الوثائق" });
    await ask.focus();
    expect(requests).toEqual([]);
    await page.keyboard.press("Alt+/");
    const dialog = page.getByRole("dialog");
    const question = dialog.getByRole("textbox");
    expect(await question.getAttribute("placeholder")).toBe("اكتب سؤالك");
    await dialog.getByRole("status").getByRole("button").click();
    await dialog.getByRole("status").getByRole("button").first().waitFor();
    await question.fill("كيف أثبّت CLI؟");
    await question.press("Enter");
    const source = dialog.getByRole("link");
    expect(await source.getAttribute("href")).toBe("/ar/guides/cli");
    expect(await dialog.locator("pre").textContent()).toBe("npm install -g logbrew-cli@latest");
    const [cli, npm] = await dialog.locator("p").evaluate((label) => {
      const position = (word: string) => {
        const nodes = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
        for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
          const offset = node.textContent?.indexOf(word) ?? -1;
          if (offset < 0) continue;
          const range = document.createRange();
          range.setStart(node, offset);
          range.setEnd(node, offset + word.length);
          return range.getBoundingClientRect().left;
        }
        throw new Error("Missing " + word);
      };
      return [position("CLI"), position("npm")] as const;
    });
    expect(cli).toBeGreaterThan(npm);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    expect(await source.evaluate((node) => node === document.activeElement)).toBe(true);
    await page.keyboard.press("Escape");
    expect(await ask.evaluate((node) => node === document.activeElement)).toBe(true);
    await page.keyboard.press("Space");
    await question.fill("ما هي عاصمة المريخ؟");
    await question.press("Enter");
    await dialog.getByText("لا تتناول الوثائق", { exact: false }).waitFor();
    expect(await source.count()).toBe(0);
    expect(requests).toEqual([index, index]);
  } finally {
    await browser.close();
  }
});
