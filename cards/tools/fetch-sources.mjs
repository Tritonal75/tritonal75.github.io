#!/usr/bin/env node
// Downloads each card's official source pages and writes readable text
// versions of them, ready to be compared with the card files during a refresh.
//
//   node cards/tools/fetch-sources.mjs <output-dir> [card-id ...]
//
// For every source URL it writes, under <output-dir>/<card-id>/:
//   N.html           the page as served
//   N.page.txt       the visible text, one block per line
//   N.embedded.txt   text held in the page's scripts (Amex and Chase keep most terms there)
//   N.rendered.txt   the text after the page's scripts have run, when Playwright is installed
//
// It changes nothing in the repository. Exit code 1 means at least one page
// could not be fetched or looks like an error page.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
// Pages that answer 200 but say the content has moved or gone. Only the title and
// headings are checked: card terms themselves use phrases like "no longer available".
const ERROR_PAGE = /couldn.t find|not found|no longer available|page (is )?unavailable|error 404/i;

/** True when the page's title or a main heading says the content is missing. */
export function looksLikeErrorPage(html) {
  const headings = [...html.matchAll(/<(title|h1)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((match) => match[2]);
  return headings.some((heading) => ERROR_PAGE.test(decodeEntities(stripTags(heading))));
}

const dataDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const readJson = (...parts) => JSON.parse(readFileSync(join(dataDir, ...parts), 'utf8'));

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', reg: '®', trade: '™' };
function decodeEntities(text) {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match);
}

const stripTags = (html) => html.replace(/<[^>]+>/g, ' ');

/** Visible text: scripts and styles removed, one block element per line, duplicates dropped. */
export function pageText(html) {
  const text = decodeEntities(
    stripTags(
      html
        .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<\/(p|li|h\d|div|tr|td|th|section|dd|dt)>/gi, '\n'),
    ),
  );
  const seen = new Set();
  return text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 3 && !seen.has(line) && seen.add(line))
    .join('\n');
}

/** Text held inside script tags, with JSON escaping undone and split into readable lines. */
export function embeddedText(html) {
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1]);
  const decoded = scripts
    .join('\n')
    .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\+"/g, '"')
    .replace(/\\+n/g, ' ');
  // Decoding twice handles markup that was escaped once for HTML and again for JSON.
  const text = decodeEntities(decodeEntities(stripTags(decoded)));
  const seen = new Set();
  return text
    .split(/"\s*[,:\]}]+\s*[[{]*\s*"?/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    // Keep sentences and labels; drop identifiers, URLs and other machine values.
    .filter((line) => line.length > 12 && /[a-z] [a-z]/i.test(line) && !/^https?:|^\//.test(line))
    .filter((line) => !seen.has(line) && seen.add(line))
    .join('\n');
}

function download(url, file) {
  // curl is used because it follows the proxy and certificate settings of the machine it runs on.
  const report = execFileSync(
    'curl',
    ['-sS', '-L', '--compressed', '-m', '90', '-A', USER_AGENT, '-H', 'Accept-Language: en-US,en', '-o', file, '-w', '%{http_code} %{url_effective}', url],
    { encoding: 'utf8' },
  );
  const [status, finalUrl] = report.trim().split(' ');
  return { status: Number(status), finalUrl };
}

async function openBrowser() {
  try {
    const { chromium } = createRequire(import.meta.url)('playwright');
    return await chromium.launch();
  } catch {
    return null;
  }
}

async function renderedText(browser, url) {
  const page = await browser.newPage({ userAgent: USER_AGENT });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(8000);
    return await page.evaluate(() => document.body.innerText);
  } finally {
    await page.close();
  }
}

async function main() {
  const [outArg, ...onlyIds] = process.argv.slice(2);
  if (!outArg) {
    console.error('Usage: node cards/tools/fetch-sources.mjs <output-dir> [card-id ...]');
    process.exit(2);
  }
  const outDir = resolve(outArg);
  const known = readJson('index.json').cards;
  const unknown = onlyIds.filter((id) => !known.includes(id));
  if (unknown.length > 0) {
    console.error(`Unknown card id(s): ${unknown.join(', ')}`);
    process.exit(2);
  }
  const ids = onlyIds.length > 0 ? onlyIds : known;

  const browser = await openBrowser();
  if (!browser) console.log('Playwright is not available: skipping rendered text.');
  let problems = 0;

  for (const id of ids) {
    const card = readJson('cards', `${id}.json`);
    const cardDir = join(outDir, id);
    mkdirSync(cardDir, { recursive: true });

    for (const [index, source] of card.sources.entries()) {
      const base = join(cardDir, String(index + 1));
      const note = [];
      let status = 0;
      try {
        const result = download(source.url, `${base}.html`);
        status = result.status;
        if (result.finalUrl !== source.url) note.push(`redirected to ${result.finalUrl}`);
      } catch (error) {
        note.push(`fetch failed: ${String(error.stderr || error.message).trim().split('\n').pop()}`);
      }

      if (status === 200 && source.url.toLowerCase().endsWith('.pdf')) {
        note.push('PDF: read it directly');
      } else if (status === 200) {
        const html = readFileSync(`${base}.html`, 'utf8');
        const visible = pageText(html);
        writeFileSync(`${base}.page.txt`, visible);
        writeFileSync(`${base}.embedded.txt`, embeddedText(html));
        if (looksLikeErrorPage(html)) {
          status = 0;
          note.push('answers 200 but reads like an error page: the link has probably moved');
        } else if (browser) {
          try {
            writeFileSync(`${base}.rendered.txt`, await renderedText(browser, source.url));
          } catch (error) {
            note.push(`could not render: ${error.message.split('\n')[0]}`);
          }
        }
      }

      const ok = status === 200;
      if (!ok) problems += 1;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${id} [${index + 1}] ${source.url}${note.length ? ` (${note.join('; ')})` : ''}`);
    }
  }

  await browser?.close();
  console.log(`\nSaved under ${outDir}. ${problems === 0 ? 'All pages fetched.' : `${problems} page(s) need attention.`}`);
  process.exit(problems === 0 ? 0 : 1);
}

// Only run when called as a script, so the tests can import the text helpers.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
