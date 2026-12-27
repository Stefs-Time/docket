// Google Analytics on the hosted app: off unless the build has a measurement
// ID, only after the visitor accepts, and never in the single-file version.
// Google's own script is replaced, so nothing leaves the test.
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const { test, expect } = require("@playwright/test");

const ROOT = path.join(__dirname, "..");
const PORT = 4699;
const BASE = `http://localhost:${PORT}`;
let dir;
let server;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // a copy, so this build doesn't replace the dist/ the other suites use
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "docket-ga-"));
  for (const name of ["src", "scripts", "server.js", "package.json"]) fs.cpSync(path.join(ROOT, name), path.join(dir, name), { recursive: true });
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
  execFileSync(process.execPath, ["scripts/build.js"], { cwd: dir, env: { ...process.env, GA_MEASUREMENT_ID: "G-TEST123456" }, stdio: "ignore" });
  server = spawn(process.execPath, ["server.js"], { cwd: dir, env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
  await expect.poll(() => fetch(`${BASE}/healthz`).then((r) => r.status, () => 0)).toBe(200);
});
test.afterAll(() => {
  server?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Every request that would have gone to Google. */
async function watchGoogle(page) {
  const seen = [];
  await page.route(/googletagmanager|google-analytics/, (route) => {
    seen.push(route.request().url());
    return route.fulfill({ contentType: "text/javascript", body: "" });
  });
  return seen;
}

test("off by default: no script, no Google in the security policy", async ({ request }) => {
  const res = await request.get("/");
  expect(await res.text()).not.toContain("cookies.js\" data-ga");
  expect(res.headers()["content-security-policy"]).not.toContain("google");
  const privacy = await (await request.get("/privacy.html")).text();
  expect(privacy).toContain("sets no cookies and does not count");
  expect(privacy).not.toContain("If you decline");
});

test("asks first, and nothing goes to Google before Accept or after Decline", async ({ page }) => {
  const seen = await watchGoogle(page);
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(BASE);
  const bar = page.locator(".cookie-bar");
  await page.locator("#helpDone").click(); // the guide opens by itself on a first visit
  await expect(bar).toContainText("never sees what you write here");
  expect(seen).toHaveLength(0);

  await bar.getByRole("button", { name: "Decline" }).click();
  await expect(bar).toBeHidden();
  await page.reload();
  await expect(page.locator("#helpBtn")).toBeVisible();
  await expect(bar).toHaveCount(0);
  expect(seen).toHaveLength(0);

  // changing the answer, from the guide
  await page.locator("#helpBtn").click();
  await page.getByRole("button", { name: "Cookie choices" }).click();
  await expect(page.locator("#helpOverlay")).not.toHaveClass(/open/);
  await bar.getByRole("button", { name: "Accept" }).click();
  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0]).toContain("id=G-TEST123456");
  const sent = JSON.stringify(await page.evaluate(() => window.dataLayer.map((a) => [...a])));
  expect(sent).toContain(`"page_location":"${BASE}/"`);
  expect(errors).toEqual([]);
});

test("the single-file version and the privacy page never count anyone", async ({ request }) => {
  const file = await (await request.get(`${BASE}/download`)).text();
  expect(file).not.toContain("G-TEST123456");
  expect(file).toContain('href="https://docket.axiom-it.co.za/privacy.html"');
  const privacy = await (await request.get(`${BASE}/privacy.html`)).text();
  expect(privacy).toContain("If you decline");
  expect(privacy).not.toContain("G-TEST123456");
  expect(privacy).not.toContain("analytics:o");
});

test("reading the privacy page doesn't replace the app's offline copy", async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: "allow" });
  const page = await context.newPage();
  await page.goto(BASE);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.goto(`${BASE}/privacy.html`);
  await context.setOffline(true);
  await page.goto(BASE);
  await expect(page.locator("#helpBtn")).toBeVisible();
  await context.close();
});
