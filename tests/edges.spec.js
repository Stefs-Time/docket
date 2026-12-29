// Edges that used to lose work or stop the app: odd tags, exact backups,
// damaged logs with photos, an empty log over a good backup file, half-typed
// edits, unusual CSV cells, and controls that did nothing.
"use strict";

const fs = require("node:fs");
const { test, expect, devices } = require("@playwright/test");
const { check, iso, seed, state, importFile, focusLands } = require("./helpers");

const T = iso(0), Y = iso(-1);
test.use({ viewport: { width: 1360, height: 900 } });

const json = (name, value) => ({ name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(value)) });
const csv = (text) => ({ name: "in.csv", mimeType: "text/csv", buffer: Buffer.from(text) });
const toastText = (page) => page.textContent("#toast");

test("a tag named like something built into the browser is just a tag", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await seed(page, { "track.tasks.v1": { [T]: [{ id: "a", text: "Fixed the #constructor and #toString" }, { id: "b", text: "Second entry" }] } });
  await page.goto("/");
  check(await page.locator("#itemList li.entry").count() === 2, "the day still shows");
  check(await page.locator('#tagList [data-tag="constructor"]').count() === 1, "the tag is listed");
  check(errors.length === 0, "no page errors " + JSON.stringify(errors));
});

test("a JSON backup gives back an entry logged twice, and re-importing adds nothing", async ({ page }) => {
  const day = [{ id: "a", text: "Called the client" }, { id: "b", text: "Lunch" }, { id: "c", text: "Called the client" }];
  await seed(page, { "track.tasks.v1": { [T]: day } });
  await page.goto("/");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#exportBtn")]);
  const backup = JSON.parse(fs.readFileSync(await dl.path(), "utf8"));
  await page.click("#clearAllBtn");
  await page.click("#clearGo");
  await importFile(page, "#importFile", json("b.json", backup));
  const texts = async () => ((await state(page)).tasks[T] || []).map((e) => e.text).join("|");
  check(await texts() === "Called the client|Lunch|Called the client", "all three come back, in order: " + await texts());
  await importFile(page, "#importFile", json("b.json", backup));
  check(await texts() === "Called the client|Lunch|Called the client", "a second import adds nothing: " + await texts());
  check((await toastText(page)).startsWith("Nothing new"), "…and says so");
});

test("a file that isn't a Docket backup is called that", async ({ page }) => {
  await seed(page, {});
  await page.goto("/");
  await importFile(page, "#importFile", json("package.json", { name: "something", version: "1.0.0" }));
  check((await toastText(page)).includes("not a valid Docket backup"), "it doesn't claim everything is already here: " + await toastText(page));
});

test("an entry whose fields are in another order isn't reported as damaged", async ({ page }) => {
  await seed(page, {
    "track.jobs.v1": [{ id: "j1", text: "Smith House", color: 0 }],
    "track.tasks.v1": { [T]: [{ id: "a", text: "Fitted units", photos: ["p1759650000500-kk3j2"], job: "j1" }] }
  });
  await page.goto("/");
  check(!(await toastText(page)).includes("repaired"), "no false repair message: " + await toastText(page));
  check(await page.evaluate(() => localStorage.getItem("track.tasks.v1.before-repair")) === null, "…and no copy is made");
});

test("photos of a log that couldn't be read are kept with it", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("track.helpseen.v1", "1");
    if (localStorage.getItem("test.seeded")) return;
    localStorage.setItem("test.seeded", "1");
    localStorage.setItem("track.tasks.v1", '{"2026-10-05":[{"id":"a","text":"Fitted units","photos":["pkeepme-0001"]}');
  });
  await page.goto("/");
  await page.evaluate(() => new Promise((ok, no) => {
    const o = indexedDB.open("docket", 2);
    o.onupgradeneeded = () => {
      for (const [n, k] of [["kv"], ["photos", { keyPath: "id" }]]) if (!o.result.objectStoreNames.contains(n)) o.result.createObjectStore(n, k);
    };
    o.onerror = () => no(o.error);
    o.onsuccess = () => {
      const tx = o.result.transaction("photos", "readwrite");
      for (const id of ["pkeepme-0001", "punused-0001"]) tx.objectStore("photos").put({ id, type: "image/jpeg", at: Date.now() - 7200000, data: new ArrayBuffer(8) });
      tx.oncomplete = () => { o.result.close(); ok(); };
    };
  }));
  await page.reload();
  const keys = () => page.evaluate(() => new Promise((ok) => {
    const o = indexedDB.open("docket");
    o.onsuccess = () => { const r = o.result.transaction("photos").objectStore("photos").getAllKeys(); r.onsuccess = () => { o.result.close(); ok(r.result.join()); }; };
  }));
  await expect.poll(keys, { timeout: 15000 }).not.toContain("punused");
  await page.waitForTimeout(500);
  check(await keys() === "pkeepme-0001", "the photo named in the kept original stays: " + await keys());
});

test("half-typed edits survive a change in another tab", async ({ page, context }) => {
  await seed(page, {
    "track.jobs.v1": [{ id: "j1", text: "Smith House", color: 0 }],
    "track.tasks.v1": { [T]: [{ id: "a", text: "Measured windows" }] },
    "track.recurring.v1": [{ id: "r", text: "Timesheet" }]
  });
  await page.goto("/");
  const other = await context.newPage();
  await other.goto("/");
  let n = 0;
  const elsewhere = async () => {
    const text = "From the other tab " + (++n);
    await other.fill("#newItem", text);
    await other.press("#newItem", "Enter");
    await page.waitForFunction((t) => document.body.textContent.includes(t), text);
  };

  await page.locator("#itemList li.entry").first().dblclick();
  await page.fill("#itemList li.editing > input", "Measured every window twice");
  await page.fill("#itemList li.editing .jobwrap input", "Smith House");
  await page.locator("#itemList li.editing > input").focus();
  await elsewhere();
  check(await page.inputValue("#itemList li.editing > input") === "Measured every window twice", "the entry's text is still there: " + await page.inputValue("#itemList li.editing > input"));
  check(await page.inputValue("#itemList li.editing .jobwrap input") === "Smith House", "…and its job");
  check(await focusLands(page, "#itemList li.editing > input"), "…with the cursor still in the box");
  await page.keyboard.type("!");
  await page.keyboard.press("Enter");
  const saved = (await state(page)).tasks[T].find((e) => e.id === "a");
  check(saved.text === "Measured every window twice!" && saved.job === "j1", "Enter saves what was typed: " + JSON.stringify(saved));

  // a list item, with its days
  await page.locator("#recList li .wbtn.edit").evaluate((el) => el.click());
  await page.fill("#recList li.qediting > input", "Weekly timesheet");
  await page.click('#recList .dayspick button[aria-label="Friday"]');
  await elsewhere();
  check(await page.inputValue("#recList li.qediting > input") === "Weekly timesheet", "a list item's text is still there");
  check(await page.getAttribute('#recList .dayspick button[aria-label="Friday"]', "aria-pressed") === "true", "…and the day that was ticked");
  await page.click("#recList li.qediting .cancel");
  await page.locator("#recList li .wbtn.edit").evaluate((el) => el.click());
  check(await page.inputValue("#recList li.qediting > input") === "Timesheet", "Cancel really drops it");
  await page.click("#recList li.qediting .cancel");

  // the Week view's quick add
  await page.click('#viewTabs button[data-view="week"]');
  await page.locator(`.wday[data-day="${T}"] .wadd`).click();
  await page.fill(".waddrow input", "Half a thought");
  await elsewhere();
  check(await page.inputValue(".waddrow input") === "Half a thought", "the Week view's add box keeps its words");
  await page.press(".waddrow input", "Enter");
  check(await page.inputValue(".waddrow input") === "", "…and empties once added");
});

test("opening and saving an entry with line breaks doesn't glue its words together", async ({ page }) => {
  await seed(page, { "track.tasks.v1": { [T]: [{ id: "a", text: "First line\nSecond line" }] } });
  await page.goto("/");
  await page.locator("#itemList li.entry").first().dblclick();
  check(await page.inputValue("#itemList li.editing > input") === "First line Second line", "the editor shows them apart");
  await page.click("#itemList li.editing .save");
  check((await state(page)).tasks[T][0].text === "First line\nSecond line", "saving without a change leaves it alone: " + JSON.stringify((await state(page)).tasks[T][0].text));
});

test("CSV: an inch mark is only a character, and formula-like text comes back exactly", async ({ page }) => {
  await seed(page, { "track.tasks.v1": { [T]: [{ id: "a", text: "'=SUM(A1) as text" }, { id: "b", text: "=1+1" }, { id: "c", text: "'quoted'" }] } });
  await page.goto("/");
  await importFile(page, "#csvFile", csv(`Date,Task\r\n${Y},Cut 2" pipe\r\n${Y},"Fitted ""oak"" doors, both"\r\n${Y},Painted hall\r\n`));
  let s = await state(page);
  check(JSON.stringify(s.tasks[Y].map((e) => e.text)) === JSON.stringify(['Cut 2" pipe', 'Fitted "oak" doors, both', "Painted hall"]), "every row is its own entry: " + JSON.stringify(s.tasks[Y]));

  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#csvExportBtn")]);
  const text = fs.readFileSync(await dl.path(), "utf8");
  await page.click("#clearAllBtn");
  await page.click("#clearGo");
  await importFile(page, "#csvFile", csv(text));
  s = await state(page);
  check(JSON.stringify(s.tasks[T].map((e) => e.text)) === JSON.stringify(["'=SUM(A1) as text", "=1+1", "'quoted'"]), "the round trip is exact: " + JSON.stringify(s.tasks[T]));
});

test("a day in Recent days opens from the Job and Tag views", async ({ page }) => {
  await seed(page, {
    "track.jobs.v1": [{ id: "j1", text: "Smith House", color: 0 }],
    "track.tasks.v1": { [T]: [{ id: "a", text: "Installed blinds #install", job: "j1" }], [Y]: [{ id: "b", text: "Yesterday's work" }] }
  });
  await page.goto("/");
  if (T.slice(0, 7) !== Y.slice(0, 7)) await page.locator("#dayList .mtoggle").nth(1).click();
  for (const [name, open] of [["Job", '#jobList li[data-job="j1"] .jobrow'], ["Tag", '#tagList [data-tag="install"]']]) {
    await page.click(open);
    await page.click(`#dayList .dayrow[data-day="${Y}"]`);
    check(await page.textContent("#dayTitle") === "Daily Log" && (await page.textContent("#itemList")).includes("Yesterday's work"), `from the ${name} view it opens that day`);
  }
});

test("a reminder waits until it can be seen, and never takes an edit away", async ({ page }) => {
  await page.addInitScript(() => {
    window.__hidden = Boolean(sessionStorage.getItem("test.hidden"));
    window.Notification = Object.assign(function () {}, { permission: "denied", requestPermission: async () => "denied" });
    Object.defineProperty(document, "visibilityState", { get: () => (window.__hidden ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { get: () => window.__hidden });
    document.hasFocus = () => !window.__hidden;
    sessionStorage.setItem("test.hidden", "1");
  });
  await seed(page, {
    "track.tasks.v1": { [Y]: [{ id: "a", text: "Measured windows" }] },
    "track.recurring.v1": [{ id: "r1", text: "Timesheet", days: [0, 1, 2, 3, 4, 5, 6] }],
    "track.reminders.v1": { on: true, time: "00:00" },
    "track.reminded.v1": "2000-01-01"
  });
  await page.goto("/");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("due today"));
  await page.evaluate(() => { window.__hidden = true; localStorage.removeItem("track.reminded.v1"); });
  await page.reload(); // now in a background tab, with notifications blocked
  await page.waitForTimeout(300);
  check(await page.evaluate(() => localStorage.getItem("track.reminded.v1")) === null, "in the background, unseen, it isn't used up");

  // back in front, in the middle of an edit on another day
  await page.click("#prevDay");
  await page.locator("#itemList li.entry").first().dblclick();
  await page.fill("#itemList li.editing > input", "Measured every window");
  await page.evaluate(() => { window.__hidden = false; document.dispatchEvent(new Event("visibilitychange")); });
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("due today"));
  check(await page.locator("#itemList li.editing").count() === 1 && await page.inputValue("#itemList li.editing > input") === "Measured every window", "the edit stays open");
});

test("a copy the browser refuses isn't called copied", async ({ page }) => {
  await seed(page, { "track.tasks.v1": { [T]: [{ id: "a", text: "An entry" }] } });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
    document.execCommand = () => false;
  });
  await page.goto("/");
  await page.click("#copyDay");
  check((await toastText(page)).includes("Copy failed"), "it says the copy failed: " + await toastText(page));
});

test("jobs that need a colour don't stop the app when nothing can be saved", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await seed(page, { "track.jobs.v1": [{ id: "j1", text: "Smith House" }], "track.tasks.v1": { [T]: [{ id: "a", text: "An entry", job: "j1" }] } });
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("track.jobs.v1", JSON.stringify([{ id: "j1", text: "Smith House" }])));
  await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; });
  await page.reload();
  check(await page.locator("#itemList li.entry").count() === 1, "the log still shows");
  check(errors.length === 0, "no page errors " + JSON.stringify(errors));
});

test("the date box ignores a year that isn't finished", async ({ page }) => {
  await seed(page, {});
  await page.goto("/");
  await page.evaluate(() => { const p = document.getElementById("datePick"); p.value = "0026-10-05"; p.dispatchEvent(new Event("change")); });
  await page.fill("#newItem", "Where does this go");
  await page.press("#newItem", "Enter");
  check(Object.keys((await state(page)).tasks).join() === T, "the entry lands on a real day: " + Object.keys((await state(page)).tasks));
});

test.describe("with a backup folder", () => {
  test("an empty log never replaces today's backup file", async ({ playwright, baseURL }, testInfo) => {
    // a normal profile: see autobackup.spec.js
    const ctx = await playwright.chromium.launchPersistentContext(testInfo.outputPath("profile"), { baseURL, serviceWorkers: "block" });
    const page = ctx.pages()[0] || await ctx.newPage();
    await seed(page, {});
    await page.addInitScript(() => {
      window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Docket backups", { create: true });
    });
    await page.goto("/");
    const file = "docket-backup-" + T + ".json";
    const read = () => page.evaluate(async (name) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("Docket backups");
      return (await (await dir.getFileHandle(name)).getFile()).text();
    }, file);
    await page.evaluate(async ([name, text]) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("Docket backups", { create: true });
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(text);
      await w.close();
    }, [file, JSON.stringify({ [T]: [{ id: "a", text: "This morning's work" }] })]);
    await page.click("#autoOnBtn"); // a fresh browser, the same folder
    await page.waitForSelector("#autoStat.on");
    await page.waitForTimeout(500);
    check((await read()).includes("This morning's work"), "choosing the folder with nothing logged leaves the file alone");
    check(!(await page.textContent("#autoStat")).includes("saved"), "…and doesn't say it saved");
    await page.fill("#newItem", "A new entry");
    await page.press("#newItem", "Enter");
    await expect.poll(read, { timeout: 8000 }).toContain("A new entry");
    await ctx.close();
  });
});

test("an archived job's note reads from its icon to its button", async ({ page }) => {
  await seed(page, { "track.jobs.v1": [{ id: "j1", text: "Old barn", color: 0, archived: true }] });
  await page.goto("/");
  await page.click("#archToggle");
  await page.click('#jobList li[data-job="j1"] .jobrow');
  const gap = await page.locator("#jobView .archnote").evaluate((el) => el.children[1].getBoundingClientRect().left - el.children[0].getBoundingClientRect().left);
  check(gap < 60, "no hole between the icon and the words: " + Math.round(gap));
});

const { defaultBrowserType, ...phone } = devices["Pixel 7"]; // eslint-disable-line no-unused-vars

test.describe("on a phone", () => {
  test.use(phone);

  test("the first-run guide closes without the keyboard popping up, and month icons can be seen", async ({ page }) => {
    await page.goto("/");
    await page.locator("#helpDone").tap();
    check(!(await page.evaluate(() => /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName))), "no box takes the cursor");
    check(await page.evaluate(() => scrollY) === 0, "the page stays at the top");
    check(await page.locator("#dayList .mgoto").first().evaluate((el) => getComputedStyle(el).opacity) === "1", "the calendar icon in Recent days shows without a mouse");
  });

  test("what's opened from the lists under the log comes into view", async ({ page }) => {
    await seed(page, {
      "track.jobs.v1": [{ id: "j1", text: "Smith House", color: 0 }],
      "track.tasks.v1": { [T]: Array.from({ length: 12 }, (_, i) => ({ id: "a" + i, text: "Installed blinds #install " + i, job: "j1" })) }
    });
    await page.goto("/");
    for (const sel of ['#jobList li[data-job="j1"] .jobrow', '#tagList [data-tag="install"]', "#dayList .dayrow", "#dayList .mgoto"]) {
      await page.locator(sel).first().scrollIntoViewIfNeeded();
      await page.locator(sel).first().tap();
      await page.waitForTimeout(100);
      const top = await page.locator("#dayTitle").evaluate((el) => el.getBoundingClientRect().top);
      check(top > 0 && top < 400, sel + " shows its view: " + Math.round(top));
    }
    await page.click("#helpBtn");
    check(await page.locator("#helpDone").evaluate((el) => el.scrollHeight <= el.clientHeight + 1), "“Got it” fits its button");
    check(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)), "no sideways scroll");
  });
});
