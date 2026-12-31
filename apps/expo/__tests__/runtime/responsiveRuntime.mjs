// Local, synthetic-only responsive runtime check of the mounted read-only web routes.
//
// What it does: serves an already-exported Expo web build and a fake API from ONE loopback server, drives a separate
// headless Chrome (its own throwaway profile, all non-loopback hosts blocked) over the DevTools protocol, and records
// real layout, keyboard-focus and screenshot evidence at 320, 390 and 1280 CSS pixels.
// What it is not: a native, simulator, device, screen-reader or contrast test, and it never touches live services.
//
// Usage (the build must have been exported with EXPO_PUBLIC_API_URL=http://127.0.0.1:<port>):
//   node responsiveRuntime.mjs --dist <exportDir> --out <evidenceDir> [--port 47321] [--chrome <path>] [--scheme light|dark]
//     [--member read|write] [--gate on|off] [--ledger full|masked] [--only orders,products,...]
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { join, normalize, resolve, extname } from 'node:path';

import { answerApiRequest, ORDER_ID, WORKSPACE_ID } from './runtimeFixtures.ts';

const DEFAULT_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const VIEWPORTS = [
  { width: 320, height: 640, mobile: true },
  { width: 390, height: 844, mobile: true },
  { width: 768, height: 1024, mobile: true },
  { width: 1280, height: 800, mobile: false },
];
const ROUTES = [
  { name: 'orders', path: '/orders', expectText: 'ORD-000101' },
  { name: 'orderDetail', path: `/orders/${ORDER_ID}`, expectText: 'TEST-ONLY Linen shirt' },
  { name: 'products', path: '/products', expectText: 'TEST-ONLY Linen shirt' },
  { name: 'inventory', path: '/inventory', expectText: 'LIN-BLU-M' },
  { name: 'customers', path: '/customers', expectText: 'TEST-ONLY Asha Buyer' },
  { name: 'members', path: '/members', expectText: 'TEST-ONLY Owner' },
  { name: 'account', path: '/account-settings', expectText: 'member@example.test' },
];
// Products and Inventory states reached by real clicks, then probed for affordances that must be present or absent.
const STATE_ROUTES = [
  {
    name: 'productsDrilldown',
    path: '/products',
    expectText: 'TEST-ONLY Linen shirt',
    steps: [{ click: 'View variants for TEST-ONLY Linen shirt', expectText: 'SKU: LIN-BLU-M' }],
  },
  {
    name: 'inventoryDetail',
    path: '/inventory',
    expectText: 'LIN-BLU-M',
    steps: [{ click: 'TEST-ONLY Linen shirt, Blue / M', expectText: 'View history' }],
  },
  {
    name: 'inventoryHistory',
    path: '/inventory',
    expectText: 'LIN-BLU-M',
    steps: [{ click: 'View all stock history', expectText: 'On hand change: -2' }],
  },
];
// Text or accessible names whose presence is recorded on every page, so a write affordance cannot appear unnoticed.
const PROBES = [
  'Add product',
  'Adjust stock',
  'View history',
  'Recorded by:',
  'Order: ORD',
  'Note:',
];
const MAX_TAB_STOPS = 60;
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

/** Reads one `--name value` command-line option, falling back to a default. */
function readOption(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

/** Pauses for the given number of milliseconds. */
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Maps a request path to the exported static file that serves it, or undefined when there is none. */
function resolveStaticFile(distDirectory, pathname) {
  const clean = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  const candidates = [clean, `${clean}.html`, join(clean, 'index.html')];
  if (/^\/orders\/[^/]+$/.test(clean)) candidates.push('/orders/[orderId].html');
  for (const candidate of candidates) {
    const file = resolve(distDirectory, `.${candidate}`);
    if (file.startsWith(distDirectory) && existsSync(file) && statSync(file).isFile()) return file;
  }
  return undefined;
}

/** Starts the one loopback server: static build files plus fixture API answers; unknown API calls are logged and refused. */
function startFixtureServer(distDirectory, port, apiLog, fixtureOptions) {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
    if (pathname.startsWith('/api/')) {
      const body = answerApiRequest(request.method ?? 'GET', pathname, fixtureOptions);
      apiLog.push({ method: request.method, path: pathname, answered: body !== undefined });
      response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(body ?? { error: { code: 'not_found', message: 'No synthetic fixture.' } })
      );
      return;
    }
    const file = resolveStaticFile(distDirectory, pathname);
    if (!file) {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
      return;
    }
    response.writeHead(200, {
      'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
    });
    createReadStream(file).pipe(response);
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => done(server));
  });
}

/** Launches headless Chrome with a throwaway profile and every non-loopback host blocked; returns the child and its DevTools port. */
async function launchChrome(chromePath, profileDirectory) {
  const child = spawn(
    chromePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDirectory}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-component-update',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );
  const portFile = join(profileDirectory, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (existsSync(portFile)) {
      const [port] = readFileSync(portFile, 'utf8').split('\n');
      return { child, port: Number(port) };
    }
    await sleep(100);
  }
  child.kill();
  throw new Error('Chrome did not publish a DevTools port.');
}

/** Opens a DevTools protocol connection and returns a `send(method, params)` function for the one attached page. */
async function connectToPage(port) {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = fail;
  });
  const pending = new Map();
  let nextId = 1;
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.fail(new Error(message.error.message));
    else waiter.done(message.result);
  };
  const sendRaw = (method, params = {}, sessionId) =>
    new Promise((done, fail) => {
      const id = nextId;
      nextId += 1;
      pending.set(id, { done, fail });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const { targetId } = await sendRaw('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await sendRaw('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => sendRaw(method, params, sessionId);
  await send('Page.enable');
  await send('Runtime.enable');
  return { send, close: () => socket.close() };
}

/** Evaluates an expression in the page and returns its JSON value, throwing on an in-page exception. */
async function evaluate(send, expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
}

/** In-page helper source: describes one element by tag, role, accessible-name approximation and geometry. */
const DESCRIBE_SOURCE = `
  const nameOf = (el) => {
    const labelledBy = el.getAttribute('aria-labelledby');
    const fromIds = labelledBy ? labelledBy.split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ') : '';
    return (el.getAttribute('aria-label') || fromIds || el.getAttribute('alt') || el.getAttribute('title') ||
      el.getAttribute('placeholder') || el.innerText || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
  };
  const describe = (el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role'),
      tabindex: el.getAttribute('tabindex'),
      isHiddenOrUnrendered: !isVisible(el),
      name: nameOf(el),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      left: Math.round(rect.left),
      right: Math.round(rect.right),
      top: Math.round(rect.top),
      inViewport: rect.right > 0 && rect.left < innerWidth,
      focusRing: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 ? 'outline' :
        (style.boxShadow && style.boxShadow !== 'none' ? 'boxShadow' : 'none'),
    };
  };
  const isVisible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    for (let node = el; node; node = node.parentElement) {
      if (node.getAttribute('aria-hidden') === 'true' || getComputedStyle(node).display === 'none') return false;
    }
    return true;
  };
`;

/** Gathers layout facts for the current page: overflow, unnamed focusables, small targets and heading order. */
async function collectLayout(send) {
  return evaluate(
    send,
    `(() => { ${DESCRIBE_SOURCE}
      const focusables = [...document.querySelectorAll('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"]),[role=button],[role=tab],[role=link]')]
        .filter(isVisible).map(describe);
      return {
        innerWidth, scrollWidth: document.documentElement.scrollWidth,
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
        offscreenFocusables: focusables.filter((f) => f.right > innerWidth + 1 || f.left < -1).length,
        focusableCount: focusables.length,
        unnamedFocusables: focusables.filter((f) => !f.name),
        under24Targets: focusables.filter((f) => f.width < 24 || f.height < 24).length,
        under44Targets: focusables.filter((f) => f.width < 44 || f.height < 44).length,
        under44Examples: focusables.filter((f) => f.width < 44 || f.height < 44).slice(0, 6)
          .map((f) => f.name + ' ' + f.width + 'x' + f.height),
        headings: [...document.querySelectorAll('h1,h2,h3,h4,[role=heading]')].filter(isVisible)
          .map((h) => ({ tag: h.tagName, role: h.getAttribute('role'), level: h.getAttribute('aria-level'), text: nameOf(h) })),
        landmarks: [...document.querySelectorAll('main,nav,header,[role=main],[role=navigation],[role=banner]')].filter(isVisible)
          .map((l) => l.getAttribute('role') || l.tagName.toLowerCase()),
        dialogs: [...document.querySelectorAll('[role=dialog],[aria-modal=true]')].length,
        lang: document.documentElement.lang,
        title: document.title,
      };
    })()`
  );
}

/** Presses Tab through the page like a keyboard user and records each stop, until focus returns to the body or repeats. */
async function walkTabOrder(send) {
  await evaluate(
    send,
    `document.activeElement && document.activeElement.blur(); document.body.setAttribute('tabindex', '-1'); document.body.focus(); document.body.removeAttribute('tabindex'); document.body.blur(); window.scrollTo(0, 0); true`
  );
  const stops = [];
  for (let step = 0; step < MAX_TAB_STOPS; step += 1) {
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Tab',
      code: 'Tab',
      windowsVirtualKeyCode: 9,
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Tab',
      code: 'Tab',
      windowsVirtualKeyCode: 9,
    });
    const stop = await evaluate(
      send,
      `(() => { ${DESCRIBE_SOURCE}
        const el = document.activeElement;
        return !el || el === document.body ? null : { ...describe(el), focusVisible: el.matches(':focus-visible') };
      })()`
    );
    if (!stop) break;
    const key = `${stop.tag}|${stop.role}|${stop.name}|${stop.left}|${stop.top}`;
    if (stops.some((previous) => previous.key === key)) break;
    stops.push({ ...stop, key });
  }
  return stops;
}

/** Clicks the first visible control whose accessible name or text starts with the label, using real mouse events. */
async function clickByLabel(send, label) {
  const point = await evaluate(
    send,
    `(() => {
      const candidates = [...document.querySelectorAll('[aria-label],button,[role=button],[role=tab],a')];
      const target = candidates.find((el) => {
        const rect = el.getBoundingClientRect();
        const name = (el.getAttribute('aria-label') || el.innerText || '').trim();
        return rect.width > 0 && rect.height > 0 && name.startsWith(${JSON.stringify(label)});
      });
      if (!target) return null;
      target.scrollIntoView({ block: 'center' });
      const rect = target.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`
  );
  if (!point) return false;
  const base = { x: point.x, y: point.y, button: 'left', clickCount: 1 };
  await send('Input.dispatchMouseEvent', { ...base, type: 'mouseMoved' });
  await send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed' });
  await send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' });
  return true;
}

/** Records which probe strings are present in the visible text or in any accessible name on the page. */
async function readProbes(send) {
  return evaluate(
    send,
    `(() => {
      const text = document.body.innerText;
      const names = [...document.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label'));
      return Object.fromEntries(${JSON.stringify(PROBES)}.map((probe) => [
        probe, text.includes(probe) || names.some((name) => name.includes(probe)),
      ]));
    })()`
  );
}

/** Waits until the page shows the expected text, or reports what it showed instead. */
async function waitForText(send, text, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(send, `document.body.innerText.includes(${JSON.stringify(text)})`))
        return true;
    } catch {
      // The page is between documents while it navigates; poll again.
    }
    await sleep(250);
  }
  return false;
}

/** Captures a PNG of the current viewport and returns its path. */
async function capture(send, outDirectory, name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const file = join(outDirectory, `${name}.png`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  return file;
}

/** Runs the whole check and writes `evidence.json` plus one screenshot per route and width. */
async function main() {
  const dist = resolve(readOption('dist', ''));
  const out = resolve(readOption('out', ''));
  const port = Number(readOption('port', '47321'));
  const chromePath = readOption('chrome', DEFAULT_CHROME);
  const scheme = readOption('scheme', 'light');
  const fixtureOptions = {
    member: readOption('member', 'read'),
    gate: readOption('gate', 'off'),
    ledger: readOption('ledger', 'full'),
  };
  const routes = [...ROUTES, ...STATE_ROUTES].filter(
    (route) => !readOption('only', '') || readOption('only', '').split(',').includes(route.name)
  );
  if (!existsSync(join(dist, 'index.html')))
    throw new Error('--dist must be an exported Expo web build.');
  mkdirSync(join(out, 'shots'), { recursive: true });

  const apiLog = [];
  const server = await startFixtureServer(dist, port, apiLog, fixtureOptions);
  const chrome = await launchChrome(chromePath, join(out, 'profile'));
  const page = await connectToPage(chrome.port);
  const results = [];
  try {
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: scheme }],
    });
    for (const viewport of VIEWPORTS) {
      await page.send('Emulation.setDeviceMetricsOverride', {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 1,
        mobile: viewport.mobile,
      });
      for (const route of routes) {
        await page.send('Page.navigate', { url: `http://127.0.0.1:${port}${route.path}` });
        const loaded = await waitForText(page.send, route.expectText, 20000);
        let stepsWorked = true;
        for (const step of route.steps ?? []) {
          const clicked = await clickByLabel(page.send, step.click);
          stepsWorked =
            clicked && (await waitForText(page.send, step.expectText, 10000)) && stepsWorked;
        }
        await sleep(400);
        const probes = await readProbes(page.send);
        const layout = await collectLayout(page.send);
        const tabOrder = await walkTabOrder(page.send);
        const shot = await capture(
          page.send,
          join(out, 'shots'),
          `${route.name}-${viewport.width}`
        );
        const bodyText = await evaluate(page.send, 'document.body.innerText.slice(0, 400)');
        results.push({
          route: route.name,
          width: viewport.width,
          loaded,
          stepsWorked,
          probes,
          layout,
          tabOrder,
          shot,
          bodyText,
        });
      }
    }
  } finally {
    page.close();
    chrome.child.kill();
    server.close();
  }
  const evidence = {
    scheme,
    fixtureOptions,
    workspaceId: WORKSPACE_ID,
    viewports: VIEWPORTS,
    results,
    apiLog,
  };
  writeFileSync(join(out, 'evidence.json'), JSON.stringify(evidence, null, 2));
  process.stdout.write(
    `wrote ${join(out, 'evidence.json')} (${results.length} route/width checks, ${apiLog.length} API calls)\n`
  );
}

main().then(
  () => process.exit(0),
  (error) => {
    process.stderr.write(`${error.stack ?? error}\n`);
    process.exit(1);
  }
);
