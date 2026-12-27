#!/usr/bin/env node
/**
 * Build Docket into dist/.
 *
 * The app is authored as src/index.html + src/styles.css + src/app.js so it
 * is easy to work on, but it ships as ONE self-contained HTML file: that is
 * what makes the double-click, no-install download work. This script inlines
 * the stylesheet and script back into the page and writes:
 *
 *   dist/index.html            the page the server (and installed app) serves
 *   dist/Docket.html           the same file for the standalone download, never
 *                              with Google Analytics
 *   dist/manifest.webmanifest  PWA manifest
 *   dist/sw.js                 service worker, stamped with a build id so a
 *                              new release replaces the old offline cache
 *   dist/privacy.html          the privacy page
 *   dist/cookies.js            asks before Google Analytics; used only when
 *                              GA_MEASUREMENT_ID is set for the build
 *   dist/icons/*               app icons
 *   dist/Docket-Overview.pdf   "Docket at a glance" — features and roadmap,
 *                              made by `npm run overview` (src/overview/)
 *   dist/*.br, dist/*.gz       precompressed copies of the text files, which
 *                              server.js sends to browsers that accept them
 *
 * Usage: node scripts/build.js [--watch]
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "src");
const DIST = path.join(ROOT, "dist");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const overview = require("./overview-source");

function read(file) {
  return fs.readFileSync(path.join(SRC, file), "utf8");
}

/** Replace exactly one occurrence of `needle`, failing loudly otherwise. */
function replaceOnce(haystack, needle, replacement, label) {
  const first = haystack.indexOf(needle);
  if (first === -1 || haystack.indexOf(needle, first + 1) !== -1) {
    throw new Error(`build: expected exactly one ${label} in src/index.html`);
  }
  // slice rather than String.replace, so "$&" etc. in the code stay literal
  return haystack.slice(0, first) + replacement + haystack.slice(first + needle.length);
}

function copyDir(from, to) {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    fs.copyFileSync(path.join(from, name), path.join(to, name));
  }
}

/** Files worth compressing: text, served on every launch. */
const COMPRESSIBLE = ["index.html", "Docket.html", "privacy.html", "cookies.js", "sw.js", "manifest.webmanifest", "icons/icon.svg"];

/**
 * Write a .br and a .gz beside each compressible file, once, at build time,
 * so the server never compresses on the fly. Returns the page's .br size.
 */
function precompress() {
  for (const name of COMPRESSIBLE) {
    const file = path.join(DIST, name);
    if (!fs.existsSync(file)) continue;
    const body = fs.readFileSync(file);
    fs.writeFileSync(file + ".br", zlib.brotliCompressSync(body, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length }
    }));
    fs.writeFileSync(file + ".gz", zlib.gzipSync(body, { level: 9 }));
  }
  return fs.statSync(path.join(DIST, "index.html.br")).size;
}

/** Where the standalone file, which has no pages beside it, finds the privacy page. */
const PRIVACY_URL = "https://docket.axiom-it.co.za/privacy.html";
const QUESTION = "May we count your visit? Google Analytics uses cookies to show how many people use Docket. It never sees what you write here. No advertising, and Docket works the same if you decline.";

/** The Google Analytics measurement ID, or "" when it is off. A typo fails the build. */
function measurementId() {
  const id = (process.env.GA_MEASUREMENT_ID || "").trim();
  if (id && !/^G-[A-Z0-9]{4,20}$/.test(id)) throw new Error("build: GA_MEASUREMENT_ID must look like G-ABC123XYZ9");
  return id;
}

/** Keep the parts of the privacy page that are true for this build. */
function privacyPage(analyticsOn) {
  const drop = analyticsOn ? "off" : "on";
  return read("privacy.html")
    .replace(new RegExp(`\\s*<!-- analytics:${drop} -->[\\s\\S]*?<!-- /analytics:${drop} -->`), "")
    .replace(/\s*<!-- \/?analytics:(on|off) -->/g, "");
}

function build() {
  const started = Date.now();
  const css = read("styles.css");
  const js = read("app.js").split("__APP_VERSION__").join(pkg.version);
  if (/<\/script/i.test(js)) throw new Error("build: app.js must not contain a closing script tag");
  if (/<\/style/i.test(css)) throw new Error("build: styles.css must not contain a closing style tag");

  let html = read("index.html");
  html = replaceOnce(html, '<link rel="stylesheet" href="styles.css">', `<style>\n${css}</style>`, "stylesheet link");
  html = replaceOnce(html, '<script src="app.js"></script>', `<script>\n${js}</script>`, "app.js script tag");

  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });
  const gaId = measurementId();
  const tag = `<script src="cookies.js" data-ga="${gaId}" data-privacy="privacy.html#cookies" data-question="${QUESTION}" defer></script>\n`;
  const page = gaId ? replaceOnce(html, "</head>\n<body>", tag + "</head>\n<body>", "head end") : html;
  const cookies = read("cookies.js");
  fs.writeFileSync(path.join(DIST, "index.html"), page);
  fs.writeFileSync(path.join(DIST, "Docket.html"), replaceOnce(html, 'href="privacy.html"', `href="${PRIVACY_URL}"`, "privacy link"));
  fs.writeFileSync(path.join(DIST, "privacy.html"), privacyPage(Boolean(gaId)));
  fs.writeFileSync(path.join(DIST, "cookies.js"), cookies);

  if (fs.existsSync(path.join(SRC, "manifest.webmanifest"))) {
    fs.copyFileSync(path.join(SRC, "manifest.webmanifest"), path.join(DIST, "manifest.webmanifest"));
  }
  copyDir(path.join(SRC, "icons"), path.join(DIST, "icons"));
  if (fs.existsSync(path.join(SRC, "sw.js"))) {
    const buildId = pkg.version + "-" + crypto.createHash("sha256").update(page + cookies).digest("hex").slice(0, 10);
    fs.writeFileSync(path.join(DIST, "sw.js"), read("sw.js").split("__BUILD_ID__").join(buildId));
  }

  // the features-and-roadmap PDF: shipped as made, with a nudge if it's stale
  if (fs.existsSync(overview.PDF)) {
    fs.copyFileSync(overview.PDF, path.join(DIST, path.basename(overview.PDF)));
    if (overview.recordedHash() !== overview.overviewHash()) {
      console.warn("build: Docket at a glance has changed since its PDF was made — run `npm run overview`");
    }
  } else {
    console.warn("build: no Docket at a glance PDF yet — run `npm run overview`");
  }

  const brSize = precompress();
  const kb = (n) => (n / 1024).toFixed(0);
  console.log(`build: dist/ written (Docket ${pkg.version}, ${kb(Buffer.byteLength(html))} KB page, ${kb(brSize)} KB compressed) in ${Date.now() - started} ms`);
}

build();

if (process.argv.includes("--watch")) {
  let timer = null;
  console.log("build: watching src/ for changes");
  fs.watch(SRC, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { build(); } catch (err) { console.error(err.message); }
    }, 80);
  });
}
