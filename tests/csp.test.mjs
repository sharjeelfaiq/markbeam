import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import puppeteer from 'puppeteer-core';
import { CHROME, sleep } from './lib.mjs';

/*
 * The Content-Security-Policy (T59).
 *
 * **Why this suite looks nothing like the others.** Every other suite drives the Vite dev
 * server, where `vercel.json` does not exist — its headers are applied by Vercel, in
 * production, to the built output. A policy verified only by reading `vercel.json` is a policy
 * the app has never once run under, and the failure mode of a wrong CSP is not an exception in
 * a log: it is a diagram that silently does not render, or a PDF that comes out blank.
 *
 * So this builds the app, serves that build from a throwaway server with the **real headers
 * from `vercel.json` attached**, and drives Chrome against it while collecting
 * `securitypolicyviolation` events. What is asserted is that the policy is actually present
 * *and* that nothing the app does trips it.
 *
 * The header check matters as much as the violation check: with no policy at all there are no
 * violations either, so a suite that only counted violations would pass against a build with
 * no CSP — the exact vacuous green this repo has been caught by before.
 *
 * **It is also the only suite that drives a real build, which is why T97 lives here.** That bug
 * was not a policy failure at all: the export painted before the *built* app's external
 * stylesheet had applied to html2canvas's clone, so the PDF came out blank with the right page
 * count. Nothing that drives the dev server can see it — Vite injects stylesheets as `<style>`
 * tags, which the cloner flattens synchronously — and this suite passed against it, because it
 * counted rasterised pages and never asked whether any of them had ink. So the export checks
 * below now measure ink, the document is long enough to be several bands, and the stylesheet is
 * served slowly. A second build-and-serve suite would have doubled the slowest thing in the run.
 */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

/** The headers Vercel would send, read from the file that will send them. */
const headersFromVercelConfig = async () => {
  const config = JSON.parse(await readFile('vercel.json', 'utf8'));
  const rule = (config.headers || []).find((entry) => entry.source === '/(.*)');
  const headers = {};
  for (const { key, value } of rule?.headers || []) {
    headers[key] = value;
  }
  return headers;
};

const buildTo = (outDir) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['vite', 'build', '--outDir', outDir, '--emptyOutDir'],
      { stdio: 'ignore', shell: process.platform === 'win32' }
    );
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`vite build exited ${code}`))
    );
  });

/*
 * The stylesheet is answered slowly, on purpose (T97).
 *
 * The blank-PDF bug this suite now covers is a *race*: html2canvas paints its clone before the
 * clone's external `<link rel="stylesheet">` has applied, so the export lays out in Times New
 * Roman at 3597px where the live sandbox measured 6350px and the tail pages come out white.
 * Served from disk on localhost the stylesheet always wins that race, so an honest local check
 * has to give the network the latency a real one has. 400ms is far more than production needs
 * to lose it and still cheap across a run.
 *
 * `no-store` matters as much as the delay: without it the second and later requests — one per
 * band, per export — come from the memory cache and are instant again.
 */
const SLOW_CSS_MS = 400;

/*
 * Static file serving with two behaviours copied from production, because both change what the
 * browser asks for: `cleanUrls` (so `/about` finds `about.html`) and an index fallback for `/`.
 * Anything missing is a real 404 — never `index.html`, which is the dev-server behaviour that
 * makes a missing page look like a working one.
 */
const serve = (root, headers) =>
  new Promise((resolve) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      let path = normalize(join(root, decodeURIComponent(url.pathname)));

      if (!path.startsWith(normalize(root) + sep) && path !== normalize(root)) {
        res.writeHead(403).end();
        return;
      }
      if (existsSync(path) && statSync(path).isDirectory()) {
        path = join(path, 'index.html');
      }
      if (!existsSync(path) && existsSync(`${path}.html`)) {
        path = `${path}.html`;
      }

      for (const [key, value] of Object.entries(headers)) {
        res.setHeader(key, value);
      }

      /*
       * `/_vercel/…` is Vercel's own surface — Speed Insights (T62) asks for a script there in
       * production builds, and this harness is not Vercel. Answered as an empty script rather
       * than left to 404: a 404 body is `text/plain`, `nosniff` then refuses to execute it, and
       * the resulting console error looks enough like a CSP failure to waste somebody's
       * afternoon. It is not one — the request is same-origin and `script-src 'self'` allows it.
       */
      if (url.pathname.startsWith('/_vercel/')) {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end('');
        return;
      }

      if (!existsSync(path)) {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
        return;
      }

      const send = () => {
        res.writeHead(200, { 'Content-Type': MIME[extname(path)] || 'application/octet-stream' });
        createReadStream(path).pipe(res);
      };

      if (extname(path) === '.css') {
        res.setHeader('Cache-Control', 'no-store');
        setTimeout(send, SLOW_CSS_MS);
        return;
      }

      send();
    });

    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });

/*
 * Violations are collected in the page. The event is the only reliable signal — Chrome also
 * logs to the console, but the console text is not structured and CSP failures on *lazy*
 * chunks are easy to miss among ordinary noise.
 */
const COLLECT = `
  window.__cspViolations = [];
  const collectViolations = (target, where) => {
    target.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations.push({
        where,
        directive: event.effectiveDirective || event.violatedDirective,
        blocked: String(event.blockedURI || '').slice(0, 120),
        sample: String(event.sample || '').slice(0, 60)
      });
    });
  };
  collectViolations(document, 'page');

  /*
   * html2canvas renders into a blank iframe it writes the clone into, and a violation there
   * dispatches on **that** document — invisible to a listener on this one. The export is the
   * path most likely to need something the policy has not allowed, so the frame is caught as
   * it is inserted, which is the only moment it can be reached from here.
   */
  const origAppendChild = Node.prototype.appendChild;
  Node.prototype.appendChild = function (node) {
    const inserted = origAppendChild.call(this, node);
    try {
      if (node && node.tagName === 'IFRAME' && node.className === 'html2canvas-container') {
        if (node.contentDocument) collectViolations(node.contentDocument, 'export clone');
      }
    } catch (e) {}
    return inserted;
  };
  window.__copied = null;
  if (navigator.clipboard) {
    navigator.clipboard.writeText = async (text) => { window.__copied = text; };
  }
  /*
   * Ink, not dimensions (T97). Counting pages proves the export ran; it does not prove
   * anything was drawn, and this suite passed for a build whose every page was white. Sampled
   * from a small downscale because getImageData on a full page canvas is ~12 MB a page.
   */
  window.__pdfPages = [];
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toDataURL = function (...args) {
    try {
      const sample = document.createElement('canvas');
      sample.width = 60;
      sample.height = 80;
      const context = sample.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, sample.width, sample.height);
      context.drawImage(this, 0, 0, sample.width, sample.height);
      const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
      let ink = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] < 245 || pixels[i + 1] < 245 || pixels[i + 2] < 245) ink += 1;
      }
      window.__pdfPages.push({ width: this.width, ink });
    } catch (e) {
      window.__pdfPages.push({ width: this.width, ink: -1 });
    }
    return origToDataURL.apply(this, args);
  };
`;

/*
 * Long enough to be **several bands**, which the one-screen document this used to be was not.
 * A page is ~1049px of the 720px-wide export sandbox and a band is capped at 6000px, so the
 * filler below buys ~7 pages across two bands: the first band starts at offset 0 and the
 * second is shifted, and only the shifted one catches a mismatch between what was measured and
 * what was drawn. Prose and tables rather than more diagrams, because the ink of a whole
 * paragraph is what disappears when the clone paints unstyled.
 */
const FILLER = Array.from({ length: 14 }, (_, index) =>
  [
    `## Section ${index + 1}`,
    '',
    'Markbeam renders Markdown as you type, and this paragraph exists so the exported',
    'document is long enough to be rasterised in more than one band. It repeats because the',
    'measurement that matters is height, not variety.',
    '',
    '| Step | Command | Note |',
    '| --- | --- | --- |',
    '| One | `make setup` | installs |',
    '| Two | `make build` | builds |',
    '',
    '```bash',
    `echo "section ${index + 1}"`,
    '```',
    ''
  ].join('\n')
).join('\n');

const DOC = [
  '# Policy check',
  '',
  'Inline maths $E = mc^2$ pulls the KaTeX chunk, and an image is a data URL:',
  '',
  '![dot](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7)',
  '',
  '```mermaid',
  'graph LR',
  '  A[Write] --> B[Render]',
  '```',
  '',
  '---',
  '',
  '# Second slide',
  '',
  'Text after a slide break.',
  '',
  FILLER
].join('\n');

const violations = (page) => page.evaluate(() => window.__cspViolations || []);

const runCommand = async (page, needle) => {
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyK');
  await page.keyboard.up('Control');
  // The palette paints its items on open; wait for one to exist rather than for a duration.
  await page
    .waitForFunction(
      () =>
        document.querySelectorAll('#palette .sheet__item, #palette-list .sheet__item').length > 0,
      { timeout: 10000 }
    )
    .catch(() => {});
  const clicked = await page.evaluate((text) => {
    const item = [...document.querySelectorAll('#palette .sheet__item')].find((el) =>
      el.textContent.toLowerCase().includes(text.toLowerCase())
    );
    if (!item) return false;
    item.click();
    return true;
  }, needle);
  if (!clicked) {
    await page.keyboard.press('Escape');
  }
  await sleep(600);
  return clicked;
};

export const suite = {
  name: 'content security policy',
  async run() {
    const checks = [];
    const outDir = await mkdtemp(join(tmpdir(), 'markbeam-csp-'));
    let server = null;
    let browser = null;

    try {
      const headers = await headersFromVercelConfig();
      const policy = headers['Content-Security-Policy'] || '';

      await buildTo(outDir);

      // ---------- the hash in the policy matches the script in the build ----------

      /*
       * The pre-paint theme script is inline and must stay inline (CLAUDE.md), so `script-src`
       * carries its hash rather than `'unsafe-inline'`. Edit that script without updating the
       * policy and the browser blocks it: no error a user would report, just the wrong theme
       * on every reload. Recomputing it from the built page is the only check that catches it.
       */
      const built = await readFile(join(outDir, 'index.html'), 'utf8');
      const inline = [...built.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
      const hashes = inline.map(
        (body) => `sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}`
      );

      checks.push({
        name: 'every inline script in the build is hashed in the policy',
        pass: inline.length > 0 && hashes.every((hash) => policy.includes(hash)),
        detail:
          inline.length === 0
            ? 'no inline script found in the built page'
            : `${inline.length} inline script(s): ${hashes.map((h) => (policy.includes(h) ? `${h.slice(0, 22)}… ok` : `${h} MISSING`)).join(', ')}`
      });

      const started = await serve(outDir, headers);
      server = started.server;
      const origin = `http://127.0.0.1:${started.port}`;

      browser = await puppeteer.launch({
        executablePath: CHROME,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1400,900'],
        protocolTimeout: 600000,
        defaultViewport: { width: 1400, height: 900 }
      });

      const page = await browser.newPage();
      const consoleErrors = [];
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
      await page.evaluateOnNewDocument(COLLECT);

      // ---------- the policy is actually served ----------

      const response = await page.goto(origin, { waitUntil: 'networkidle2', timeout: 60000 });
      const served = response.headers()['content-security-policy'] || '';

      checks.push({
        name: 'the response carries a Content-Security-Policy',
        // Without this the suite would pass against a build with no policy at all: no policy
        // means no violations either, and every check below would be vacuously green.
        pass: served.includes('script-src') && served.includes("default-src 'self'"),
        detail: served ? `${served.length} chars: ${served.slice(0, 90)}…` : 'no CSP header served'
      });

      // ---------- the app boots under it ----------

      const booted = await page
        .waitForFunction(() => !!document.querySelector('#editor .monaco-editor'), {
          timeout: 40000
        })
        .then(() => true)
        .catch(() => false);

      checks.push({
        name: 'Monaco loads from the CDN under the policy',
        // The one off-origin script the app has. A missing cdn.jsdelivr.net in script-src is
        // not a degraded editor — it is no editor at all.
        pass: booted === true,
        detail: booted ? 'editor present' : 'no editor: script-src likely blocks the CDN'
      });

      // ---------- the lazy paths, each of which loads something new ----------

      await page.evaluate(() => {
        const el = document.querySelector('#editor');
        if (el) el.click();
      });
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyA');
      await page.keyboard.up('Control');
      await page.keyboard.type(DOC, { delay: 3 });
      // Three lazy paths at once — mermaid, KaTeX, the data: image. Wait for all three rather
      // than for however long the slowest of them happened to take on one machine.
      await page
        .waitForFunction(
          () =>
            document.querySelectorAll('#output .mermaid svg').length >= 1 &&
            document.querySelectorAll('#output .katex').length >= 1 &&
            document.querySelectorAll('#output img[src^="data:"]').length >= 1,
          { timeout: 30000 }
        )
        .catch(() => {});

      const rendered = await page.evaluate(() => ({
        mermaid: document.querySelectorAll('#output .mermaid svg').length,
        katex: document.querySelectorAll('#output .katex').length,
        image: document.querySelectorAll('#output img[src^="data:"]').length
      }));

      checks.push({
        name: 'mermaid, KaTeX and a data: image all render',
        pass: rendered.mermaid >= 1 && rendered.katex >= 1 && rendered.image >= 1,
        detail: `mermaid svg=${rendered.mermaid}, katex=${rendered.katex}, data image=${rendered.image}`
      });

      // Custom preview CSS is injected as a <style> tag — the reason style-src needs
      // 'unsafe-inline', and worth proving rather than assuming.
      await runCommand(page, 'Custom preview CSS');
      await sleep(400);
      await page.evaluate(() => {
        const area = document.querySelector('#style-input');
        if (!area) return;
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value'
        ).set;
        setter.call(area, 'h1 { color: rgb(200, 0, 100); }');
        area.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#style-form')?.requestSubmit();
      });
      await sleep(900);

      const userCss = await page.evaluate(() => {
        const heading = document.querySelector('#output h1');
        return {
          applied: heading ? getComputedStyle(heading).color : null,
          sheet: !!document.getElementById('markbeam-user-css')
        };
      });

      checks.push({
        name: 'a user stylesheet is injected and applies',
        pass: userCss.sheet === true && userCss.applied === 'rgb(200, 0, 100)',
        detail: `sheet=${userCss.sheet}, colour=${userCss.applied}`
      });

      /*
       * PDF export: the heaviest path, and the one where a production-only failure shows up as
       * a blank document rather than an error — a CSP directive the dev server never applies,
       * or a stylesheet the clone had not applied when it was painted (T97).
       *
       * jsPDF also encodes small scratch canvases, so a real page is a wide one.
       */
      const exportPages = async (command) => {
        await page.evaluate(() => {
          window.__pdfPages = [];
        });
        await runCommand(page, command);
        for (let i = 0; i < 120; i += 1) {
          await sleep(1000);
          const done = await page.evaluate(
            () =>
              !document.querySelector('#export-button')?.disabled && window.__pdfPages.length > 0
          );
          if (done) break;
        }
        return page.evaluate(() => window.__pdfPages.filter((entry) => entry.width > 400));
      };

      const pdfPages = await exportPages('Export as PDF');
      const blankPdfPages = pdfPages.filter((entry) => entry.ink < 1);

      checks.push({
        name: 'PDF export runs to completion under the policy',
        pass: pdfPages.length > 0,
        detail: `${pdfPages.length} rasterised page(s)`
      });

      checks.push({
        // The check the old page count could not make: every page of a multi-band export
        // carries ink. A blank page here is a PDF that downloads perfectly and is empty.
        name: 'and every exported page carries ink',
        pass: pdfPages.length > 0 && blankPdfPages.length === 0,
        detail: `ink per page: ${pdfPages.map((entry) => entry.ink).join(', ') || 'none'}`
      });

      const slidePages = await exportPages('Export slides as PDF');
      const blankSlides = slidePages.filter((entry) => entry.ink < 1);

      checks.push({
        name: 'slide export runs to completion under the policy',
        pass: slidePages.length > 0,
        detail: `${slidePages.length} rasterised slide(s)`
      });

      checks.push({
        name: 'and every exported slide carries ink',
        pass: slidePages.length > 0 && blankSlides.length === 0,
        detail: `ink per slide: ${slidePages.map((entry) => entry.ink).join(', ') || 'none'}`
      });

      // A share link is the reason this policy exists: the document in it was written by
      // somebody else. Round-tripping one proves the receiving path works under the CSP.
      await runCommand(page, 'Copy share link');
      await sleep(600);
      const shareUrl = await page.evaluate(() => window.__copied);
      let shared = null;
      if (shareUrl) {
        const target = new globalThis.URL(shareUrl);
        await page.goto(`${origin}/${target.hash}`, { waitUntil: 'networkidle2' });
        await page
          .waitForFunction(() => !!document.querySelector('#editor .monaco-editor'), {
            timeout: 40000
          })
          .catch(() => {});
        await page
          .waitForFunction(
            () => (document.querySelector('#output')?.textContent || '').includes('Policy check'),
            { timeout: 20000 }
          )
          .catch(() => {});
        shared = await page.evaluate(() =>
          (document.querySelector('#output')?.textContent || '').includes('Policy check')
        );
      }

      checks.push({
        name: 'a shared document opens under the policy',
        pass: shared === true,
        detail: shareUrl ? `restored=${shared}` : 'no share link produced'
      });

      // ---------- and nothing tripped it ----------

      const found = await violations(page);
      checks.push({
        name: 'no directive was violated by any of that',
        pass: found.length === 0,
        detail: found.length
          ? found
              .slice(0, 4)
              .map((v) => `${v.where}: ${v.directive} blocked ${v.blocked || v.sample}`)
              .join(' | ')
          : 'zero violations across boot, mermaid, KaTeX, images, user CSS, both exports (page and export clone) and a share link'
      });

      const cspConsole = consoleErrors.filter((text) => /content security policy/i.test(text));
      checks.push({
        name: 'and the console is clear of CSP complaints',
        pass: cspConsole.length === 0,
        detail: cspConsole[0] || `${consoleErrors.length} unrelated console error(s)`
      });
    } catch (error) {
      checks.push({
        name: 'the CSP suite ran',
        pass: false,
        detail: `${error.message}`
      });
    } finally {
      if (browser) await browser.close().catch(() => {});
      if (server) await new Promise((resolve) => server.close(resolve));
      await rm(outDir, { recursive: true, force: true }).catch(() => {});
    }

    return checks;
  }
};
