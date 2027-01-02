/**
 * ui-smoke.mjs — اختبار الواجهة الحقيقية في متصفح (Edge المثبّت، بلا تنزيل
 * متصفحات) على بيئة معزولة: خادم Django على 8001 بقاعدة مؤقتة + Vite على 5180.
 * يمر بنفس كود المتصفح الذي يستخدمه الموظف.
 *
 *   node scripts/ui-smoke.mjs            (من مجلد frontend)
 *   HEADED=1 node scripts/ui-smoke.mjs   لمشاهدة المتصفح
 *
 * كل حساب في سياق متصفح مستقل (= جهاز مستقل).
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const PY = path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const API_PORT = 8001;
const UI_PORT = 5180;
const UI = `http://localhost:${UI_PORT}`;
const ARTIFACTS = process.env.UI_SMOKE_ARTIFACTS ?? mkdtempSync(path.join(tmpdir(), 'ui-smoke-art-'));

// Playwright + headless Edge opens an empty page for every download (also on
// a minimal page — not the app), and closing the browser then rejects that
// page's pending navigation. Only that specific rejection is ignored.
process.on('unhandledRejection', (err) => {
  if (err && err.name === 'TargetClosedError') return;
  throw err;
});

const results = [];
const serverLog = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const section = (t) => console.log(`\n== ${t} ==`);

// ---------------------------------------------------------------------------
// البيئة المعزولة
// ---------------------------------------------------------------------------

const work = mkdtempSync(path.join(tmpdir(), 'ui-smoke-'));
// بريد خارجي: Brevo وهمي محلي يسجّل ما يُرسَل (لا يخرج بريد حقيقي من الاختبار).
const MAIL_DOMAIN = 'm3had-system.test';
const BREVO_PORT = 8098;
const TASKS_PORT = 8097; // «صرخة – المهام» الوهمي: بيشتغل وقت فحصه بس، وباقي الوقت الإرسال بيترفض فورًا
const brevoCalls = [];
const env = {
  ...process.env,
  // UI_SMOKE_DATABASE_URL: run against a real PostgreSQL as the restricted
  // runtime role (migrated + grants.sql applied beforehand) — catches what
  // SQLite cannot, e.g. FOR UPDATE on append-only tables.
  DATABASE_URL: process.env.UI_SMOKE_DATABASE_URL ?? `sqlite:///${path.join(work, 'db.sqlite3').replace(/\\/g, '/')}`,
  ENCRYPTED_BLOB_ROOT: path.join(work, 'blobs'),
  DEV_EXTRA_CORS_ORIGINS: UI,
  EXTERNAL_MAIL_DOMAIN: MAIL_DOMAIN,
  BREVO_API_KEY: 'ui-smoke-key',
  BREVO_API_BASE: `http://127.0.0.1:${BREVO_PORT}`,
  // «صرخة – المهام»: السيرفر الوهمي بيرد كأن نظام المهام واقف (503)، فيظهر التنبيه.
  TASKS_SYNC_URL: `http://127.0.0.1:${TASKS_PORT}/api/staff-sync/`,
  TASKS_SYNC_TOKEN: 'ui-smoke-tasks',
  // كل دخول من متصفح جديد يحتاج كود المسؤول — كما في الإنتاج.
  LOGIN_NEW_DEVICE_APPROVAL: '1',
  SUPPORT_WHATSAPP: '0500000001',
  PYTHONWARNINGS: 'ignore',
};
const children = [];

function run(cmd, args, opts) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { ...opts, stdio: 'ignore' });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} → ${code}`))));
  });
}

function start(cmd, args, opts) {
  const { log, ...rest } = opts;
  const p = spawn(cmd, args, {
    ...rest,
    stdio: log ? ['ignore', 'pipe', 'pipe'] : 'ignore',
    shell: process.platform === 'win32' && cmd === 'npx',
  });
  children.push(p);
  return p;
}

async function waitFor(url, accept) {
  for (let i = 0; i < 90; i++) {
    try {
      const r = await fetch(url);
      if (accept(r.status)) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timeout waiting for ${url}`);
}

async function portBusy(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`);
    return true;
  } catch {
    return false;
  }
}

/** مثل أنبوب Postfix: يمرر رسالة خام على stdin لأمر التسليم ويعيد كود الخروج. */
function deliverMail(raw, recipient) {
  return new Promise((resolve) => {
    const p = spawn(PY, ['manage.py', 'ingest_external_mail', '--recipient', recipient], {
      cwd: path.join(ROOT, 'backend'),
      env,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    p.on('exit', (code) => resolve(code));
    p.stdin.end(raw);
  });
}

/** كود الدخول المعلّق كما يراه root على الخادم (manage.py login_codes). */
function consoleCode(username) {
  return new Promise((resolve) => {
    let out = '';
    const p = spawn(PY, ['manage.py', 'login_codes', '--user', username], { cwd: path.join(ROOT, 'backend'), env });
    p.stdout.on('data', (d) => (out += d));
    p.on('exit', () => resolve((out.match(/\t(\d{6})\t/) ?? [])[1] ?? ''));
  });
}

function runPython(code) {
  return run(PY, ['manage.py', 'shell', '-c', code], { cwd: path.join(ROOT, 'backend'), env });
}

function startBrevoMock() {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      brevoCalls.push({ url: req.url, headers: req.headers, json: body ? JSON.parse(body) : null });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ messageId: '<mock@brevo>' }));
    });
  });
  server.listen(BREVO_PORT, '127.0.0.1');
  server.unref(); // لا يُبقي العملية حيّة إن توقف السيناريو مبكرًا
  return server;
}

async function setup() {
  // لا نستخدم خادمًا لم نشغّله نحن (قد يكون بإعدادات أخرى).
  for (const port of [API_PORT, UI_PORT]) {
    if (await portBusy(port)) throw new Error(`port ${port} is already in use — stop that process first`);
  }
  const backend = path.join(ROOT, 'backend');
  await run(PY, ['manage.py', 'migrate', '-v', '0'], { cwd: backend, env });
  await run(PY, ['manage.py', 'seed_demo'], { cwd: backend, env });
  const server = start(PY, ['manage.py', 'runserver', `127.0.0.1:${API_PORT}`, '--noreload'], { cwd: backend, env, log: true });
  // آخر سطور سجل الخادم تُطبع عند الفشل (traceback الأخطاء 500).
  const keep = (buf) => {
    serverLog.push(...String(buf).split('\n'));
    if (serverLog.length > 400) serverLog.splice(0, serverLog.length - 400);
  };
  server.stdout?.on('data', keep);
  server.stderr?.on('data', keep);
  if (process.env.TRACE_REFRESH) {
    const t0 = Date.now();
    const onData = (buf) => {
      for (const line of String(buf).split('\n')) {
        if (/\/api\/v1\//.test(line)) console.log(`    [server +${((Date.now() - t0) / 1000).toFixed(3)}] ${line.trim()}`);
      }
    };
    server.stdout?.on('data', onData);
    server.stderr?.on('data', onData);
  }
  start('npx', ['vite', '--port', String(UI_PORT), '--strictPort'], {
    cwd: path.join(ROOT, 'frontend'),
    env: { ...env, VITE_API_BASE_URL: `http://localhost:${API_PORT}/api/v1` },
  });
  await waitFor(`http://127.0.0.1:${API_PORT}/api/v1/users/me/`, (s) => s === 401);
  await waitFor(UI, (s) => s === 200);
}

function teardown() {
  for (const p of children) {
    try {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
      else p.kill('SIGTERM');
    } catch {
      // already gone
    }
  }
  if (process.env.KEEP_WORK) console.log(`work dir kept: ${work}`);
  else setTimeout(() => rmSync(work, { recursive: true, force: true }), 1500);
}

// ---------------------------------------------------------------------------
// خطوات الواجهة
// ---------------------------------------------------------------------------

async function newDevice(browser, username, password, options = {}) {
  const { keepCodeScreen = false, ...contextOptions } = options;
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1440, height: 900 }, ...contextOptions });
  const page = await context.newPage();
  page.errors = [];
  page.on('console', (m) => m.type() === 'error' && !/401 \(Unauthorized\)/.test(m.text()) && page.errors.push(m.text()));
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('response', (r) => r.status() === 404 && page.errors.push(`404 ${new URL(r.url()).pathname}`));
  if (process.env.TRACE_REFRESH) {
    page.on('response', async (r) => {
      if (!r.url().includes('/auth/refresh/')) return;
      const sent = (await r.request().allHeaders())['cookie'] ?? '';
      console.log(`    [refresh ${username}] t=${new Date().toISOString().slice(17, 23)} cookie-sent=${/refresh_token=\w/.test(sent)} status=${r.status()} req-cookie=${(sent.match(/refresh_token=([^;]+)/) ?? [])[1] ?? '-'} body=${(await r.text().catch(() => '')).slice(0, 40)} set=${((await r.allHeaders())['set-cookie'] ?? '-').slice(0, 60)}`);
    });
  }
  await page.goto(`${UI}/login`);
  await page.fill('#username', username);
  await page.fill('#password', password);
  await page.click('button[type="submit"]');
  // متصفح جديد: يختار أين يُرسل الكود (هنا: للمسؤول)، ثم الكود (يُقرأ هنا من أمر الخادم؛
  // القسم 1أ يجرّب صفحة المسؤول وإرساله لنفسي).
  const codeInput = page.locator('input[aria-label="كود الدخول"]');
  const chooser = page.locator('[data-testid="send-code-admin"]');
  const left = page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000, waitUntil: 'commit' }).then(() => 'in');
  const asked = chooser.waitFor({ timeout: 15000 }).then(() => 'code');
  let neededCode = false;
  if ((await Promise.race([left, asked]).catch(() => 'none')) === 'code') {
    if (keepCodeScreen === 'choose') return { context, page, username, neededCode: true };
    await chooser.click();
    await codeInput.waitFor({ timeout: 15000 });
    if (!keepCodeScreen) {
      neededCode = true;
      await codeInput.fill(await consoleCode(username));
      await page.getByRole('button', { name: 'تحقق' }).click();
    }
  }
  if (keepCodeScreen) return { context, page, username, neededCode: true };
  try {
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000, waitUntil: 'commit' });
  } catch (err) {
    const file = path.join(ARTIFACTS, `login-${username}.png`);
    await page.screenshot({ path: file, fullPage: true }).catch(() => undefined);
    const visible = await page.locator('body').innerText().catch(() => '');
    throw new Error(`login ${username} did not leave /login (${file}); page: ${visible.slice(0, 300)}; console: ${page.errors.join(' | ')}`);
  }
  return { context, page, username, neededCode };
}

/** يفتح الوارد وينتظر ظهوره (null = جاهز، وإلا وصف ما ظهر بدلًا منه). */
async function bootstrap(dev) {
  await dev.page.goto(`${UI}/inbox`);
  // الشاشة الكبيرة تعرض عنوان المجلد؛ الموبايل يعرض قائمة المجلدات المنسدلة بدله.
  const ready = dev.page.locator('h2:has-text("الوارد"):visible, select[aria-label="المجلد"]:visible').first();
  try {
    await ready.waitFor({ timeout: 30000 });
    return null;
  } catch {
    const file = await shot(dev, `inbox-timeout-${dev.username}`);
    const text = (await dev.page.locator('main').innerText().catch(() => '')).slice(0, 300);
    return `الوارد لم يظهر خلال 30ث (${file}); main: ${text}; console: ${dev.page.errors.join(' | ')}`;
  }
}

/** يسحب ملفات ويفلتها على العنصر (كأنها من سطح المكتب)، أو يلصقها فيه (Ctrl+V) — `files`: [{name, mime, text}]. */
async function dropFiles(locator, files, how = 'drop') {
  await locator.evaluate((el, { files, how }) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([f.text], f.name, { type: f.mime }));
    if (how === 'paste') {
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return;
    }
    for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, { files, how });
}

async function shot(dev, name) {
  const file = path.join(ARTIFACTS, `${name}.png`);
  await dev.page.screenshot({ path: file, fullPage: true }).catch(() => undefined);
  return file;
}

async function main() {
  section('0) بيئة معزولة (8001 + 5180)');
  await setup();
  check('الخادم والواجهة يعملان', true);

  // UI_BROWSER=chrome بديلًا عندما يكون Edge في منتصف تحديث ولا يقلع.
  const browser = await chromium.launch({ channel: process.env.UI_BROWSER || 'msedge', headless: !process.env.HEADED });
  try {
    section('1) الدخول');
    const ahmed = await newDevice(browser, 'ahmed', 'Ahmed@12345');
    const mohamed = await newDevice(browser, 'mohamed', 'Mohamed@12345');
    for (const dev of [mohamed, ahmed]) {
      const err = await bootstrap(dev);
      check(`${dev.username}: دخل ورأى الوارد`, err === null, err ?? '');
      if (err) {
        console.log(`    لقطة: ${await shot(dev, `bootstrap-${dev.username}`)}`);
        console.log(`    console: ${dev.page.errors.join(' | ')}`);
        throw new Error('bootstrap failed — stopping');
      }
    }
    if (process.env.TRACE_REFRESH) {
      const c = (await ahmed.context.cookies()).find((x) => x.name === 'refresh_token');
      console.log(`    [cookie before reload] ${c ? c.value : 'none'}`);
    }
    if (process.env.RELOAD_DELAY) await ahmed.page.waitForTimeout(Number(process.env.RELOAD_DELAY));
    await ahmed.page.reload();
    const afterReload = await bootstrap(ahmed);
    if (process.env.TRACE_REFRESH) {
      const c = (await ahmed.context.cookies()).find((x) => x.name === 'refresh_token');
      console.log(`    [cookie after reload] ${c ? c.value : 'none'}`);
    }
    check('ahmed: الجلسة تصمد بعد إعادة التحميل', afterReload === null, afterReload ?? '');

    // زر الدعم على واتساب: في عمود الأقسام (أو الرأس على الموبايل)، والرقم من إعدادات الخادم بصيغة دولية.
    // الرقم بييجي من طلب منفصل (/auth/support/) بعد إعادة التحميل: نستنى الزر يظهر قبل ما نقرا الروابط.
    await ahmed.page.locator('[data-testid="whatsapp-support"]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
    const waLinks = await ahmed.page.locator('[data-testid="whatsapp-support"]').evaluateAll((els) => els.map((a) => a.getAttribute('href') || ''));
    check('زر واتساب للدعم ظاهر ويفتح رقم الدعم الدولي', waLinks.length > 0 && waLinks.every((h) => h.startsWith('https://wa.me/966500000001?text=')), waLinks.join(' '));

    section('1أ) دخول من متصفح جديد بكود المسؤول');
    check('أول دخول من متصفح جديد طلب كود المسؤول', ahmed.neededCode && mohamed.neededCode);
    await ahmed.context.clearCookies({ name: 'refresh_token' });
    await ahmed.page.goto(`${UI}/login`);
    await ahmed.page.fill('#username', 'ahmed');
    await ahmed.page.fill('#password', 'Ahmed@12345');
    await ahmed.page.click('button[type="submit"]');
    const again = await ahmed.page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000, waitUntil: 'commit' })
      .then(() => true).catch(() => false);
    check('نفس المتصفح بعد الخروج: يدخل بلا كود', again);
    // سياسة الخصوصية: رابط في صفحة الدخول يفتح صفحة ثابتة عامة (مطلوبة لمتاجر التطبيقات).
    await ahmed.context.clearCookies({ name: 'refresh_token' });
    await ahmed.page.goto(`${UI}/login`);
    await ahmed.page.click('[data-testid="privacy-link"]');
    const privacyTitle = await ahmed.page.locator('h1').first().innerText({ timeout: 15000 }).catch(() => '');
    check('رابط «سياسة الخصوصية» في صفحة الدخول يفتح الصفحة',
      privacyTitle.includes('سياسة الخصوصية') && new URL(ahmed.page.url()).pathname === '/privacy.html', `${privacyTitle} ${ahmed.page.url()}`);
    // صفحة الدعم العامة (رابط «الدعم» في المتاجر): بلا دخول، وزر واتساب برقم الدعم من الخادم.
    await ahmed.page.goto(`${UI}/support`);
    const supportHref = await ahmed.page.locator('[data-testid="support-whatsapp"]').getAttribute('href', { timeout: 15000 }).catch(() => '');
    check('صفحة الدعم العامة تفتح بلا دخول وفيها واتساب الدعم',
      new URL(ahmed.page.url()).pathname === '/support' && (supportHref || '').startsWith('https://wa.me/966500000001?text='), `${ahmed.page.url()} ${supportHref}`);
    // الدخول بإيميل العمل بدل اسم المستخدم (نفس الحساب، بلا كود على نفس المتصفح).
    await ahmed.context.clearCookies({ name: 'refresh_token' });
    await ahmed.page.goto(`${UI}/login`);
    await ahmed.page.fill('#username', `Ahmed@${MAIL_DOMAIN}`);
    await ahmed.page.fill('#password', 'Ahmed@12345');
    await ahmed.page.click('button[type="submit"]');
    const byEmail = await ahmed.page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000, waitUntil: 'commit' })
      .then(() => true).catch(() => false);
    check('الدخول بإيميل العمل بدل اسم المستخدم', byEmail);
    const admin = await newDevice(browser, 'admin', 'Admin@12345');
    // قسم «الإدارة» يظهر على طول بعد الدخول، من غير تحديث للصفحة (رد الدخول فيه الاسم بس).
    const railAtLogin = await admin.page.locator('nav[aria-label="الأقسام"]').first().innerText({ timeout: 15000 }).catch(() => '');
    check('قسم «الإدارة» يظهر للمسؤول أول ما يدخل، من غير تحديث الصفحة', railAtLogin.includes('الإدارة'), railAtLogin.includes('الإدارة') ? '' : 'missing');
    const waiting = await newDevice(browser, 'sara', 'Sara@12345', { keepCodeScreen: true });
    await admin.page.goto(`${UI}/login-approvals`);
    const approvalRow = admin.page.locator('[data-testid="login-approval"]:has-text("sara")');
    await approvalRow.waitFor({ timeout: 15000 }).catch(() => undefined);
    const shownCode = ((await approvalRow.locator('span.font-mono').innerText().catch(() => '')) || '').trim();
    check('المسؤول يرى طلب سارة وكودها في «طلبات الدخول»', /^\d{6}$/.test(shownCode), shownCode);
    await waiting.page.fill('input[aria-label="كود الدخول"]', shownCode);
    await waiting.page.getByRole('button', { name: 'تحقق' }).click();
    const saraIn = await waiting.page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000, waitUntil: 'commit' })
      .then(() => true).catch(() => false);
    check('سارة دخلت بالكود الذي أعطاه المسؤول', saraIn);
    await waiting.context.close();

    // «أرسله لي»: أحمد مسجّل الدخول في متصفح، فيصل الكود إليه هناك لا للمسؤول.
    const ahmedNew = await newDevice(browser, 'ahmed', 'Ahmed@12345', { keepCodeScreen: 'choose' });
    await ahmedNew.page.locator('[data-testid="send-code-self"]').click({ timeout: 10000 }).catch(() => undefined);
    await ahmedNew.page.locator('input[aria-label="كود الدخول"]').waitFor({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.goto(`${UI}/login-approvals`);
    const myRow = ahmed.page.locator('[data-testid="login-approval"]', { hasText: 'محاولة دخول لحسابك' });
    await myRow.waitFor({ timeout: 15000 }).catch(() => undefined);
    const myCode = ((await myRow.locator('span.font-mono').innerText().catch(() => '')) || '').trim();
    await admin.page.goto(`${UI}/login-approvals`);
    await admin.page.locator('h2').first().waitFor({ timeout: 10000 }).catch(() => undefined);
    await admin.page.waitForTimeout(800);
    const adminSeesIt = await admin.page.locator('[data-testid="login-approval"]:has-text("ahmed")').count();
    await ahmedNew.page.fill('input[aria-label="كود الدخول"]', myCode);
    await ahmedNew.page.getByRole('button', { name: 'تحقق' }).click().catch(() => undefined);
    const ahmedIn = await ahmedNew.page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000, waitUntil: 'commit' })
      .then(() => true).catch(() => false);
    check('«أرسله لي»: الكود يظهر في متصفح أحمد المسجّل لا عند المسؤول، ويدخل به',
      /^\d{6}$/.test(myCode) && adminSeesIt === 0 && ahmedIn, `code=${myCode} admin=${adminSeesIt} in=${ahmedIn}`);
    await ahmedNew.context.close();

    section('1ب) فلتر الموظفين بالفرع');
    await admin.page.goto(`${UI}/employees`);
    const branchSelect = admin.page.locator('select[aria-label="الفرع"]');
    await admin.page.locator('option:has-text("فرع الرياض")').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
    const rows = () => admin.page.locator('tbody tr');
    const listed = async (name) => (await rows().filter({ hasText: name }).count()) > 0;
    await branchSelect.selectOption({ label: 'فرع الرياض' }).catch(() => undefined);
    await rows().filter({ hasText: 'ahmed' }).first().waitFor({ timeout: 15000 }).catch(() => undefined);
    const inRyd = await listed('ahmed');
    await branchSelect.selectOption('none').catch(() => undefined);
    await admin.page.waitForFunction(() => !document.body.innerText.includes('ahmed'), null, { timeout: 15000 }).catch(() => undefined);
    check('الموظفون: فلتر «فرع الرياض» يعرض أحمد، و«بلا فرع» لا يعرضه', inRyd && !(await listed('ahmed')));

    // «آخر نشاط» (2026-12-29): جنب «آخر دخول»، من آخر طلب للموظف مش من آخر مرة كتب الباسورد.
    await branchSelect.selectOption({ label: 'فرع الرياض' }).catch(() => undefined);
    const ahmedRow = rows().filter({ hasText: 'ahmed' }).first();
    await ahmedRow.waitFor({ timeout: 15000 }).catch(() => undefined);
    const activeHead = await admin.page.locator('th', { hasText: 'آخر نشاط' }).count();
    const ahmedActive = ((await ahmedRow.locator('[data-testid="last-active"]').textContent().catch(() => '')) || '').trim();
    check('الموظفون: عمود «آخر نشاط» جنب «آخر دخول» وفيه وقت لأحمد اللي فتح النظام',
      activeHead === 1 && ahmedActive !== '' && ahmedActive !== '—', `head=${activeHead} ahmed=${ahmedActive}`);

    // «صرخة – المهام» (2026-12-27): الأدمن ينشئ موظف فيتبعت لنظام المهام لحظتها — هو بس، من غير كلمة
    // مروره — ولو نظام المهام واقف بيظهر تنبيه والحساب متحفظ هنا عادي.
    {
      const calls = [];
      const tasksMock = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          calls.push({ url: req.url, headers: req.headers, json: body ? JSON.parse(body) : null });
          res.writeHead(503, { 'content-type': 'application/json' });
          res.end('{}');
        });
      });
      await new Promise((ok) => tasksMock.listen(TASKS_PORT, '127.0.0.1', ok));
      await admin.page.getByRole('button', { name: 'موظف جديد' }).click({ timeout: 10000 }).catch(() => undefined);
      await admin.page.fill('#u-username', 'tasks.probe').catch(() => undefined);
      await admin.page.fill('#u-first', 'تجربة').catch(() => undefined);
      await admin.page.locator('#u-unit-inst').selectOption({ index: 1 }).catch(() => undefined);
      await admin.page.getByRole('button', { name: 'إنشاء الحساب وإصدار كلمة مرور مؤقتة' }).click({ timeout: 10000 }).catch(() => undefined);
      const warned = await admin.page.getByTestId('tasks-sync-warning').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      tasksMock.closeAllConnections();
      await new Promise((ok) => tasksMock.close(ok));
      const sent = calls[0]?.json;
      const one = sent && sent.full === false && sent.employees.length === 1 && sent.employees[0].username === 'tasks.probe';
      const noPassword = sent && !JSON.stringify(sent).includes('password');
      const token = calls[0]?.headers?.authorization === 'Bearer ui-smoke-tasks';
      const saved = await runPython("from apps.accounts.models import User; assert User.objects.filter(username='tasks.probe').exists()")
        .then(() => true).catch(() => false);
      check('الموظفون → المهام: إنشاء موظف بيبعته هو بس لحظتها (من غير كلمة مرور، بالمفتاح)، ولو المهام واقفة يظهر تنبيه والحساب متحفظ',
        warned && one && noPassword && token && saved, `warned=${warned} calls=${calls.length} one=${one} noPw=${noPassword} token=${token} saved=${saved}`);
      await admin.page.getByRole('button', { name: 'تم' }).click({ timeout: 5000 }).catch(() => undefined);
    }

    // حذف نهائي لحساب لم يُستخدم (خطأ استيراد) — بكتابة اسم المستخدم للتأكيد.
    const closeDialog = () => admin.page.locator('[role="dialog"] button[aria-label="إغلاق"]').first().click({ timeout: 5000 }).catch(() => undefined);
    const confirmPurge = async (username) => {
      await admin.page.getByRole('button', { name: 'حذف نهائي' }).click({ timeout: 10000 }).catch(() => undefined);
      await admin.page.fill('#purge-confirm', username).catch(() => undefined);
      await admin.page.getByRole('button', { name: 'تأكيد الحذف النهائي' }).click({ timeout: 10000 }).catch(() => undefined);
    };
    await runPython("from apps.accounts.models import User; User.objects.create(username='typo.import', full_name='حساب مكرر')");
    await admin.page.reload();
    await branchSelect.selectOption('none').catch(() => undefined);
    await rows().filter({ hasText: 'typo.import' }).first().click({ timeout: 15000 }).catch(() => undefined);
    await confirmPurge('typo.import');
    await admin.page.waitForFunction(() => !document.body.innerText.includes('typo.import'), null, { timeout: 15000 }).catch(() => undefined);
    const gone = !(await listed('typo.import'))
      && (await runPython("from apps.accounts.models import User; assert not User.objects.filter(username='typo.import').exists()")
        .then(() => true).catch(() => false));
    check('الموظفون: حذف نهائي لحساب لم يُستخدم', gone);

    // أيقونة الحذف في صف القائمة: تأكيد واحد بلا فتح التفاصيل.
    await runPython("from apps.accounts.models import User; User.objects.create(username='typo.two', full_name='حساب مكرر ثان')");
    await admin.page.reload();
    await branchSelect.selectOption('none').catch(() => undefined);
    await rows().filter({ hasText: 'typo.two' }).first().locator('[data-testid="row-delete"]').click({ timeout: 15000 }).catch(() => undefined);
    await admin.page.locator('[data-testid="quick-delete"]').getByRole('button', { name: 'حذف نهائي' }).click({ timeout: 10000 }).catch(() => undefined);
    await rows().filter({ hasText: 'typo.two' }).first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
    const rowGone = !(await listed('typo.two'))
      && (await runPython("from apps.accounts.models import User; assert not User.objects.filter(username='typo.two').exists()")
        .then(() => true).catch(() => false));
    check('الموظفون: أيقونة الحذف في الصف تحذف مباشرة بعد تأكيد واحد', rowGone);

    // تحديد عدة موظفين وحذفهم معًا.
    await runPython(
      "from apps.accounts.models import User; " +
        "User.objects.filter(username__in=('bulk.one', 'bulk.two', 'bulk.keep')).delete(); " +
        "[User.objects.create(username=n, full_name=n) for n in ('bulk.one', 'bulk.two', 'bulk.keep')]",
    );
    await admin.page.reload();
    await branchSelect.selectOption('none').catch(() => undefined);
    for (const n of ['bulk.one', 'bulk.two']) {
      await rows().filter({ hasText: n }).first().locator('[data-testid="row-check"]').check({ timeout: 15000 }).catch(() => undefined);
    }
    const barText = await admin.page.locator('[data-testid="bulk-bar"]').innerText({ timeout: 10000 }).catch(() => '');
    await admin.page.getByRole('button', { name: 'حذف المحددين' }).click({ timeout: 10000 }).catch(() => undefined);
    await admin.page.locator('[data-testid="bulk-delete"]').getByRole('button', { name: /حذف 2 نهائيًا/ }).click({ timeout: 10000 }).catch(() => undefined);
    await admin.page.locator('[data-testid="bulk-delete"]').waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
    await rows().filter({ hasText: 'bulk.one' }).first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
    const bulkOk = barText.includes('2') && !(await listed('bulk.one')) && !(await listed('bulk.two')) && (await listed('bulk.keep'))
      && (await runPython(
        "from apps.accounts.models import User; assert set(User.objects.filter(username__startswith='bulk.').values_list('username', flat=True)) == {'bulk.keep'}",
      ).then(() => true).catch(() => false));
    check('الموظفون: تحديد عدة موظفين و«حذف المحددين» يحذفهم ويُبقي غيرهم', bulkOk, barText);

    // أرشفة موظف استُخدم: يختفي من النشطين ويظهر في «المؤرشفون»، ثم حذفه نهائيًا.
    await runPython(
      'import datetime; from django.utils import timezone; from apps.accounts.models import User; ' +
        'from apps.org.models import Branch, EmployeeMembership; b = Branch.objects.get(name="فرع الرياض"); ' +
        'u = User.objects.create(username="leaver.one", first_name="موظف", last_name="مغادر", full_name="موظف مغادر", last_login_at=timezone.now()); ' +
        'EmployeeMembership.objects.create(user=u, institute=b.institute, branch=b, is_primary=True, started_on=datetime.date.today())',
    );
    await admin.page.reload();
    await branchSelect.selectOption({ label: 'فرع الرياض' }).catch(() => undefined);
    await rows().filter({ hasText: 'leaver.one' }).first().click({ timeout: 15000 }).catch(() => undefined);
    await admin.page.getByRole('button', { name: 'أرشفة الموظف' }).click({ timeout: 10000 }).catch(() => undefined);
    await admin.page.getByRole('button', { name: 'تأكيد الأرشفة' }).click({ timeout: 10000 }).catch(() => undefined);
    const archivedMsg = await admin.page.locator('text=أُرشف الموظف').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    // النافذة نفسها تتحدث فورًا: «مؤرشف» وزر الإرجاع بدل «أرشفة الموظف» (كانت تبقى «نشط»).
    const dialogUpdated = await admin.page.getByRole('button', { name: 'إرجاع من الأرشيف' }).waitFor({ timeout: 10000 }).then(() => true).catch(() => false)
      && !(await admin.page.getByRole('button', { name: 'أرشفة الموظف' }).isVisible().catch(() => false));
    check('الموظفون: بعد الأرشفة تعرض النافذة «مؤرشف» وزر الإرجاع فورًا', dialogUpdated);
    await closeDialog();
    await admin.page.locator('select[aria-label="الحالة"]').selectOption('inactive').catch(() => undefined);
    // The previous list stays on screen while the filtered one loads: wait for the archived row itself.
    const archivedRow = rows().filter({ hasText: 'leaver.one' }).filter({ hasText: 'مؤرشف' }).first();
    const inArchive = await archivedRow.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('الموظفون: أرشفة موظف — يظهر للمسؤول في «المؤرشفون»', archivedMsg && inArchive, `msg=${archivedMsg} list=${inArchive}`);

    await archivedRow.click({ timeout: 10000 }).catch(() => undefined);
    await confirmPurge('leaver.one');
    await admin.page.waitForFunction(() => !document.body.innerText.includes('leaver.one'), null, { timeout: 15000 }).catch(() => undefined);
    const purgedOk = !(await listed('leaver.one')) && (await runPython(
      'from apps.accounts.models import User; assert not User.objects.filter(username="leaver.one").exists(); ' +
        'assert User.objects.filter(purged_at__isnull=False, full_name="موظف محذوف").exists()',
    ).then(() => true).catch(() => false));
    check('الموظفون: حذف نهائي لموظف استُخدم (يبقى ما أرسله باسم «موظف محذوف»)', purgedOk);
    await admin.page.locator('select[aria-label="الحالة"]').selectOption('active').catch(() => undefined);

    // استيراد من Excel: معاينة لا تنشئ شيئًا، ثم «إنشاء» ينشئ الصالح فقط.
    const sheetPath = path.join(work, 'staff.xlsx');
    await runPython(
      'import openpyxl; wb = openpyxl.Workbook(); ws = wb.active; ' +
        'ws.append(["الاسم", "اسم المستخدم", "الفرع"]); ws.append(["سلمى المستوردة", "salma.imp", "فرع الرياض"]); ' +
        'ws.append(["مكرر", "ahmed", "فرع الرياض"]); ' +
        `wb.save(${JSON.stringify(sheetPath)})`,
    );
    await admin.page.locator('[role="dialog"] button[aria-label="إغلاق"]').first().click({ timeout: 5000 }).catch(() => undefined);
    await admin.page.getByRole('button', { name: 'استيراد من Excel' }).click({ timeout: 10000 }).catch(() => undefined);
    await admin.page.setInputFiles('#imp-file', sheetPath).catch(() => undefined);
    await admin.page.getByRole('button', { name: 'معاينة' }).click({ timeout: 10000 }).catch(() => undefined);
    const createBtn = admin.page.getByRole('button', { name: 'إنشاء 1 حساب' });
    const previewOk =
      (await createBtn.waitFor({ timeout: 15000 }).then(() => true).catch(() => false)) &&
      (await admin.page.locator('td:has-text("موجود مسبقًا")').count()) > 0;
    await createBtn.click({ timeout: 10000 }).catch(() => undefined);
    const createdOk = await admin.page.locator('text=أُنشئ 1 حساب').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await admin.page.getByRole('button', { name: 'تم' }).click({ timeout: 10000 }).catch(() => undefined);
    await branchSelect.selectOption({ label: 'فرع الرياض' }).catch(() => undefined);
    const listedNew = await rows().filter({ hasText: 'salma.imp' }).first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('الموظفون: استيراد Excel — معاينة ثم إنشاء الصالح فقط في فرعه', previewOk && createdOk && listedNew);

    // تصدير القائمة المعروضة (فلتر فرع الرياض) إلى Excel.
    const [empDownload] = await Promise.all([
      admin.page.waitForEvent('download', { timeout: 20000 }).catch(() => null),
      admin.page.getByRole('button', { name: 'تصدير Excel' }).click({ timeout: 10000 }).catch(() => undefined),
    ]);
    let empXlsxOk = false;
    if (empDownload) {
      const file = path.join(work, 'employees-export.xlsx');
      await empDownload.saveAs(file);
      empXlsxOk = await runPython(
        `import openpyxl; rows = list(openpyxl.load_workbook(${JSON.stringify(file)}).active.iter_rows(values_only=True)); ` +
          `assert len(rows) > 2 and any(r[1] == "salma.imp" for r in rows) and all(r[2] == "فرع الرياض" for r in rows[1:])`,
      ).then(() => empDownload.suggestedFilename().endsWith('.xlsx')).catch(() => false);
    }
    check('الموظفون: تصدير Excel بنفس فلتر الفرع', empXlsxOk);

    // نفس القائمة PDF للطباعة (الاسم، جهة العمل، الحالة).
    const [pdfDownload] = await Promise.all([
      admin.page.waitForEvent('download', { timeout: 20000 }).catch(() => null),
      admin.page.getByRole('button', { name: 'تصدير PDF' }).click({ timeout: 10000 }).catch(() => undefined),
    ]);
    let empPdfOk = false;
    if (pdfDownload) {
      const file = path.join(work, 'employees-export.pdf');
      await pdfDownload.saveAs(file);
      empPdfOk = pdfDownload.suggestedFilename().endsWith('.pdf') && await runPython(
        `from pypdf import PdfReader; r = PdfReader(${JSON.stringify(file)}); assert len(r.pages) >= 1`,
      ).then(() => true).catch(() => false);
    }
    check('الموظفون: تصدير PDF للقائمة المعروضة', empPdfOk);

    // تعديل الاسم الأول واسم العائلة (المستورد انقسم تلقائيًا) — وهو ما يظهر للناس مع الفرع.
    await rows().filter({ hasText: 'salma.imp' }).first().click({ timeout: 15000 }).catch(() => undefined);
    const firstIn = admin.page.locator('#edit-first');
    await firstIn.waitFor({ timeout: 10000 }).catch(() => undefined);
    const splitOk = (await firstIn.inputValue().catch(() => '')) === 'سلمى' &&
      (await admin.page.locator('#edit-last').inputValue().catch(() => '')) === 'المستوردة';
    await admin.page.fill('#edit-last', 'المعدّلة').catch(() => undefined);
    await admin.page.getByRole('button', { name: 'حفظ الاسم' }).click({ timeout: 10000 }).catch(() => undefined);
    const renamed = await admin.page.locator('text=حُفظ الاسم').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    // الجوال: المدير بيصححه من هنا (2026-12-27). نظام المهام مش شغال في اللحظة دي، فبيظهر التنبيه والرقم متحفظ.
    await admin.page.fill('#edit-phone', '0533 333333').catch(() => undefined);
    await admin.page.getByRole('button', { name: 'حفظ الجوال' }).click({ timeout: 10000 }).catch(() => undefined);
    const phoneMsg = await admin.page.locator('text=ما وصلش لنظام المهام').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const phoneDb = await runPython("from apps.accounts.models import User; assert User.objects.get(username='salma.imp').phone == '0533 333333'")
      .then(() => true).catch(() => false);
    check('الموظفون: المدير يعدّل الجوال من تفاصيل الموظف (ويتحفظ حتى لو المهام واقفة، مع تنبيه)', phoneMsg && phoneDb,
      `msg=${phoneMsg} db=${phoneDb}`);
    // إيميل التنبيهات الخارجي (مثل Outlook المدير): يُحفظ من تفاصيل الموظف.
    await admin.page.fill('[data-testid="notify-email-input"]', 'Salma.Boss@Outside.example').catch(() => undefined);
    await admin.page.click('[data-testid="notify-email-save"]', { timeout: 5000 }).catch(() => undefined);
    const notifySaved = await admin.page.locator('text=كل إشعار جديد سيصله على هذا الإيميل').waitFor({ timeout: 15000 })
      .then(() => true).catch(() => false);
    const notifyStored = await runPython("from apps.accounts.models import User; "
      + "assert User.objects.get(username='salma.imp').notify_email == 'salma.boss@outside.example'").then(() => true).catch(() => false);
    check('الموظفون: إيميل التنبيهات الخارجي يُحفظ', notifySaved && notifyStored);
    // اللقب والمنصب من قائمتي المدير: «د. سلمى …» ويظهر المنصب بجوار الاسم.
    await admin.page.selectOption('#edit-honorific', { label: 'د.' }).catch(() => undefined);
    await admin.page.selectOption('#edit-position', { label: 'المدير الإقليمي' }).catch(() => undefined);
    const titlePreview = await admin.page.locator('[data-testid="title-preview"]').innerText({ timeout: 5000 }).catch(() => '');
    await admin.page.getByRole('button', { name: 'حفظ اللقب والمنصب' }).click({ timeout: 5000 }).catch(() => undefined);
    const titlesSaved = await admin.page.locator('text=حُفظ اللقب والمنصب').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('الموظفون: اختيار اللقب والمنصب يُحفظ', titlesSaved && titlePreview.startsWith('د. سلمى') && titlePreview.includes('المدير الإقليمي'),
      titlePreview);
    // موظف نسي كلمته: المسؤول يكتب المؤقتة بنفسه (قصيرة تُرفض قبل الإرسال).
    await admin.page.locator('[role="dialog"]').getByRole('button', { name: 'كلمة مرور مؤقتة', exact: true }).click({ timeout: 5000 }).catch(() => undefined);
    await admin.page.fill('#temp-password', 'قصيرة').catch(() => undefined);
    const tempSave = admin.page.getByRole('button', { name: 'حفظ الكلمة المؤقتة', exact: true });
    const shortBlocked = await tempSave.isDisabled().catch(() => false);
    await admin.page.fill('#temp-password', 'Maahad-4827').catch(() => undefined);
    await tempSave.click({ timeout: 5000 }).catch(() => undefined);
    const tempShown = await admin.page.locator('[role="dialog"] code:has-text("Maahad-4827")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const tempStored = await runPython("from apps.accounts.models import User; u = User.objects.get(username='salma.imp'); "
      + "assert u.check_password('Maahad-4827') and u.must_change_password").then(() => true).catch(() => false);
    check('الموظفون: كلمة مرور مؤقتة يكتبها المسؤول بنفسه', shortBlocked && tempShown && tempStored,
      `short=${shortBlocked} shown=${tempShown} stored=${tempStored}`);
    await admin.page.locator('[role="dialog"] button[aria-label="إغلاق"]').first().click({ timeout: 5000 }).catch(() => undefined);
    await ahmed.page.goto(`${UI}/mail/inbox`);
    await ahmed.page.click('button:has-text("رسالة جديدة")');
    await ahmed.page.fill('#to', 'سلمى').catch(() => undefined);
    const salmaOpt = ahmed.page.locator('[role="listbox"] [role="option"]:has-text("سلمى المعدّلة")').first();
    const shownOk = (await salmaOpt.innerText({ timeout: 10000 }).catch(() => '')).includes('فرع الرياض');
    check('الموظفون: تعديل الاسم الأول والعائلة يظهر للناس مع الفرع', splitOk && renamed && shownOk);
    const salmaText = await salmaOpt.innerText({ timeout: 5000 }).catch(() => '');
    check('المستلم يظهر باللقب والمنصب: «د. سلمى … — المدير الإقليمي · الفرع»',
      salmaText.includes('د. سلمى') && salmaText.includes('المدير الإقليمي'), salmaText);
    await ahmed.page.keyboard.press('Escape').catch(() => undefined);

    // صفحة «الألقاب والمناصب»: إضافة منصب جديد يظهر في القائمة.
    await admin.page.goto(`${UI}/titles`);
    await admin.page.fill('[data-testid="title-add-positions"]', 'مستشار قانوني').catch(() => undefined);
    await admin.page.locator('[data-testid="titles-positions"] button:has-text("إضافة")').click({ timeout: 5000 }).catch(() => undefined);
    const posAdded = await admin.page.locator('[data-testid="titles-positions"] li:has-text("مستشار قانوني")')
      .waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    const seeded = await admin.page.locator('[data-testid="titles-honorifics"] li:has-text("أ.د.")').count();
    check('الألقاب والمناصب: القائمتان وإضافة منصب', posAdded && seeded > 0);

    // «لكل من بلا منصب»: «موظف» للكل بضغطة، ومن له منصب (سلمى) يبقى كما هو.
    const staffRow = admin.page.locator('[data-testid="titles-positions"] li').filter({ hasText: /^موظف/ }).first();
    await staffRow.locator('[data-testid="title-fill-positions"]').click({ timeout: 10000 }).catch(() => undefined);
    await staffRow.locator('[data-testid="title-fill-confirm-positions"]').click({ timeout: 5000 }).catch(() => undefined);
    const filledNote = await admin.page.locator('[data-testid="title-notice-positions"]').innerText({ timeout: 10000 }).catch(() => '');
    const filledDb = await runPython("from apps.accounts.models import User; "
      + "assert not User.objects.filter(position__isnull=True, purged_at__isnull=True).exists(); "
      + "assert User.objects.get(username='salma.imp').position.name == 'المدير الإقليمي'").then(() => true).catch(() => false);
    check('الألقاب والمناصب: «لكل من بلا منصب» بضغطة ومن له منصب يبقى', filledNote.includes('موظف') && filledDb, filledNote);

    // تحديد جماعي في قائمة الموظفين: «مدير فرع» للمحدد.
    await admin.page.goto(`${UI}/employees`);
    await admin.page.locator('tbody tr').filter({ hasText: 'salma.imp' }).first().locator('[data-testid="row-check"]')
      .check({ timeout: 15000 }).catch(() => undefined);
    await admin.page.getByRole('button', { name: 'لقب ومنصب للمحددين' }).click({ timeout: 5000 }).catch(() => undefined);
    await admin.page.selectOption('#bulk-position', { label: 'مدير فرع' }).catch(() => undefined);
    await admin.page.locator('[data-testid="bulk-titles"] button[type="submit"]').click({ timeout: 5000 }).catch(() => undefined);
    const bulkMsg = await admin.page.locator('[data-testid="bulk-titles-result"]').innerText({ timeout: 10000 }).catch(() => '');
    const bulkDb = await runPython("from apps.accounts.models import User; "
      + "assert User.objects.get(username='salma.imp').position.name == 'مدير فرع'").then(() => true).catch(() => false);
    check('الموظفون: لقب ومنصب للمحددين دفعة واحدة', bulkMsg.includes('تغيّر 1') && bulkDb, bulkMsg);
    await admin.page.getByRole('button', { name: 'إغلاق' }).first().click({ timeout: 5000 }).catch(() => undefined);

    // الأقسام الأساسية (2026-12-27): الخمسة لكل فرع بضغطة، والضغطة التانية ما تكررش؛ وبعدها «قسم للمحددين»
    // بيدي كل واحد القسم ده في فرعه هو.
    await runPython("from datetime import date; from apps.accounts.models import User; from apps.org.models import Branch, EmployeeMembership; "
      + "b = Branch.objects.filter(name='فرع الرياض').first(); u = User.objects.create(username='dept.probe', full_name='تجربة قسم'); "
      + "EmployeeMembership.objects.create(user=u, institute=b.institute, branch=b, is_primary=True, started_on=date.today())");
    await admin.page.goto(`${UI}/departments`);
    const baseBox = admin.page.locator('[data-testid="base-departments"]');
    await baseBox.getByRole('button', { name: 'الأقسام الأساسية لكل الفروع' }).click({ timeout: 15000 }).catch(() => undefined);
    const baseFirst = await baseBox.getByRole('status').filter({ hasText: 'اتضاف' }).innerText({ timeout: 15000 }).catch(() => '');
    await baseBox.getByRole('button', { name: 'الأقسام الأساسية لكل الفروع' }).click({ timeout: 5000 }).catch(() => undefined);
    const baseAgain = await baseBox.getByRole('status').filter({ hasText: 'بالفعل' }).innerText({ timeout: 15000 }).catch(() => '');
    const baseDb = await runPython("from apps.accounts.tasks_sync import BASE_DEPARTMENTS, department_name; from apps.org.models import Branch, Department; "
      + "assert all(set(BASE_DEPARTMENTS) <= {department_name(d.name) for d in Department.objects.filter(branch=b)} "
      + "for b in Branch.objects.filter(is_active=True, institute__is_active=True))").then(() => true).catch(() => false);
    check('الأقسام: «الأقسام الأساسية لكل الفروع» بتضيف الخمسة، والضغطة التانية ما تكررش',
      baseFirst.includes('اتضاف') && baseAgain.includes('بالفعل') && baseDb, `${baseFirst} | ${baseAgain} | db=${baseDb}`);

    await admin.page.goto(`${UI}/employees`);
    await admin.page.getByLabel('بحث').fill('dept.probe').catch(() => undefined);
    await rows().filter({ hasText: 'dept.probe' }).first().locator('[data-testid="row-check"]').check({ timeout: 15000 }).catch(() => undefined);
    await admin.page.getByRole('button', { name: 'قسم للمحددين' }).click({ timeout: 5000 }).catch(() => undefined);
    await admin.page.selectOption('#bulk-department-name', { label: 'الجودة' }).catch(() => undefined);
    await admin.page.locator('[data-testid="bulk-department"] button[type="submit"]').click({ timeout: 5000 }).catch(() => undefined);
    const deptMsg = await admin.page.locator('[data-testid="bulk-department-result"]').innerText({ timeout: 10000 }).catch(() => '');
    const deptDb = await runPython("from apps.accounts.tasks_sync import department_name; from apps.org.models import EmployeeMembership; "
      + "m = EmployeeMembership.objects.get(user__username='dept.probe', is_primary=True); "
      + "assert m.department and department_name(m.department.name) == 'الجودة' and m.department.branch_id == m.branch_id")
      .then(() => true).catch(() => false);
    check('الموظفون: «قسم للمحددين» بيدي الموظف القسم في فرعه (والمهام واقفة: تنبيه)',
      deptMsg.includes('1 موظف') && deptMsg.includes('نظام المهام') && deptDb, deptMsg);
    await admin.page.getByRole('button', { name: 'إغلاق' }).first().click({ timeout: 5000 }).catch(() => undefined);
    // موظف التجربة ما يدخلش في اجتماعات فرع الرياض بعد كده.
    await runPython("from apps.accounts.models import User; User.objects.filter(username='dept.probe').update(is_active=False)");

    section('2) مراسلة عبر الواجهة');
    const subject = `اختبار واجهة ${Date.now()}`;
    const body = 'نص سري لا يراه غير أطرافه — سطر ثانٍ للتأكد.';
    // كما في Outlook: «رسالة جديدة» تُفتح في لوحة القراءة والقائمة باقية.
    await ahmed.page.goto(`${UI}/mail/inbox`);
    await ahmed.page.click('button:has-text("رسالة جديدة")');
    await ahmed.page.waitForURL(/\/mail\/inbox\/compose/, { timeout: 10000 });
    const listStays = await ahmed.page.locator('h2:has-text("الوارد")').isVisible();
    check('رسالة جديدة في لوحة القراءة والقائمة باقية', listStays && (await ahmed.page.locator('#subject').isVisible()));
    if (process.env.SHOTS) console.log(`    لقطة الإنشاء: ${await shot(ahmed, 'compose')}`);
    // البحث عن المستلم (2026-12-28): يفهم الهمزات والتشكيل وكل كلمة لوحدها، وكل النتايج بسكرول ومعاها عددها.
    {
      await ahmed.page.fill('#to', 'مُحمّد شهري');
      const smart = await ahmed.page.locator('[role="listbox"] [role="option"]:has-text("محمد الشهري")').first().waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
      const counted = (await ahmed.page.getByTestId('recipient-count').innerText().catch(() => '')).includes('نتيجة');
      await ahmed.page.fill('#to', 'ساره');
      const hamza = await ahmed.page.locator('[role="listbox"] [role="option"]:has-text("سارة")').first().waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
      await ahmed.page.fill('#to', '');
      const all = await ahmed.page.getByTestId('recipient-suggestion').count().catch(() => 0);
      const countFile = path.join(ARTIFACTS, 'directory-count.txt');
      await runPython(
        `from apps.accounts.models import User; open(r"${countFile}", "w").write(str(User.objects.filter(is_active=True).exclude(username="ahmed").count()))`,
      ).catch(() => undefined);
      const { readFileSync } = await import('node:fs');
      const expected = Math.min(100, Number(readFileSync(countFile, 'utf8')));
      const scrolls = await ahmed.page.getByTestId('recipient-suggestions').evaluate((el) => getComputedStyle(el).overflowY).catch(() => '');
      check('البحث عن المستلم: «مُحمّد شهري» يلاقي محمد الشهري و«ساره» تلاقي سارة، بعدد النتايج، والقايمة فيها كل الدليل بسكرول من غير حد 8',
        smart && counted && hamza && all === expected && scrolls === 'auto', `smart=${smart} count=${counted} hamza=${hamza} all=${all}/${expected} overflow=${scrolls}`);
    }
    await ahmed.page.fill('#to', 'محمد');
    const option = ahmed.page.locator('[role="listbox"] [role="option"]:has-text("محمد الشهري")').first();
    check('اقتراح المستلم يعرض الاسم الكامل مع الفرع', (await option.innerText().catch(() => '')).includes('فرع الرياض'));
    await option.click();
    await ahmed.page.fill('#subject', subject);
    await ahmed.page.fill('#body', body);
    // التنسيق: تحديد أول كلمتين ثم «أحمر» و«عريض» — يصلان للمستلم ملوّنين.
    const redWords = body.split(' ').slice(0, 2).join(' ');
    const selectStart = (n) => ahmed.page.evaluate((len) => {
      const root = document.getElementById('body');
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode();
      const r = document.createRange();
      r.setStart(node, 0);
      r.setEnd(node, len);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    }, n);
    await selectStart(redWords.length);
    await ahmed.page.click('[data-fx-tool="red"]');
    await selectStart(redWords.length);
    await ahmed.page.click('[data-fx-tool="b"]');
    const painted = await ahmed.page.locator('#body span[data-fx]').first().getAttribute('data-fx').catch(() => '');
    check('المحرر: الكلام المحدد صار أحمر وعريضًا', /red/.test(painted ?? '') && (painted ?? '').split(' ').includes('b'), painted ?? '');
    await ahmed.page.getByRole('button', { name: 'إرسال', exact: true }).click();
    try {
      await ahmed.page.waitForURL(/\/mail\/sent\//, { timeout: 30000 });
      check('ahmed: أُرسلت', true);
    } catch {
      const msg = await ahmed.page.locator('.text-red-700, .text-red-600').allInnerTexts();
      check('ahmed: أُرسلت', false, msg.join(' | '));
      console.log(`    لقطة: ${await shot(ahmed, 'send')}`);
      throw new Error('send failed');
    }
    await ahmed.page.waitForSelector(`h2:has-text("${subject}")`, { timeout: 15000 });
    check('ahmed: يرى عنوانه في صفحة المراسلة', true);
    const ref = (await ahmed.page.locator('span.font-mono').first().innerText()).trim();
    check('رقم مرجعي صادر', /^AHL-RYD-\d{4}-\d{6}$/.test(ref), ref);

    section('3) المستلم يقرأ عبر الواجهة');
    // الرئيسية: الموقع يفتح عليها، والرسالة غير المقروءة في «اليوم» وتفتح المراسلة.
    await mohamed.page.goto(`${UI}/`);
    await mohamed.page.waitForURL(/\/home$/, { timeout: 10000 }).catch(() => undefined);
    const homeItem = mohamed.page.locator('[data-testid="home-today"] a', { hasText: subject }).first();
    const onHome = await homeItem.waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
    const pendingCard = await mohamed.page.locator('[data-testid="home-pending"]').isVisible().catch(() => false);
    if (process.env.SHOTS) { await mohamed.page.waitForTimeout(2000); console.log(`    لقطة الرئيسية: ${await shot(mohamed, 'home')}`); }
    await homeItem.click({ timeout: 5000 }).catch(() => undefined);
    const homeOpens = await mohamed.page.waitForURL(/\/mail\/inbox\/[0-9a-f-]{36}$/, { timeout: 15000 }).then(() => true).catch(() => false);
    check('الرئيسية: تفتح أولًا، والرسالة الجديدة في «اليوم» وتفتح المراسلة', onHome && pendingCard && homeOpens);
    await mohamed.page.goto(`${UI}/inbox`);
    const row = mohamed.page.locator(`button:has-text("${subject}")`);
    await row.waitFor({ timeout: 30000 }).catch(() => undefined);
    check('mohamed: العنوان في قائمة الوارد', (await row.count()) > 0);
    if (await row.count()) await row.first().click();
    else await mohamed.page.goto(`${UI}/inbox`);
    const bodyLoc = mohamed.page.locator(`text=${body.slice(0, 20)}`);
    await bodyLoc.first().waitFor({ timeout: 20000 }).catch(() => undefined);
    check('mohamed: النص ظاهر في التفاصيل', (await bodyLoc.count()) > 0);
    const redShown = mohamed.page.locator('span.text-red-600.font-bold', { hasText: body.split(' ').slice(0, 2).join(' ') });
    check('المستلم يرى الكلام المحدد أحمر عريضًا', await redShown.first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false));
    await mohamed.page.reload();
    await mohamed.page.locator(`text=${body.slice(0, 20)}`).first().waitFor({ timeout: 20000 }).catch(() => undefined);
    check('mohamed: المحتوى باقٍ بعد إعادة التحميل', (await mohamed.page.locator(`text=${body.slice(0, 20)}`).count()) > 0);
    // «لا تحتاج رد» يتبدّل ويمكن الرجوع عنه.
    const noReply = mohamed.page.locator('[data-testid="no-reply-toggle"]');
    await noReply.click({ timeout: 10000 }).catch(() => undefined);
    const dismissed = await noReply.filter({ hasText: 'تحتاج رد' }).filter({ hasNotText: 'لا' }).waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    await noReply.click({ timeout: 5000 }).catch(() => undefined);
    const restored = await noReply.filter({ hasText: 'لا تحتاج رد' }).waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    check('«لا تحتاج رد»: تُعلَّم ثم تُرجَع', dismissed && restored);

    // «للمراجعة» (2026-12-20): تظليل شخصي لإعادة القراءة — «مقروء» لا يتغير
    // والرسالة تدخل مجلد «للمراجعة»، وتُزال بالزر نفسه.
    const fuToggle = mohamed.page.locator('[data-testid="follow-up-toggle"]');
    await fuToggle.click({ timeout: 10000 }).catch(() => undefined);
    const fuOn = await fuToggle.filter({ hasText: 'للمراجعة ✓' }).waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    const rowHighlighted = await mohamed.page.locator(`button[data-follow-up="1"]:has-text("${subject}")`).count().catch(() => 0);
    const fuDb = await runPython(
      'from apps.correspondence.models import CorrespondenceParticipant as P; ' +
      'r = P.objects.filter(follow_up_at__isnull=False).first(); ' +
      'assert r is not None and r.read_at is not None; print("ok")',
    ).then(() => true).catch(() => false);
    await mohamed.page.goto(`${UI}/mail/review`);
    await mohamed.page.locator(`button:has-text("${subject}")`).first().waitFor({ timeout: 15000 }).catch(() => undefined);
    const inReview = await mohamed.page.locator(`button:has-text("${subject}")`).count().catch(() => 0);
    await mohamed.page.locator(`button:has-text("${subject}")`).first().click({ timeout: 10000 }).catch(() => undefined);
    await mohamed.page.locator('[data-testid="follow-up-toggle"]').click({ timeout: 10000 }).catch(() => undefined);
    await mohamed.page.goto(`${UI}/mail/review`);
    await mohamed.page.waitForTimeout(1500);
    const outOfReview = (await mohamed.page.locator(`button:has-text("${subject}")`).count()) === 0;
    check('«للمراجعة»: تظليل يدخل مجلده ويظهر بلون في القائمة، و«مقروء» لا يتغير، ويُزال بالزر نفسه',
      fuOn && rowHighlighted > 0 && fuDb && inReview > 0 && outOfReview,
      `on=${fuOn} row=${rowHighlighted} db=${fuDb} in=${inReview} out=${outOfReview}`);
    // نرجع للرسالة المفتوحة كما كان قبل الفحص (قسم «الرد» بعده يفترضها)
    await mohamed.page.goto(`${UI}/mail/inbox`);
    await mohamed.page.locator(`button:has-text("${subject}")`).first().click({ timeout: 10000 }).catch(() => undefined);
    await mohamed.page.locator(`text=${body.slice(0, 20)}`).first().waitFor({ timeout: 20000 }).catch(() => undefined);

    section('4) الرد عبر الواجهة (داخل المحادثة نفسها)');
    await mohamed.page.getByRole('button', { name: 'رد', exact: true }).first().click();
    const replyPeople = mohamed.page.locator('[data-testid="reply-recipients"] button[aria-label="إزالة"]');
    await replyPeople.first().waitFor({ timeout: 10000 }).catch(() => undefined);
    check('الرد: المستلمون معروضون ويمكن تعديلهم', (await replyPeople.count()) > 0);
    await mohamed.page.fill('[aria-label="نص الرد"]', 'تم الاستلام.');
    await mohamed.page.getByRole('button', { name: 'إرسال الرد', exact: true }).click();
    const cards = mohamed.page.locator('[aria-label="رسائل المحادثة"] article');
    const replied = await mohamed.page
      .waitForFunction(() => document.querySelectorAll('[aria-label="رسائل المحادثة"] article').length >= 2, null, { timeout: 30000 })
      .then(() => true)
      .catch(() => false);
    if (!replied) {
      const msg = await mohamed.page.locator('.text-red-600').allInnerTexts();
      console.log(`    رد لم يُرسل: ${msg.join(' | ')} — ${await shot(mohamed, 'reply')} — console: ${mohamed.page.errors.join(' | ')}`);
    }
    await cards.first().locator('text=تم الاستلام.').waitFor({ timeout: 20000 }).catch(() => undefined);
    check('mohamed: أُرسل الرد وظهر أعلى المحادثة', replied && (await cards.first().innerText()).includes('تم الاستلام.'));
    await ahmed.page.goto(`${UI}/inbox`);
    const replyRow = ahmed.page.locator(`button:has-text("رد: ${subject}")`);
    await replyRow.waitFor({ timeout: 30000 }).catch(() => undefined);
    if (!(await replyRow.count())) console.log(`    لقطة الوارد: ${await shot(ahmed, 'inbox-reply')} — console: ${ahmed.page.errors.join(' | ')}`);
    check('ahmed: الرد في الوارد', (await replyRow.count()) > 0);
    if (await replyRow.count()) {
      await replyRow.first().click();
      const conv = ahmed.page.locator('[aria-label="رسائل المحادثة"]');
      await conv.locator('text=تم الاستلام.').first().waitFor({ timeout: 20000 }).catch(() => undefined);
      await conv.locator(`text=${body.slice(0, 20)}`).first().waitFor({ timeout: 20000 }).catch(() => undefined);
      const text = await conv.innerText().catch(() => '');
      check('ahmed: الرد والأصل معروضان معًا في المحادثة', text.includes('تم الاستلام.') && text.includes(body.slice(0, 20)));
    }

    // لوحات البريد (مثل Outlook): تصغير المجلدات، سحب الفاصل، و«توسيع» — وتُحفظ بعد إعادة التحميل.
    {
      const pg = ahmed.page;
      const folders = pg.getByTestId('mail-folders');
      const list = pg.getByTestId('mail-list');
      const wide0 = (await folders.boundingBox().catch(() => null))?.width ?? 0;
      await pg.getByTestId('mail-folders-toggle').click({ timeout: 10000 }).catch(() => undefined);
      await pg.locator('[data-testid="mail-folders"][data-collapsed="1"]').waitFor({ timeout: 5000 }).catch(() => undefined);
      const narrow = (await folders.boundingBox().catch(() => null))?.width ?? 0;
      const list0 = (await list.boundingBox().catch(() => null))?.width ?? 0;
      const sp = await pg.getByTestId('mail-splitter').boundingBox().catch(() => null);
      if (sp) {
        // RTL: القائمة يمين الفاصل، فالسحب يسارًا يوسّعها.
        await pg.mouse.move(sp.x + sp.width / 2, sp.y + 200);
        await pg.mouse.down();
        await pg.mouse.move(sp.x + sp.width / 2 - 150, sp.y + 200, { steps: 8 });
        await pg.mouse.up();
      }
      const list1 = (await list.boundingBox().catch(() => null))?.width ?? 0;
      await pg.reload();
      await list.waitFor({ timeout: 20000 }).catch(() => undefined);
      const keptCollapsed = (await folders.getAttribute('data-collapsed').catch(() => null)) === '1';
      const list2 = (await list.boundingBox().catch(() => null))?.width ?? 0;
      await pg.getByTestId('mail-focus').click({ timeout: 15000 }).catch(() => undefined);
      const focusHides = await list.waitFor({ state: 'hidden', timeout: 5000 }).then(() => true).catch(() => false)
        && !(await folders.isVisible().catch(() => true));
      await pg.getByTestId('mail-focus').click({ timeout: 5000 }).catch(() => undefined);
      const focusBack = await list.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
      // يرجع كما كان لباقي الاختبار.
      await pg.getByTestId('mail-folders-toggle').click({ timeout: 5000 }).catch(() => undefined);
      await pg.getByTestId('mail-splitter').dblclick({ timeout: 5000 }).catch(() => undefined);
      const list3 = (await list.boundingBox().catch(() => null))?.width ?? 0;
      check('البريد: تصغير المجلدات وسحب الفاصل يُحفظان، و«توسيع» يخفي القائمة والمجلدات ويرجعهما',
        wide0 > 200 && narrow < 80 && list1 > list0 + 100 && keptCollapsed && Math.abs(list2 - list1) < 3 && focusHides && focusBack
          && Math.abs(list3 - 380) < 3,
        `folders=${Math.round(wide0)}→${Math.round(narrow)} list=${Math.round(list0)}→${Math.round(list1)}→${Math.round(list2)}→${Math.round(list3)} kept=${keptCollapsed} focus=${focusHides}/${focusBack}`);
    }

    section('5) الشات: إرسال، استلام، وبقاء بعد إعادة التحميل');
    await ahmed.page.goto(`${UI}/chat`);
    const newChat = ahmed.page.locator('button[aria-label="رسالة مباشرة جديدة"]');
    if (!(await newChat.waitFor({ timeout: 20000 }).then(() => true).catch(() => false))) {
      const text = (await ahmed.page.locator('main').innerText().catch(() => '')).slice(0, 200);
      throw new Error(`chat page did not render (${await shot(ahmed, 'chat')}); main: ${text}; console: ${ahmed.page.errors.join(' | ')}`);
    }
    await newChat.click();
    await ahmed.page.locator('label:has-text("محمد الشهري") input').check();
    await ahmed.page.click('button:has-text("إنشاء المحادثة")');
    const chatInput = ahmed.page.locator('textarea[aria-label="نص الرسالة"]');
    await chatInput.waitFor({ timeout: 20000 });
    const chatText = `مرحبا ${Date.now()}`;
    await chatInput.fill(chatText);
    await chatInput.press('Enter');
    await ahmed.page.locator(`text=${chatText}`).first().waitFor({ timeout: 15000 }).catch(() => undefined);
    check('ahmed: رسالته ظاهرة', (await ahmed.page.locator(`text=${chatText}`).count()) > 0);
    await mohamed.page.goto(`${UI}/chat`);
    await mohamed.page.locator(`text=${chatText}`).first().waitFor({ timeout: 30000 }).catch(() => undefined);
    check('mohamed: الرسالة وصلت', (await mohamed.page.locator(`text=${chatText}`).count()) > 0);
    await mohamed.page.reload();
    await mohamed.page.locator(`text=${chatText}`).first().waitFor({ timeout: 20000 }).catch(() => undefined);
    check('mohamed: الرسالة باقية بعد إعادة التحميل', (await mohamed.page.locator(`text=${chatText}`).count()) > 0);

    section('6) البحث');
    await mohamed.page.goto(`${UI}/inbox`);
    await mohamed.page.fill('input[name="q"]', 'سري');
    await mohamed.page.press('input[name="q"]', 'Enter');
    await mohamed.page.waitForURL(/\/search/);
    const hit = mohamed.page.locator('mark:has-text("سري")');
    await hit.first().waitFor({ timeout: 15000 }).catch(() => undefined);
    check('mohamed: البحث يجد كلمة من نص المراسلة', (await hit.count()) > 0);

    if (process.env.SHOTS) {
      await ahmed.page.goto(`${UI}/mail/inbox`);
      await ahmed.page.locator('button:has-text("رد:")').first().click();
      await ahmed.page.waitForTimeout(2500);
      console.log(`    لقطة البريد: ${await shot(ahmed, 'mail')}`);
      await ahmed.page.goto(`${UI}/institutes`);
      await ahmed.page.waitForTimeout(2000);
      console.log(`    لقطة المعاهد: ${await shot(ahmed, 'institutes')}`);
      await mohamed.page.goto(`${UI}/chat`);
      await mohamed.page.waitForTimeout(3000);
      console.log(`    لقطة المحادثات: ${await shot(mohamed, 'chat')}`);
    }

    section('7) متصفح جديد يرى كل شيء فورًا (مثل Outlook)');
    // مسودة على متصفح محمد الأول، ثم «يضيع» المتصفح بكل بياناته المحلية.
    const draftSubject = `مسودة ${Date.now()}`;
    await mohamed.page.goto(`${UI}/mail/inbox`);
    await mohamed.page.click('button:has-text("رسالة جديدة")');
    await mohamed.page.locator('#subject').waitFor({ timeout: 15000 });
    await mohamed.page.fill('#to', 'أحمد');
    await mohamed.page.locator('[role="listbox"] [role="option"]:has-text("أحمد العتيبي")').first().click();
    await mohamed.page.fill('#subject', draftSubject);
    await mohamed.page.fill('#body', 'مسودة كُتبت على متصفح وأُرسلت من آخر.');
    await mohamed.page.click('button:has-text("حفظ كمسودة")');
    const draftSaved = await mohamed.page.locator('text=حُفظت المسودة').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('mohamed: حُفظت المسودة على الخادم', draftSaved);
    await mohamed.context.close();

    const mohamed2 = await newDevice(browser, 'mohamed', 'Mohamed@12345');
    check('متصفح جديد: الوارد مباشرة بلا اعتماد ولا مفتاح', (await bootstrap(mohamed2)) === null);
    const oldRow = mohamed2.page.locator(`button:has-text("${subject}")`);
    await oldRow.first().waitFor({ timeout: 30000 }).catch(() => undefined);
    check('المراسلة القديمة ظاهرة على المتصفح الجديد', (await oldRow.count()) > 0);
    if (await oldRow.count()) {
      await oldRow.first().click();
      await mohamed2.page.locator(`text=${body.slice(0, 20)}`).first().waitFor({ timeout: 20000 }).catch(() => undefined);
      check('نص المراسلة القديمة ظاهر على المتصفح الجديد', (await mohamed2.page.locator(`text=${body.slice(0, 20)}`).count()) > 0);
    }
    await mohamed2.page.goto(`${UI}/chat`);
    await mohamed2.page.locator(`text=${chatText}`).first().waitFor({ timeout: 30000 }).catch(() => undefined);
    check('رسالة الشات القديمة ظاهرة على المتصفح الجديد', (await mohamed2.page.locator(`text=${chatText}`).count()) > 0);

    await mohamed2.page.goto(`${UI}/mail/drafts`);
    const draftRow = mohamed2.page.locator(`button:has-text("${draftSubject}")`);
    await draftRow.first().waitFor({ timeout: 20000 }).catch(() => undefined);
    check('المسودة ظاهرة على المتصفح الجديد', (await draftRow.count()) > 0);
    if (await draftRow.count()) {
      await draftRow.first().click();
      await mohamed2.page.click('button:has-text("تحرير وإرسال")');
      await mohamed2.page.locator(`#subject[value="${draftSubject}"]`).waitFor({ timeout: 15000 }).catch(() => undefined);
      await mohamed2.page.getByRole('button', { name: 'إرسال', exact: true }).click();
      const draftSent = await mohamed2.page.waitForURL(/\/mail\/sent\//, { timeout: 30000 }).then(() => true).catch(() => false);
      check('أُرسلت المسودة من المتصفح الجديد', draftSent);
      await ahmed.page.goto(`${UI}/mail/inbox`);
      const got = ahmed.page.locator(`button:has-text("${draftSubject}")`);
      await got.first().waitFor({ timeout: 30000 }).catch(() => undefined);
      check('ahmed: وصلته المراسلة المرسلة من المسودة', (await got.count()) > 0);
    }

    // الحفظ التلقائي (2027-01-02): ما يتكتب يتحفظ في «المسودات» لوحده بعد ثانيتين، والانتقال لصفحة تانية
    // يحفظ آخر تعديل فورًا، و«تجاهل» يمسح المسودة اللي اتعملت تلقائيًا.
    {
      const p = mohamed2.page;
      const autoSubject = `تلقائي ${Date.now()}`;
      await p.goto(`${UI}/mail/inbox`);
      await p.click('button:has-text("رسالة جديدة")').catch(() => undefined);
      await p.locator('#subject').waitFor({ timeout: 15000 }).catch(() => undefined);
      await p.fill('#subject', autoSubject).catch(() => undefined);
      const autoSaved = await p.locator('[data-testid="autosave-status"][data-state="saved"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await p.fill('#body', 'سطر اتكتب قبل الانتقال مباشرة').catch(() => undefined);
      await p.locator('a[href="/mail/drafts"]').first().click({ timeout: 10000 }).catch(() => undefined);
      const autoRow = p.locator(`button:has-text("${autoSubject}")`);
      const listed = await autoRow.first().waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
      await autoRow.first().click().catch(() => undefined);
      const flushed = await p.locator('text=سطر اتكتب قبل الانتقال مباشرة').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      // «تجاهل» بعد الحفظ التلقائي: المسودة تتمسح.
      const gone = `يتجاهل ${Date.now()}`;
      await p.goto(`${UI}/mail/inbox`);
      await p.click('button:has-text("رسالة جديدة")').catch(() => undefined);
      await p.locator('#subject').waitFor({ timeout: 15000 }).catch(() => undefined);
      await p.fill('#subject', gone).catch(() => undefined);
      await p.locator('[data-testid="autosave-status"][data-state="saved"]').waitFor({ timeout: 15000 }).catch(() => undefined);
      await p.getByRole('button', { name: 'تجاهل' }).click({ timeout: 10000 }).catch(() => undefined);
      await p.waitForURL((u) => !u.pathname.includes("compose"), { timeout: 10000 }).catch(() => undefined);
      await p.goto(`${UI}/mail/drafts`);
      await autoRow.first().waitFor({ timeout: 20000 }).catch(() => undefined);
      const discarded = (await p.locator(`button:has-text("${gone}")`).count()) === 0;
      if (!autoSaved || !flushed || !discarded) console.log(`    لقطة: ${await shot(mohamed2, 'autosave')}`);
      check('الحفظ التلقائي: المكتوب يتحفظ في «المسودات» لوحده، والانتقال لصفحة تانية يحفظ آخر تعديل، و«تجاهل» يمسحها',
        autoSaved && listed && flushed && discarded, `saved=${autoSaved} listed=${listed} flushed=${flushed} discarded=${discarded}`);

      // إعادة المحاولة (2027-01-02): الخادم بيعيد التشغيل لحظة الإرسال (nginx يرد 502 صفحة HTML) —
      // الإرسال يتعاد لوحده والرسالة توصل مرة واحدة.
      const retrySubject = `إعادة ${Date.now()}`;
      await p.goto(`${UI}/mail/inbox`);
      await p.click('button:has-text("رسالة جديدة")').catch(() => undefined);
      await p.locator('#subject').waitFor({ timeout: 15000 }).catch(() => undefined);
      await p.fill('#to', 'أحمد').catch(() => undefined);
      await p.locator('[role="listbox"] [role="option"]:has-text("أحمد العتيبي")').first().click({ timeout: 10000 }).catch(() => undefined);
      await p.fill('#subject', retrySubject).catch(() => undefined);
      await p.fill('#body', 'رسالة وقت إعادة تشغيل الخادم').catch(() => undefined);
      await p.locator('[data-testid="autosave-status"][data-state="saved"]').waitFor({ timeout: 15000 }).catch(() => undefined);
      let failedOnce = 0;
      const flaky = async (route) => {
        if (failedOnce === 0 && ['POST', 'PATCH'].includes(route.request().method())) {
          failedOnce += 1;
          return route.fulfill({ status: 502, contentType: 'text/html', body: '<html><body>502 Bad Gateway</body></html>' });
        }
        return route.continue();
      };
      const errorsBefore = p.errors.length;
      await p.route(/\/api\/v1\/correspondences\//, flaky);
      await p.getByRole('button', { name: 'إرسال', exact: true }).click({ timeout: 10000 }).catch(() => undefined);
      const retried = await p.waitForURL(/\/mail\/sent\//, { timeout: 30000 }).then(() => true).catch(() => false);
      await p.unroute(/\/api\/v1\/correspondences\//, flaky);
      // الـ502 ده احنا اللي عاملينه: المتصفح بيسجله في الـconsole، ومش خطأ في الواجهة.
      p.errors.splice(errorsBefore, p.errors.length - errorsBefore,
        ...p.errors.slice(errorsBefore).filter((e) => !e.includes('502 (Bad Gateway)')));
      const once = await runPython(
        'from apps.correspondence.models import Correspondence as C; ' +
          'sent = C.objects.filter(sender__username="mohamed", status="sent").order_by("-sent_at")[:1]; ' +
          'from apps.correspondence.services import correspondence_content as cc; ' +
          `assert cc(sent[0])["subject"] == ${JSON.stringify(retrySubject)}; ` +
          `assert not [d for d in C.objects.filter(sender__username="mohamed", status="draft") if (cc(d) or {}).get("subject") == ${JSON.stringify(retrySubject)}]`,
      ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
      if (!retried) console.log(`    لقطة: ${await shot(mohamed2, 'send-retry')}`);
      check('إعادة المحاولة: 502 من nginx لحظة الإرسال والرسالة بتوصل لوحدها مرة واحدة (ومفيش مسودة فاضلة)',
        failedOnce === 1 && retried && once, `failed=${failedOnce} retried=${retried} once=${once}`);

      // «مسودة الرد» (2027-01-02): أحمد يبدأ رد ويسيب المراسلة لصفحة تانية — لما يرجع يلاقي الصندوق مفتوح
      // على اللي كتبه، و«تجاهل» يمسحه. ومحمد (طرف في نفس المراسلة) مايشوفش حاجة منه.
      const a = ahmed.page;
      await a.goto(`${UI}/mail/inbox`);
      const retryRow = a.locator(`button:has-text("${retrySubject}")`).first();
      await retryRow.click({ timeout: 20000 }).catch(() => undefined);
      await a.getByRole('button', { name: 'رد', exact: true }).first().click({ timeout: 15000 }).catch(() => undefined);
      await a.fill('[aria-label="نص الرد"]', 'رد لسه بيتكتب ومتسابش').catch(() => undefined);
      const replySaved = await a.locator('[data-testid="reply-autosave"][data-state="saved"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await a.locator('a[href="/mail/sent"]').first().click({ timeout: 10000 }).catch(() => undefined);
      await a.waitForURL(/\/mail\/sent/, { timeout: 10000 }).catch(() => undefined);
      await a.locator('a[href="/mail/inbox"]').first().click({ timeout: 10000 }).catch(() => undefined);
      await retryRow.click({ timeout: 20000 }).catch(() => undefined);
      const restored = await a.locator('[aria-label="نص الرد"]:has-text("رد لسه بيتكتب ومتسابش")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const sealedAndOwn = await runPython(
        'from apps.correspondence.models import ReplyDraft as R; r = R.objects.get(user__username="ahmed"); ' +
          'assert "بيتكتب".encode() not in bytes(r.content_enc); ' +
          'assert not R.objects.filter(user__username="mohamed").exists()',
      ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
      await a.getByTestId('reply-discard').click({ timeout: 10000 }).catch(() => undefined);
      await a.locator('[aria-label="نص الرد"]').waitFor({ state: 'detached', timeout: 10000 }).catch(() => undefined);
      const replyGone = await runPython('from apps.correspondence.models import ReplyDraft as R; assert not R.objects.exists()')
        .then(() => true).catch(() => false);
      if (!replySaved || !restored) console.log(`    لقطة: ${await shot(ahmed, 'reply-draft')}`);
      check('مسودة الرد: الرد اللي بيتكتب يتحفظ لوحده، والرجوع للمراسلة يفتح الصندوق عليه، ومتشفّر ولصاحبه بس، و«تجاهل» يمسحه',
        replySaved && restored && sealedAndOwn && replyGone, `saved=${replySaved} restored=${restored} sealed=${sealedAndOwn} gone=${replyGone}`);
    }

    section('7ب) الأرشيف المركزي');
    const archivist = await newDevice(browser, 'archivist', 'Archivist@12345');

    const archSubject = `مؤرشفة ${Date.now()}`;
    const archBody = 'نص رسمي يُحفظ في الأرشيف المركزي.';
    await ahmed.page.goto(`${UI}/mail/inbox`);
    await ahmed.page.click('button:has-text("رسالة جديدة")');
    await ahmed.page.locator('#subject').waitFor({ timeout: 15000 });
    await ahmed.page.fill('#to', 'محمد');
    await ahmed.page.locator('[role="listbox"] [role="option"]:has-text("محمد الشهري")').first().click();
    await ahmed.page.selectOption('#classification', 'institutional_archive_eligible');
    const notice = ahmed.page.locator('[data-testid="archive-notice"]');
    await notice.waitFor({ timeout: 10000 }).catch(() => undefined);
    check('ahmed: يرى قبل الإرسال أنها ستتاح للأرشيف', (await notice.innerText().catch(() => '')).includes('للأرشيف المركزي'));
    await ahmed.page.fill('#subject', archSubject);
    await ahmed.page.fill('#body', archBody);
    await ahmed.page.getByRole('button', { name: 'إرسال', exact: true }).click();
    const archSent = await ahmed.page.waitForURL(/\/mail\/sent\//, { timeout: 30000 }).then(() => true).catch(() => false);
    if (!archSent) console.log(`    لم تُرسل: ${(await ahmed.page.locator('.text-red-700, .text-red-600').allInnerTexts()).join(' | ')} — ${await shot(ahmed, 'archive-send')}`);
    check('ahmed: أُرسلت المراسلة المصنّفة للأرشفة', archSent);

    await archivist.page.goto(`${UI}/archive`);
    const archRow = archivist.page.locator('button:has-text("أحمد العتيبي")');
    await archRow.first().waitFor({ timeout: 20000 }).catch(() => undefined);
    check('archivist: مراسلة واحدة فقط في الأرشيف (غير المصنّف لا يُؤرشف)', (await archRow.count()) === 1);
    if (await archRow.count()) {
      await archRow.first().click();
      const viewer = archivist.page.locator('[data-testid="archive-viewer"]');
      await viewer.waitFor({ timeout: 20000 }).catch(() => undefined);
      const text = await viewer.innerText().catch(() => '');
      if (!text.includes(archBody)) console.log(`    لقطة: ${await shot(archivist, 'archive-view')} — console: ${archivist.page.errors.join(' | ')}`);
      check('archivist: فتح المراسلة المؤرشفة', text.includes(archSubject) && text.includes(archBody));
    }

    section('7د) البريد الخارجي — استقبال (كأنبوب Postfix) ورد عبر Brevo');
    const brevo = startBrevoMock();
    await runPython("from apps.accounts.models import User; from apps.external_mail.models import ExternalMailbox; "
      + "ExternalMailbox.objects.update_or_create(user=User.objects.get(username='ahmed'), defaults={'sending_enabled': True})");
    const extSubject = `عرض توريد ${Date.now()}`;
    const extBody = 'نرفق لكم عرض الأسعار المطلوب للفصل القادم.';
    const raw = [
      'From: Supplier Co <sales@supplier.example>',
      `To: ahmed@${MAIL_DOMAIN}`,
      `Subject: =?utf-8?B?${Buffer.from(extSubject).toString('base64')}?=`,
      'Message-ID: <offer-1@supplier.example>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(extBody).toString('base64'),
      '',
    ].join('\r\n');
    check('Postfix: سُلّمت الرسالة لأحمد (كود 0)', (await deliverMail(raw, `ahmed@${MAIL_DOMAIN}`)) === 0);
    check('Postfix: عنوان غير موجود يُرفض (كود 67)', (await deliverMail(raw, `nobody@${MAIL_DOMAIN}`)) === 67);

    await ahmed.page.goto(`${UI}/mail/external`);
    const extRow = ahmed.page.locator(`button:has-text("${extSubject}")`);
    await extRow.first().waitFor({ timeout: 30000 }).catch(() => undefined);
    if (!(await extRow.count())) console.log(`    لقطة: ${await shot(ahmed, 'external-list')} — console: ${ahmed.page.errors.join(' | ')}`);
    check('ahmed: الرسالة الخارجية في المجلد', (await extRow.count()) > 0);
    if (await extRow.count()) {
      await extRow.first().click();
      const reader = ahmed.page.locator('[data-testid="external-reader"]');
      await reader.locator(`text=${extBody.slice(0, 15)}`).first().waitFor({ timeout: 20000 }).catch(() => undefined);
      const text = await reader.innerText().catch(() => '');
      check('ahmed: النص ظاهر مع تحذير «مرسل غير موثّق»', text.includes(extBody.slice(0, 15)) && text.includes('لم يُتحقق من هوية المرسل'));
      if (process.env.SHOTS) console.log(`    لقطة البريد الخارجي: ${await shot(ahmed, 'external-read')}`);
      await reader.getByRole('button', { name: 'رد', exact: true }).click();
      const compose = ahmed.page.locator('[data-testid="external-compose"]');
      await compose.waitFor({ timeout: 10000 });
      await ahmed.page.locator('#ext-to[value="sales@supplier.example"]').waitFor({ timeout: 10000 }).catch(() => undefined);
      check('ahmed: الرد مملوء بعنوان المرسل والتحذير ظاهر', (await ahmed.page.inputValue('#ext-to')) === 'sales@supplier.example'
        && (await compose.innerText()).includes('ستخرج إلى خارج النظام'));
      await ahmed.page.fill('#ext-body', 'شكرًا، استلمنا العرض.');
      await ahmed.page.click('button:has-text("إرسال للخارج")');
      const sentOk = await ahmed.page.waitForURL(/\/mail\/external\/[0-9a-f-]{36}$/, { timeout: 20000 }).then(() => true).catch(() => false);
      const call = brevoCalls.find((c) => c.url === '/v3/smtp/email');
      check('Brevo: أُرسل باسم أحمد ومن عنوانه ومربوطًا بالأصل', sentOk && call
        && call.json.sender.email === `ahmed@${MAIL_DOMAIN}` && call.json.to[0].email === 'sales@supplier.example'
        && call.json.headers['In-Reply-To'] === '<offer-1@supplier.example>' && call.headers['api-key'] === 'ui-smoke-key');
      await ahmed.page.locator('text=شكرًا، استلمنا العرض.').first().waitFor({ timeout: 20000 }).catch(() => undefined);
      check('ahmed: نسخة الرد المرسل محفوظة لديه', (await ahmed.page.locator('text=شكرًا، استلمنا العرض.').count()) > 0);

      // المورد يرد على ردنا (بلا رقم رسالة نعرفه — «Re:» ونفس العنوان): يدخل المحادثة نفسها.
      const replyBody = 'تم، نرسل الشحنة الأحد.';
      const replyRaw = [
        'From: Supplier Co <sales@supplier.example>',
        `To: ahmed@${MAIL_DOMAIN}`,
        `Subject: =?utf-8?B?${Buffer.from(`Re: ${extSubject}`).toString('base64')}?=`,
        'Message-ID: <offer-2@supplier.example>',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(replyBody).toString('base64'),
        '',
      ].join('\r\n');
      await deliverMail(replyRaw, `ahmed@${MAIL_DOMAIN}`);
      await ahmed.page.goto(`${UI}/mail/external`);
      const convRow = ahmed.page.locator(`button:has-text("${extSubject}")`);
      await convRow.first().locator('[data-testid="thread-count"]').waitFor({ timeout: 30000 }).catch(() => undefined);
      const rowCount = await convRow.count();
      const badge = rowCount ? await convRow.first().locator('[data-testid="thread-count"]').innerText().catch(() => '') : '';
      check('محادثة خارجية: صف واحد بعدّاد 3 (الأصل + ردي + رد المورد)', rowCount === 1 && badge === '3', `rows=${rowCount} badge=${badge}`);
      if (rowCount) {
        await convRow.first().click();
        const others = ahmed.page.locator('[data-testid="thread-others"] [data-testid="thread-item"]');
        await others.first().waitFor({ timeout: 20000 }).catch(() => undefined);
        const readerText = await ahmed.page.locator('[data-testid="external-reader"]').first().innerText().catch(() => '');
        check('محادثة خارجية: رد المورد مفتوح وتحته ردي والأصل', readerText.includes(replyBody) && (await others.count()) === 2);
        if (process.env.SHOTS) console.log(`    لقطة المحادثة الخارجية: ${await shot(ahmed, 'external-thread')}`);
      }
    }

    // رسالة منسّقة (HTML) كما تصل من أنظمة المهام: تُعرض بتنسيقها، بلا سكربت، والصور محجوبة حتى الطلب.
    const htmlSubject = `إسناد مهمة ${Date.now()}`;
    const pixel = `http://127.0.0.1:${BREVO_PORT}/pixel.gif`;
    const htmlBody = `<table width="600"><tr><td bgcolor="#0a6ed1" style="color:#ffffff;font-weight:bold">نظام إدارة المهام</td></tr>`
      + `<tr><td>مرحبًا <b>أحمد</b>، <a href="https://tasks.example/t/5791">مهمة رقم 5791</a></td></tr></table>`
      + `<img src="${pixel}" alt="logo"><script>window.__pwned = 1</script><p onclick="window.__pwned = 2">نص</p>`;
    const htmlRaw = [
      'From: Task Manager <tasks@supplier.example>',
      `To: ahmed@${MAIL_DOMAIN}`,
      `Subject: =?utf-8?B?${Buffer.from(htmlSubject).toString('base64')}?=`,
      'Message-ID: <task-1@supplier.example>',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(htmlBody).toString('base64'),
      '',
    ].join('\r\n');
    await deliverMail(htmlRaw, `ahmed@${MAIL_DOMAIN}`);
    await ahmed.page.goto(`${UI}/mail/external`);
    const htmlRow = ahmed.page.locator(`button:has-text("${htmlSubject}")`).first();
    await htmlRow.waitFor({ timeout: 30000 }).catch(() => undefined);
    await htmlRow.click().catch(() => undefined);
    const mailHtml = ahmed.page.locator('[data-testid="external-html"]');
    await mailHtml.locator('b').first().waitFor({ timeout: 20000 }).catch(() => undefined);
    const rendered = await mailHtml.evaluate((host) => {
      const td = host.shadowRoot?.querySelector('td[bgcolor]');
      const a = host.shadowRoot?.querySelector('a');
      return {
        bold: host.shadowRoot?.querySelector('b')?.textContent ?? '',
        color: td ? getComputedStyle(td).color : '',
        link: a ? `${a.getAttribute('href')}|${a.getAttribute('target')}` : '',
        imgSrc: host.shadowRoot?.querySelector('img')?.getAttribute('src') ?? null,
      };
    }).catch(() => ({}));
    if (process.env.SHOTS) console.log(`    لقطة الرسالة المنسّقة: ${await shot(ahmed, 'external-html')}`);
    check('HTML: التنسيق ظاهر (عريض، لون الخلية، رابط في تبويب جديد)', rendered.bold === 'أحمد'
      && rendered.color === 'rgb(255, 255, 255)' && rendered.link === 'https://tasks.example/t/5791|_blank', JSON.stringify(rendered));
    const pixelHits = () => brevoCalls.filter((c) => c.url === '/pixel.gif').length;
    check('HTML: لا سكربت ولا معالج أحداث، والصورة الخارجية لم تُحمَّل', rendered.imgSrc === null && pixelHits() === 0
      && (await ahmed.page.evaluate(() => window.__pwned ?? 0)) === 0);
    await ahmed.page.getByRole('button', { name: 'إظهار الصور' }).click().catch(() => undefined);
    await ahmed.page.waitForTimeout(1500);
    check('HTML: «إظهار الصور» يحمّلها عند الطلب', pixelHits() > 0);
    await ahmed.page.getByRole('button', { name: 'إعادة توجيه' }).click().catch(() => undefined);
    await ahmed.page.locator('#ext-subject').waitFor({ timeout: 10000 }).catch(() => undefined);
    await ahmed.page.waitForFunction(() => document.querySelector('#ext-subject')?.value.startsWith('Fwd:'), null, { timeout: 10000 })
      .catch(() => undefined);
    check('إعادة توجيه: العنوان Fwd: والنص الأصلي في المحرر', (await ahmed.page.inputValue('#ext-subject').catch(() => '')) === `Fwd: ${htmlSubject}`
      && (await ahmed.page.inputValue('#ext-body').catch(() => '')).includes('رسالة محوّلة')
      && (await ahmed.page.inputValue('#ext-to').catch(() => 'x')) === '');

    // رسالة واحدة لموظف وعنوان خارجي معًا، والعنوان يُحفظ ويُقترح بعد ذلك.
    const mixedSubject = `داخلي وخارجي ${Date.now()}`;
    const callsBefore = brevoCalls.filter((c) => c.url === '/v3/smtp/email').length;
    await ahmed.page.goto(`${UI}/mail/inbox`);
    await ahmed.page.click('button:has-text("رسالة جديدة")');
    await ahmed.page.locator('#subject').waitFor({ timeout: 15000 });
    await ahmed.page.fill('#to', 'محمد');
    await ahmed.page.locator('[role="listbox"] [role="option"]:has-text("محمد الشهري")').first().click();
    await ahmed.page.fill('#to', 'أحمد صلاح <ahmed.salah@ararhni.example>');
    await ahmed.page.press('#to', 'Enter');
    const chip = await ahmed.page.locator('[data-testid="external-chip"]').first().innerText({ timeout: 10000 }).catch(() => '');
    const noticeShown = await ahmed.page.locator('[data-testid="external-notice"]').isVisible().catch(() => false);
    await ahmed.page.fill('#subject', mixedSubject);
    await ahmed.page.fill('#body', 'نفس الرسالة للزميل وللعنوان الخارجي.');
    // مرفقين، واحد 3 م.ب: أكبر من حد JSON على الخادم — كان بيفشل للخارج بـ«خطأ في الإرسال» (2026-12-29).
    // دلوقتي بيترفعوا مرة واحدة، والخارجي ياخدهم بمعرّفهم.
    const bigPdf = Buffer.concat([Buffer.from('%PDF-1.4 '), Buffer.alloc(3 * 1024 * 1024, 120)]);
    await ahmed.page.locator('form input[type="file"]').first().setInputFiles([
      { name: 'جلسة رقم 1.pdf', mimeType: 'application/pdf', buffer: bigPdf },
      { name: 'اثبات.png', mimeType: 'image/png', buffer: Buffer.from('png-proof-ok') },
    ]).catch(() => undefined);
    // حجم طلب الإرسال للخارج: صغير، لأن الملفات بتروح بمعرّفها مش بمحتواها.
    let sendBodySize = -1;
    const onExtReq = (req) => { if (req.url().includes('/external-mail/send/')) sendBodySize = req.postDataBuffer()?.length ?? -1; };
    ahmed.page.on('request', onExtReq);
    await ahmed.page.getByRole('button', { name: 'إرسال', exact: true }).click();
    const mixedSent = await ahmed.page.waitForURL(/\/mail\/sent\/[0-9a-f-]{36}$/, { timeout: 30000 }).then(() => true).catch(() => false);
    ahmed.page.off('request', onExtReq);
    const mixedCall = brevoCalls.filter((c) => c.url === '/v3/smtp/email')[callsBefore];
    const extFiles = (mixedCall?.json.attachment ?? []).map((a) => [a.name, Buffer.from(a.content, 'base64').length]);
    check('رسالة لموظف وعنوان خارجي بمرفق 3 م.ب: تخرج للخارج بالمرفقين بحجمهم (من غير ما تترفع مرتين)',
      mixedSent && extFiles.length === 2 && extFiles.some(([n, len]) => n === 'جلسة رقم 1.pdf' && len === bigPdf.length)
        && extFiles.some(([n, len]) => n === 'اثبات.png' && len === 12) && sendBodySize > 0 && sendBodySize < 100_000,
      `sent=${mixedSent} files=${JSON.stringify(extFiles)} sendBody=${sendBodySize}`);
    check('رسالة واحدة: تصل للموظف داخليًا وتخرج للعنوان الخارجي باسمه', mixedSent && chip.includes('أحمد صلاح') && noticeShown
      && mixedCall?.json.subject === mixedSubject && mixedCall.json.to[0].email === 'ahmed.salah@ararhni.example'
      && mixedCall.json.to[0].name === 'أحمد صلاح', JSON.stringify(mixedCall?.json.to ?? null));
    // متصفح محمد أُغلق سابقًا؛ نتحقق من الخادم أنه مشارك مستلم في المراسلة المرسلة.
    const sentId = ahmed.page.url().split('/').pop();
    const mohamedGot = await runPython(
      `from apps.correspondence.models import Correspondence as C; c = C.objects.get(id=${JSON.stringify(sentId)}); ` +
        `assert c.status != "draft" and c.participants.filter(user__username="mohamed", kind="to").exists(); ` +
        'from apps.correspondence.models import EncryptedAttachment as A; ' +
        'assert A.objects.filter(correspondence=c).count() == 2, "internal attachments"',
    ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
    check('mohamed: مستلم نفس الرسالة داخليًا', mohamedGot);
    await ahmed.page.click('button:has-text("رسالة جديدة")');
    await ahmed.page.locator('#subject').waitFor({ timeout: 15000 });
    await ahmed.page.fill('#to', 'صلاح');
    const remembered = ahmed.page.locator('[data-testid="external-suggestion"]:has-text("أحمد صلاح")').first();
    const rememberedOk = await remembered.waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    await remembered.click().catch(() => undefined);
    const chipAgain = await ahmed.page.locator('[data-testid="external-chip"]').first().innerText({ timeout: 5000 }).catch(() => '');
    check('دفتر العناوين: كتابة الاسم تقترح العنوان المحفوظ', rememberedOk && chipAgain.includes('ahmed.salah@ararhni.example'));
    brevo.close();

    section('7ج) الموبايل (PWA) — شاشة 412×915 لمس');
    const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
    const sara = await newDevice(browser, 'sara', 'Sara@12345', phone);
    const saraBoot = await bootstrap(sara);
    check('sara (موبايل): دخلت ورأت الوارد', saraBoot === null, saraBoot ?? '');
    const noHScroll = async (dev) => dev.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    check('موبايل: الشريط السفلي ظاهر والعمود الجانبي مخفي', (await sara.page.locator('nav[aria-label="الأقسام"]:visible').count()) === 1
      && (await sara.page.locator('a:has-text("المزيد"):visible').count()) === 1);
    check('موبايل: لا تمرير أفقي في الوارد', await noHScroll(sara));

    const mobSubject = `للموبايل ${Date.now()}`;
    const mobBody = 'مراسلة تُقرأ على شاشة الموبايل.';
    await ahmed.page.goto(`${UI}/mail/inbox`);
    await ahmed.page.click('button:has-text("رسالة جديدة")');
    await ahmed.page.locator('#subject').waitFor({ timeout: 15000 });
    await ahmed.page.fill('#to', 'سارة');
    await ahmed.page.locator('[role="listbox"] [role="option"]:has-text("سارة القحطاني")').first().click();
    await ahmed.page.fill('#subject', mobSubject);
    await ahmed.page.fill('#body', mobBody);
    await ahmed.page.getByRole('button', { name: 'إرسال', exact: true }).click();
    await ahmed.page.waitForURL(/\/mail\/sent\//, { timeout: 30000 }).catch(() => undefined);

    await sara.page.goto(`${UI}/mail/inbox`);
    const mobRow = sara.page.locator(`button:has-text("${mobSubject}")`);
    await mobRow.first().waitFor({ timeout: 30000 }).catch(() => undefined);
    check('sara (موبايل): المراسلة في القائمة', (await mobRow.count()) > 0);
    if (process.env.SHOTS) console.log(`    لقطة قائمة الموبايل: ${await shot(sara, 'mobile-list')}`);
    if (await mobRow.count()) {
      await mobRow.first().tap();
      await sara.page.locator(`text=${mobBody}`).first().waitFor({ timeout: 20000 }).catch(() => undefined);
      const listGone = !(await sara.page.locator(`button:has-text("${mobSubject}")`).first().isVisible().catch(() => false));
      check('sara (موبايل): الرسالة تملأ الشاشة (القائمة مخفية)', listGone && (await sara.page.locator(`text=${mobBody}`).count()) > 0);
      check('موبايل: لا تمرير أفقي في الرسالة', await noHScroll(sara));
      if (process.env.SHOTS) console.log(`    لقطة رسالة الموبايل: ${await shot(sara, 'mobile-read')}`);
      await sara.page.locator('button[aria-label="رجوع للقائمة"]').tap();
      await mobRow.first().waitFor({ timeout: 10000 }).catch(() => undefined);
      check('sara (موبايل): زر الرجوع يعيد القائمة', await mobRow.first().isVisible().catch(() => false));
    }
    await sara.page.goto(`${UI}/chat`);
    await sara.page.locator('text=الرسائل المباشرة').first().waitFor({ timeout: 20000 }).catch(() => undefined);
    check('sara (موبايل): المحادثات تبدأ بالقائمة لا بمحادثة', /\/chat\/?$/.test(new URL(sara.page.url()).pathname));
    check('موبايل: لا تمرير أفقي في المحادثات', await noHScroll(sara));

    const manifest = await sara.page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
    const iconsOk = await sara.page.evaluate(async (icons) => (await Promise.all(icons.map((i) => fetch(i.src)))).every((r) => r.ok), manifest.icons);
    check('PWA: manifest بأيقونات 192/512 و maskable وعرض standalone', manifest.display === 'standalone' && iconsOk
      && manifest.icons.some((i) => i.purpose === 'maskable') && manifest.icons.some((i) => i.sizes === '512x512'));
    const swOk = await sara.page.evaluate(async () => Boolean(await navigator.serviceWorker.getRegistration('/')));
    check('PWA: service worker مسجّل', swOk);

    section('8) تصدير التقارير إلى Excel');
    const manager = await newDevice(browser, 'manager', 'Manager@12345');
    // قسم «الإدارة» لمدير النظام والمدير التنفيذي فقط: لا يظهر لمدير الفرع، ورابطه المباشر يعود للبريد.
    await manager.page.goto(`${UI}/reports`);
    const bounced = await manager.page.waitForURL(/\/mail\/inbox/, { timeout: 15000 }).then(() => true).catch(() => false);
    const railLabels = await manager.page.locator('nav[aria-label="الأقسام"]').first().innerText().catch(() => '');
    await admin.page.goto(`${UI}/mail/inbox`);
    const adminRail = await admin.page.locator('nav[aria-label="الأقسام"]').first().innerText({ timeout: 15000 }).catch(() => '');
    check('قسم الإدارة: يظهر للمسؤول، ومخفي عن مدير الفرع ورابطه يعود للبريد',
      bounced && railLabels.includes('التعاميم') && !railLabels.includes('الإدارة') && adminRail.includes('الإدارة'));
    await admin.page.goto(`${UI}/reports`);
    const excelBtn = admin.page.locator('button:has-text("Excel")');
    await excelBtn.waitFor({ timeout: 20000 });
    await admin.page.locator('text=مراسلات مرسلة').first().waitFor({ timeout: 20000 }).catch(() => undefined);
    const [download] = await Promise.all([
      admin.page.waitForEvent('download', { timeout: 20000 }).catch(() => null),
      excelBtn.click(),
    ]);
    let xlsxOk = false;
    if (download) {
      const file = path.join(ARTIFACTS, 'report.xlsx');
      await download.saveAs(file);
      const { readFileSync } = await import('node:fs');
      const head = readFileSync(file).subarray(0, 2).toString('latin1');
      xlsxOk = head === 'PK' && download.suggestedFilename().endsWith('.xlsx');
    }
    if (!xlsxOk) console.log(`    لقطة: ${await shot(admin, 'export')} — console: ${admin.page.errors.join(' | ')}`);
    check('المسؤول: نزّل التقرير كملف Excel', xlsxOk);

    section('8ب) الأدوار الخمسة والتعاميم');
    // المسؤول يسند «مدير إقليمي» لمحمد على فرعين بمربعات الاختيار.
    await runPython(
      "from apps.org.models import Branch, Institute; i = Branch.objects.get(name='فرع الرياض').institute; " +
        "Branch.objects.get_or_create(institute=i, code='JED', defaults={'name': 'فرع جدة'})",
    );
    // حساب معطّل (مؤرشف) يحمل دورًا قديمًا: لا يظهر في الإسنادات ولا في تنبيه «أدوار قديمة».
    await runPython(
      'from apps.accounts.models import User; from apps.authorization.models import Role, UserRoleAssignment; ' +
        'u = User.objects.create_user(username="old.hr", password="Old#Pass12345", first_name="قديم", last_name="معطّل"); ' +
        'UserRoleAssignment.objects.create(user=u, role=Role.objects.get(code="hr_admin")); ' +
        'u.is_active = False; u.save(update_fields=["is_active"])',
    );
    await admin.page.goto(`${UI}/roles`);
    await admin.page.getByText('مدير النظام').first().waitFor({ timeout: 15000 }).catch(() => undefined);
    await admin.page.getByText('old.hr').first().waitFor({ timeout: 3000 }).catch(() => undefined);
    const archivedHidden = !(await admin.page.getByText('مسؤول موارد بشرية').count().catch(() => 1))
      && !(await admin.page.getByText('old.hr').count().catch(() => 1));
    check('الأدوار: الحساب المعطّل لا يظهر في الإسنادات ولا في «أدوار قديمة»', archivedHidden);
    await admin.page.getByRole('button', { name: 'إسناد دور' }).click({ timeout: 15000 }).catch(() => undefined);
    await admin.page.fill('#as-user', 'محمد').catch(() => undefined);
    await admin.page.locator('[role="listbox"] [role="option"]:has-text("محمد الشهري")').first().click({ timeout: 10000 }).catch(() => undefined);
    await admin.page.locator('[role="dialog"] h3').click().catch(() => undefined); // يغلق قائمة الأسماء
    const roleOptions = await admin.page.locator('#as-role option').allTextContents().catch(() => []);
    await admin.page.selectOption('#as-role', 'regional_manager').catch(() => undefined);
    const boxes = admin.page.locator('[role="dialog"] fieldset input[type="checkbox"]');
    await boxes.first().waitFor({ timeout: 10000 }).catch(() => undefined);
    await boxes.nth(0).check().catch(() => undefined);
    await boxes.nth(1).check().catch(() => undefined);
    await admin.page.locator('[role="dialog"] button[type="submit"]:has-text("إسناد")').click({ timeout: 10000 }).catch(() => undefined);
    // صف واحد لمحمد، فيه دور «مدير إقليمي» مرتين (فرعان) بجانب دوره كموظف.
    const mohamedRow = admin.page.locator('[data-testid="assignment-user-row"]', { hasText: 'محمد الشهري' });
    const rmChips = mohamedRow.locator('button[aria-label="سحب دور مدير إقليمي"]');
    await rmChips.nth(1).waitFor({ timeout: 15000 }).catch(() => undefined);
    const fiveRoles = ['موظف', 'مدير فرع', 'مدير إقليمي', 'مدير تنفيذي', 'مدير النظام'].every((n) => roleOptions.includes(n));
    check('الأدوار: خمسة أدوار فقط، والإقليمي يُسند على عدة فروع — في صف الموظف نفسه',
      fiveRoles && roleOptions.length === 6 && (await mohamedRow.count()) === 1 && (await rmChips.count()) === 2,
      `options=${roleOptions.join('|')} rows=${await mohamedRow.count()} chips=${await rmChips.count()}`);

    // المدير الإقليمي: «كل فروعي» متاحة ولا «جميع المعاهد».
    await mohamed2.page.goto(`${UI}/announcements/new`);
    await mohamed2.page.locator('#target option').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
    const rmTargets = await mohamed2.page.locator('#target option').allTextContents().catch(() => []);
    check('التعاميم: المدير الإقليمي يرى «كل فروعي» لا «جميع المعاهد»',
      rmTargets[0] === 'كل فروعي' && !rmTargets.includes('جميع المعاهد'), rmTargets.join('|'));

    // مدير الفرع: فرعه فقط، وينشر عليه.
    await manager.page.goto(`${UI}/announcements/new`);
    await manager.page.locator('#target option').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
    const bmTargets = await manager.page.locator('#target option').allTextContents().catch(() => []);
    const bmUnits = await manager.page.locator('#unit option').allTextContents().catch(() => []);
    await manager.page.fill('#ann-subject', 'تعميم فرع الرياض').catch(() => undefined);
    // خطاب PDF مع التعميم (بلا نص): يُرفع عند النشر ويصل للمستلمين.
    const annPdf = path.join(work, 'circular-letter.pdf');
    await runPython(`from PIL import Image; Image.new("RGB", (1240, 1754), "white").save(${JSON.stringify(annPdf)}, "PDF")`);
    await manager.page.setInputFiles('#ann-files', annPdf).catch(() => undefined);
    const annFileListed = await manager.page.locator('[data-testid="ann-files-list"]', { hasText: 'circular-letter.pdf' }).waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    await manager.page.locator('button[type="submit"]').last().click({ timeout: 10000 }).catch(() => undefined);
    await manager.page.getByRole('button', { name: 'نشر' }).click({ timeout: 15000 }).catch(() => undefined);
    const publishedOk = await manager.page.waitForURL(/\/announcements\/[0-9a-f-]{36}$/, { timeout: 15000 }).then(() => true).catch(() => false);
    check('التعاميم: مدير الفرع ينشر على فرعه فقط',
      bmTargets[0] === 'فرع' && !bmTargets.includes('جميع المعاهد') && bmUnits.filter((u) => u !== 'اختر…').length === 1 && publishedOk,
      `targets=${bmTargets.join('|')} units=${bmUnits.join('|')} published=${publishedOk}`);
    const annUrl = manager.page.url();
    const pubSeesFile = await manager.page.locator('[data-testid="ann-file"]', { hasText: 'circular-letter.pdf' }).waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    // أحمد (موظف فرع الرياض) يفتح التعميم وينزّل الخطاب.
    await ahmed.page.goto(annUrl);
    const [annDl] = await Promise.all([
      ahmed.page.waitForEvent('download', { timeout: 20000 }).catch(() => null),
      ahmed.page.locator('[data-testid="ann-file"]', { hasText: 'circular-letter.pdf' }).click({ timeout: 15000 }).catch(() => undefined),
    ]);
    check('التعاميم: خطاب PDF يُرفق بالتعميم، ويظهر للناشر، والمستلم ينزّله',
      annFileListed && pubSeesFile && Boolean(annDl) && annDl.suggestedFilename() === 'circular-letter.pdf',
      `listed=${annFileListed} publisher=${pubSeesFile} dl=${annDl?.suggestedFilename()}`);

    // مدير النظام: «متابعة التعاميم» يعرض تعميم مدير الفرع بأعداده، والضغط يفتح تقرير الالتزام —
    // والعنوان لا يظهر له إلا إن كان من المستلمين.
    const adminIsRecipient = await runPython(
      "from apps.announcements.models import AnnouncementRecipient as R; " +
        "assert R.objects.filter(user__username='admin', announcement__publisher__username='manager').exists()",
    ).then(() => true).catch(() => false);
    await admin.page.goto(`${UI}/announcements`);
    await admin.page.getByRole('tab', { name: 'متابعة التعاميم' }).click({ timeout: 15000 }).catch(() => undefined);
    const trackRow = admin.page.locator('[data-testid="tracking-row"]', { hasText: 'خالد' }).first();
    const trackListed = await trackRow.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const titleShown = (await admin.page.locator('main').innerText().catch(() => '')).includes('تعميم فرع الرياض');
    await trackRow.click({ timeout: 10000 }).catch(() => undefined);
    const reportOpen = await admin.page.locator('text=تقرير الالتزام').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('التعاميم: مدير النظام يتابع تعميمًا لم يصدره من «متابعة التعاميم» (والعنوان للمستلم فقط)',
      trackListed && reportOpen && titleShown === adminIsRecipient,
      `listed=${trackListed} report=${reportOpen} title=${titleShown} recipient=${adminIsRecipient}`);

    // موظف انضم لفرع الرياض بعد النشر: التقرير يعرضه، و«إرساله لهم» يوصله التعميم.
    await runPython(
      "import datetime; from apps.accounts.models import User; from apps.org.models import Branch, EmployeeMembership; " +
        "b = Branch.objects.get(name='فرع الرياض'); u = User.objects.create(username='late.joiner', full_name='منضم متأخر'); " +
        "EmployeeMembership.objects.create(user=u, institute=b.institute, branch=b, is_primary=True, started_on=datetime.date.today())",
    );
    await admin.page.reload();
    await admin.page.getByRole('tab', { name: 'متابعة التعاميم' }).click({ timeout: 15000 }).catch(() => undefined);
    await admin.page.locator('[data-testid="tracking-row"]', { hasText: 'خالد' }).first().click({ timeout: 15000 }).catch(() => undefined);
    const lateBox = admin.page.locator('[data-testid="announcement-new-members"]');
    const lateShown = await lateBox.filter({ hasText: 'منضم متأخر' }).waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await lateBox.getByRole('button', { name: 'إرساله لهم' }).click({ timeout: 10000 }).catch(() => undefined);
    const lateSent = await admin.page.locator('text=وصل التعميم إلى').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const lateGot = lateSent && await runPython(
      "from apps.announcements.models import AnnouncementRecipient as R; from apps.notifications.models import Notification as N; " +
        "assert R.objects.filter(user__username='late.joiner', announcement__publisher__username='manager').exists(); " +
        "assert N.objects.filter(user__username='late.joiner', kind='announcement').exists()",
    ).then(() => true).catch(() => false);
    check('التعاميم: من انضم بعد النشر يظهر في التقرير و«إرساله لهم» يوصله التعميم', lateShown && lateGot,
      `shown=${lateShown} sent=${lateSent} got=${lateGot}`);

    // تقرير الالتزام (2026-12-29): المربعات فلتر، و«حفظ PDF» بيطبع الجدول المفلتر كله لوحده.
    {
      const ap = admin.page;
      const tileNum = async (key) => Number((await ap.getByTestId(`compliance-filter-${key}`).locator('div').first().innerText().catch(() => '-1')).trim());
      const total = await tileNum('all');
      const readN = await tileNum('read');
      await ap.getByTestId('compliance-filter-read').click({ timeout: 10000 }).catch(() => undefined);
      const readRows = await ap.getByTestId('compliance-row').count();
      const shownText = await ap.getByTestId('compliance-shown').innerText().catch(() => '');
      const pressed = await ap.getByTestId('compliance-filter-read').getAttribute('aria-pressed').catch(() => null);
      await ap.getByTestId('compliance-filter-read').click({ timeout: 10000 }).catch(() => undefined); // تاني = الكل
      const allRows = await ap.getByTestId('compliance-row').count();
      await ap.getByTestId('compliance-filter-delivered').click({ timeout: 10000 }).catch(() => undefined);
      const deliveredN = await tileNum('delivered');
      await ap.evaluate(() => {
        window.__printed = [];
        window.print = () => {
          const sheet = document.querySelector('[data-testid="compliance-print"]');
          window.__printed.push({
            rows: sheet ? sheet.querySelectorAll('[data-testid="compliance-row"]').length : -1,
            title: document.title,
            hidden: getComputedStyle(document.getElementById('root')).display,
            cls: document.body.classList.contains('print-one'),
          });
        };
      });
      await ap.getByTestId('compliance-pdf').click({ timeout: 10000 }).catch(() => undefined);
      await ap.waitForFunction(() => (window.__printed ?? []).length > 0, null, { timeout: 10000 }).catch(() => undefined);
      const printed = await ap.evaluate(() => (window.__printed ?? [])[0] ?? null);
      const cleaned = await ap.waitForFunction(() => !document.body.classList.contains('print-one') && !document.querySelector('[data-testid="compliance-print"]'), null, { timeout: 5000 }).then(() => true).catch(() => false);
      // فلتر الفرع: الصفوف كلها من الفرع، والمربع «المستلمون» = عددهم. (لو كلهم فرع واحد، القايمة مش بتظهر.)
      await ap.getByTestId('compliance-filter-delivered').click({ timeout: 10000 }).catch(() => undefined); // رجّع الكل
      const branchCells = async () => ap.locator('[data-testid="compliance-row"] td:nth-child(2)').allInnerTexts().catch(() => []);
      const before = await branchCells();
      const distinct = [...new Set(before.map((t) => t.split(' · ').pop()))];
      let branchOk = false;
      let branchInfo = `distinct=${distinct.length}`;
      if (await ap.getByTestId('compliance-branch').count()) {
        const pick = await ap.getByTestId('compliance-branch').locator('option').nth(1).getAttribute('value');
        await ap.getByTestId('compliance-branch').selectOption(pick);
        const after = await branchCells();
        const allN = await tileNum('all');
        const shownB = await ap.getByTestId('compliance-shown').innerText().catch(() => '');
        branchOk = after.length > 0 && after.length < before.length && after.every((t) => t.endsWith(pick)) && allN === after.length && shownB.startsWith(pick);
        branchInfo += ` pick=${pick} rows=${after.length}/${before.length} tile=${allN}`;
        await ap.getByTestId('compliance-branch').selectOption('');
      } else {
        branchOk = distinct.length <= 1;
      }
      // تعميم الاختبار لفرع الرياض بس، فالقايمة مش بتظهر: نزود في رد الخادم (بس) موظفين من فرع جدة ونفتح التعميم.
      {
        const idFile = path.join(ARTIFACTS, 'ann-id.txt');
        await runPython(
          'from apps.announcements.models import Announcement as A; ' +
            `open(r"${idFile}", "w").write(str(A.objects.filter(publisher__username="manager").order_by("-created_at").first().id))`,
        ).catch(() => undefined);
        const { readFileSync } = await import('node:fs');
        const annId = readFileSync(idFile, 'utf8').trim();
        await ap.route('**/announcements/*/compliance/**', async (route) => {
          const res = await route.fetch();
          const body = await res.json();
          const extra = [1, 2].map((n) => ({ ...body.rows[0], user: { ...body.rows[0].user, id: `fake-${n}`, full_name: `موظف جدة ${n}`, branch: 'فرع جدة' }, acknowledged_at: null, overdue: n === 1 }));
          await route.fulfill({ response: res, json: { ...body, total: body.total + 2, rows: [...body.rows, ...extra] } });
        });
        await ap.goto(`${UI}/announcements/${annId}`);
        const sel = ap.getByTestId('compliance-branch');
        const shown = await sel.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        await sel.selectOption('فرع جدة').catch(() => undefined);
        const jRows = await branchCells();
        const jAll = await tileNum('all');
        const jOver = await tileNum('overdue');
        await ap.getByTestId('compliance-filter-overdue').click({ timeout: 10000 }).catch(() => undefined);
        const jLate = await branchCells();
        const jText = await ap.getByTestId('compliance-shown').innerText().catch(() => '');
        await ap.unroute('**/announcements/*/compliance/**');
        const ok = shown && jRows.length === 2 && jRows.every((t) => t.endsWith('فرع جدة')) && jAll === 2 && jOver === 1
          && jLate.length === 1 && jText.includes('فرع جدة') && jText.includes('1 من 2');
        branchOk = branchOk && ok;
        branchInfo += ` | jeddah: shown=${shown} rows=${jRows.length} tile=${jAll}/${jOver} late=${jLate.length} text=${jText}`;
      }
      check('التعاميم: تقرير الالتزام — فلتر الفرع يعرض موظفي الفرع بس والمربعات بتتحسب له (ومش بيظهر لو كلهم فرع واحد)', branchOk, branchInfo);
      check('التعاميم: تقرير الالتزام — الضغط على «اطّلعوا» يعرضهم بس (وتاني يرجّع الكل)، و«حفظ PDF» يطبع المفلترين كلهم في ورقة لوحدها',
        readRows === readN && pressed === 'true' && shownText.includes(`${readN} من ${total}`) && allRows === total
          && printed?.rows === deliveredN && printed?.cls && printed?.title.includes('استلموا') && cleaned,
        `read=${readRows}/${readN} pressed=${pressed} shown=${shownText} all=${allRows}/${total} printed=${JSON.stringify(printed)} cleaned=${cleaned}`);
    }

    // الموظفون: فلتر «التعميم» + «لم يقرّوا»، وفلتر «لم يدخل بعد».
    await admin.page.goto(`${UI}/employees`);
    const annSelect = admin.page.locator('select[aria-label="التعميم"]');
    await annSelect.locator('option').nth(1).waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
    const annValue = await annSelect.locator('option').nth(1).getAttribute('value').catch(() => null);
    if (annValue) await annSelect.selectOption(annValue).catch(() => undefined);
    const stateCells = admin.page.locator('[data-testid="announcement-state"]');
    await stateCells.first().waitFor({ timeout: 15000 }).catch(() => undefined);
    const allRecipients = await stateCells.count();
    await admin.page.locator('select[aria-label="حالة التعميم"]').selectOption('no').catch(() => undefined);
    await admin.page.waitForTimeout(800);
    const notAcked = await stateCells.allInnerTexts().catch(() => []);
    const countMatches = await runPython(
      `from apps.announcements.models import AnnouncementRecipient as R; assert R.objects.filter(announcement_id='${annValue}', acknowledged_at__isnull=True).count() == ${notAcked.length}`,
    ).then(() => true).catch(() => false);
    check('الموظفون: فلتر التعميم يعرض المستلمين وحالتهم، و«لم يقرّوا» يعرض من لم يقر فقط',
      !!annValue && allRecipients > 0 && countMatches && notAcked.every((t) => !t.includes('أقر ✓')),
      `ann=${annValue} all=${allRecipients} notAcked=${notAcked.length} matches=${countMatches}`);
    await annSelect.selectOption('').catch(() => undefined);
    await admin.page.locator('select[aria-label="الدخول"]').selectOption('never').catch(() => undefined);
    await admin.page.locator('tbody tr').filter({ hasText: 'ahmed' }).first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
    const neverRows = await admin.page.locator('tbody tr').allInnerTexts().catch(() => []);
    check('الموظفون: فلتر «لم يدخل بعد» لا يعرض من دخل', !neverRows.some((t) => t.includes('ahmed')), `${neverRows.length} صف`);
    await admin.page.locator('select[aria-label="الدخول"]').selectOption('').catch(() => undefined);

    section('8ب) حسابي');
    await manager.page.goto(`${UI}/mail/inbox`);
    await manager.page.getByRole('link', { name: 'حسابي' }).first().click({ timeout: 15000 }).catch(() => undefined);
    const profile = manager.page.locator('[data-testid="profile-page"]');
    await profile.waitFor({ timeout: 15000 }).catch(() => undefined);
    const profileText = await profile.innerText().catch(() => '');
    check('حسابي: الضغط على الاسم يعرض البيانات (المستخدم، الفرع، الدور، البريد الخارجي)',
      profileText.includes('manager') && profileText.includes('فرع الرياض') && profileText.includes('مدير فرع')
        && profileText.includes(`manager@${MAIL_DOMAIN}`), profileText.slice(0, 200));
    await manager.page.fill('#me-email', 'khaled@example.com');
    await manager.page.fill('#me-current', 'Manager@12345');
    await profile.getByRole('button', { name: 'حفظ', exact: true }).click();
    const emailSaved = await manager.page.locator('text=حُفظت بيانات التواصل').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    await manager.page.fill('#pw-old', 'Manager@12345');
    await manager.page.fill('#pw-new', 'Riyadh#Branch2026');
    await manager.page.fill('#pw-confirm', 'Riyadh#Branch2026');
    await profile.getByRole('button', { name: 'تغيير كلمة المرور' }).click();
    const pwChanged = await manager.page.locator('text=تم تغيير كلمة المرور').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    const newWorks = await runPython(
      'from apps.accounts.models import User; u = User.objects.get(username="manager"); ' +
        'assert u.check_password("Riyadh#Branch2026") and u.optional_email == "khaled@example.com"',
    ).then(() => true).catch(() => false);
    check('حسابي: حفظ البريد وتغيير كلمة المرور من الصفحة', emailSaved && pwChanged && newWorks, `email=${emailSaved} pw=${pwChanged} db=${newWorks}`);

    // أول دخول بكلمة مؤقتة: الشاشة تقول إن الجديدة هي كلمة الدخول من الآن، وتؤكد بعد الحفظ،
    // ولا يُطلب من الخادم شيء خلفها (الخادم يرفضه — أي 403 يظهر خطأ في الكونسول).
    await runPython(
      'from apps.accounts.models import User; u = User(username="temp.first", full_name="موظف جديد", must_change_password=True); ' +
        'u.set_password("Temp#Pass4821"); u.save()',
    );
    const fresh = await newDevice(browser, 'temp.first', 'Temp#Pass4821');
    const warned = await fresh.page.locator('text=ستدخل بها دائمًا').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await fresh.page.fill('#old-password', 'Temp#Pass4821').catch(() => undefined);
    await fresh.page.fill('#new-password', 'Lamp#Noor7319').catch(() => undefined);
    await fresh.page.fill('#confirm-password', 'Lamp#Noor7319').catch(() => undefined);
    await fresh.page.getByRole('button', { name: 'حفظ كلمة المرور الجديدة' }).click({ timeout: 10000 }).catch(() => undefined);
    const confirmed = await fresh.page.locator('[data-testid="password-changed"]').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    await fresh.page.getByRole('button', { name: 'فهمت، متابعة' }).click({ timeout: 10000 }).catch(() => undefined);
    const shellOpen = await fresh.page.locator('nav[aria-label="الأقسام"]').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('أول دخول: تحذير «ستدخل بها دائمًا» ثم تأكيد التغيير ثم يفتح النظام بلا أخطاء',
      warned && confirmed && shellOpen && fresh.page.errors.length === 0,
      `warn=${warned} confirm=${confirmed} shell=${shellOpen} errors=${fresh.page.errors.join(' | ')}`);
    await fresh.context.close();

    section('8ب-2) المواعيد');
    // المدير يفتح أوقات الاستقبال (كل الأيام)، ahmed يطلب من المتاح، والمدير يؤكد فيصير تذكير اجتماع للاثنين.
    await manager.page.goto(`${UI}/appointments?tab=settings`);
    await manager.page.locator('[data-testid="appt-settings"]').waitFor({ timeout: 15000 }).catch(() => undefined);
    await manager.page.locator('[data-testid="appt-enabled"]').check().catch(() => undefined);
    for (const d of ['6', '0', '1', '2', '3', '4', '5']) await manager.page.locator(`[data-testid="appt-day-${d}"]`).check().catch(() => undefined);
    await manager.page.locator('[data-testid="appt-save"]').click().catch(() => undefined);
    const hoursSaved = await manager.page.locator('text=يستطيع الموظفون طلب مواعيد').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    check('المواعيد: المدير يفعّل أوقات الاستقبال', hoursSaved);

    await ahmed.page.goto(`${UI}/appointments?tab=book`);
    await ahmed.page.locator('[data-testid="appt-hosts"] button').first().click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.locator('[data-testid="appt-kind-visit"]').click({ timeout: 10000 }).catch(() => undefined);
    await ahmed.page.fill('#appt-subject', 'مناقشة خطة التدريب').catch(() => undefined);
    await ahmed.page.locator('[data-testid="appt-slots"] button').first().click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.locator('[data-testid="appt-send"]').click({ timeout: 10000 }).catch(() => undefined);
    const booked = await ahmed.page.locator('[data-testid="appt-sent"]').getByText('تم الحجز، في انتظار التأكيد').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    check('المواعيد: الموظف يختار من الأوقات المتاحة → «تم الحجز، في انتظار التأكيد»', booked);

    await manager.page.goto(`${UI}/appointments?tab=incoming`);
    await manager.page.locator('[data-testid="appt-row"]').filter({ hasText: 'مناقشة خطة التدريب' }).first().click({ timeout: 15000 }).catch(() => undefined);
    await manager.page.locator('[data-testid="appt-confirm"]').click({ timeout: 10000 }).catch(() => undefined);
    const confirmedChip = await manager.page.locator('[data-testid="appt-detail"]').getByText('مؤكد', { exact: true }).waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    const reminderMade = await runPython(
      'from apps.appointments.models import Appointment; a = Appointment.objects.get(status="confirmed"); ' +
        'assert a.reminder and a.reminder.kind == "meeting" and a.reminder.targets.count() == 2',
    ).then(() => true).catch(() => false);
    check('المواعيد: المدير يؤكد من «طلبات لي» → تذكير اجتماع للاثنين', confirmedChip && reminderMade, `chip=${confirmedChip} reminder=${reminderMade}`);

    section('8ج) طلب بتوقيع (صرف)');
    // المسؤول يعرّف النوع: مدير الفرع ثم مدير النظام.
    await admin.page.goto(`${UI}/request-types`);
    await admin.page.fill('#rt-name', 'طلب صرف').catch(() => undefined);
    await admin.page.getByRole('button', { name: 'إضافة توقيع' }).click({ timeout: 10000 }).catch(() => undefined);
    await admin.page.selectOption('#rt-role-1', 'sys_admin').catch(() => undefined);
    await admin.page.getByRole('button', { name: 'حفظ النوع' }).click({ timeout: 10000 }).catch(() => undefined);
    const typeSaved = await admin.page.locator('[data-testid="request-type-row"]:has-text("طلب صرف")').waitFor({ timeout: 15000 })
      .then(() => true).catch(() => false);
    check('أنواع الطلبات: المسؤول يعرّف «طلب صرف» (مدير الفرع ← مدير النظام)', typeSaved);
    // نوع يوقّعه موظف محدد بالاسم (لا كل حاملي الدور).
    await admin.page.fill('#rt-name', 'طلب إجازة').catch(() => undefined);
    await admin.page.selectOption('#rt-role-0', '__user').catch(() => undefined);
    await admin.page.fill('#rt-user-0', 'خالد').catch(() => undefined);
    await admin.page.locator('[role="listbox"] [role="option"]:has-text("خالد الدوسري")').first().click({ timeout: 10000 }).catch(() => undefined);
    await admin.page.locator('h2:has-text("أنواع الطلبات بتوقيع")').click().catch(() => undefined);  // يغلق قائمة الاقتراحات
    await admin.page.getByRole('button', { name: 'حفظ النوع' }).click({ timeout: 10000 }).catch(() => undefined);
    const namedSaved = await admin.page.locator('[data-testid="request-type-row"]:has-text("طلب إجازة"):has-text("خالد الدوسري")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    if (!namedSaved) console.log(`    لقطة: ${await shot(admin, 'named-type')}`);
    check('أنواع الطلبات: «موظف محدد» بالاسم بدل الدور', namedSaved);
    // «تعديل» النوع: الاسم وإضافة توقيع ثانٍ (المدير التنفيذي)، والنطاق يُضبط وحده حسب الدور.
    await admin.page.locator('[data-testid="request-type-row"]:has-text("طلب إجازة")').getByTestId('request-type-edit').click({ timeout: 10000 }).catch(() => undefined);
    const editName = await admin.page.inputValue('#rt-name').catch(() => '');
    await admin.page.fill('#rt-name', 'طلب إجازة سنوية').catch(() => undefined);
    await admin.page.getByRole('button', { name: 'إضافة توقيع' }).click({ timeout: 10000 }).catch(() => undefined);
    const scopeFixed = ((await admin.page.getByTestId('rt-scope-fixed-1').innerText({ timeout: 5000 }).catch(() => '')) || '').includes('النظام كله');
    await admin.page.getByRole('button', { name: 'حفظ التعديل' }).click({ timeout: 10000 }).catch(() => undefined);
    const edited = await admin.page.locator('[data-testid="request-type-row"]:has-text("طلب إجازة سنوية"):has-text("خالد الدوسري ← المدير التنفيذي")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    if (!edited) console.log(`    لقطة: ${await shot(admin, 'type-edit')}`);
    check('أنواع الطلبات: «تعديل» الاسم والخطوات في النوع نفسه', editName === 'طلب إجازة' && scopeFixed && edited,
      `loaded=${editName} scope=${scopeFixed} saved=${edited}`);
    // «من يقدّمه»: نوع لمديري الفروع لا يظهر للموظف في «طلب جديد».
    await admin.page.fill('#rt-name', 'طلب للمديرين').catch(() => undefined);
    await admin.page.selectOption('#rt-role-0', 'executive').catch(() => undefined);
    await admin.page.selectOption('#rt-filer', 'bm').catch(() => undefined);
    await admin.page.getByRole('button', { name: 'حفظ النوع' }).click({ timeout: 10000 }).catch(() => undefined);
    const filerSaved = await admin.page.locator('[data-testid="request-type-group-bm"] [data-testid="request-type-row"]:has-text("طلب للمديرين")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const typeOptions = async (dev) => {
      await dev.page.goto(`${UI}/approvals?new=1`);
      await dev.page.locator('#req-type option:has-text("طلب صرف")').waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
      return dev.page.locator('#req-type option').allInnerTexts().catch(() => []);
    };
    const empTypes = await typeOptions(ahmed);
    const bmTypes = await typeOptions(manager);
    check('أنواع الطلبات: «من يقدّمه» — نوع مديري الفروع يظهر للمدير لا للموظف',
      filerSaved && empTypes.includes('طلب صرف') && !empTypes.includes('طلب للمديرين') && bmTypes.includes('طلب للمديرين'),
      `saved=${filerSaved} emp=${empTypes.join('|')} bm=${bmTypes.join('|')}`);
    // «إخفاء»: يختفي من «طلب جديد» ويبقى في «أنواع الطلبات» باهتًا بزر «إظهار»؛ والبحث بالاسم.
    await admin.page.goto(`${UI}/request-types`);
    const mgrRow = admin.page.locator('[data-testid="request-type-row"]:has-text("طلب للمديرين")');
    await mgrRow.getByTestId('request-type-visibility').click({ timeout: 15000 }).catch(() => undefined);
    const hiddenBadge = await mgrRow.getByTestId('request-type-hidden').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const showLabel = ((await mgrRow.getByTestId('request-type-visibility').innerText({ timeout: 5000 }).catch(() => '')) || '').includes('إظهار');
    await admin.page.fill('[data-testid="request-type-search"]', 'للمديرين').catch(() => undefined);
    const searchRows = await admin.page.getByTestId('request-type-row').count().catch(() => 0);
    const bmAfterHide = await typeOptions(manager);
    check('أنواع الطلبات: «إخفاء» — يختفي من «طلب جديد» ويبقى «مخفي» بزر «إظهار»، والبحث بالاسم',
      hiddenBadge && showLabel && searchRows === 1 && !bmAfterHide.includes('طلب للمديرين') && bmAfterHide.includes('طلب صرف'),
      `badge=${hiddenBadge} show=${showLabel} search=${searchRows} bm=${bmAfterHide.join('|')}`);
    // نوع قديم محفوظ بتوليفة معطوبة («مدير الفرع — مركزي»): التعديل والحفظ يصحّحها.
    await runPython(
      'from apps.accounts.models import User; from apps.approvals.models import ApprovalStep, ApprovalWorkflow; ' +
        'w = ApprovalWorkflow.objects.create(name="طلب قديم معطوب", signable=True, created_by=User.objects.get(username="admin")); ' +
        'ApprovalStep.objects.create(workflow=w, step_order=1, step_type="any", approver_selectors=[{"role": "branch_manager", "scope": "central"}])',
    );
    await admin.page.reload();
    await admin.page.locator('[data-testid="request-type-row"]:has-text("طلب قديم معطوب")').getByTestId('request-type-edit').click({ timeout: 15000 }).catch(() => undefined);
    await admin.page.getByRole('button', { name: 'حفظ التعديل' }).click({ timeout: 10000 }).catch(() => undefined);
    const healed = await admin.page.locator('[data-testid="request-type-row"]:has-text("طلب قديم معطوب"):has-text("في فرع مقدّم الطلب")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    if (!healed) console.log(`    لقطة: ${await shot(admin, 'type-heal')}`);
    check('أنواع الطلبات: تعديل نوع قديم بنطاق خاطئ يُحفظ مصحَّحًا', healed);
    await runPython('from apps.approvals.models import ApprovalWorkflow; ApprovalWorkflow.objects.filter(name="طلب قديم معطوب").update(is_active=False)');

    // «موقّع مسبقًا»: نوع يقبله (يوقّعه خالد الدوسري، وينفّذه محمد) — أحمد يرفع ورقة موقّعة فتذهب لمحمد مباشرة،
    // ويُبلَّغ خالد ويستطيع «لم أوقّعه» فيتوقف الطلب.
    await runPython(
      'from apps.accounts.models import User; from apps.approvals.models import ApprovalStep, ApprovalWorkflow; ' +
        'w = ApprovalWorkflow.objects.create(name="إجازة موقّعة", signable=True, created_by=User.objects.get(username="admin"), ' +
        'executor=User.objects.get(username="mohamed")); ' +
        'ApprovalStep.objects.create(workflow=w, step_order=1, step_type="any", ' +
        'approver_selectors=[{"user": str(User.objects.get(username="manager").id)}])',
    );
    // المسؤول يفعّل «يقبل طلبات موقّعة مسبقًا» من تعديل النوع.
    await admin.page.goto(`${UI}/request-types`);
    await admin.page.locator('[data-testid="request-type-row"]:has-text("إجازة موقّعة")').getByTestId('request-type-edit').click({ timeout: 15000 }).catch(() => undefined);
    await admin.page.check('[data-testid="rt-allow-presigned"]', { timeout: 5000 }).catch(() => undefined);
    await admin.page.getByRole('button', { name: 'حفظ التعديل' }).click({ timeout: 10000 }).catch(() => undefined);
    const presignedType = await admin.page.locator('[data-testid="request-type-row"]:has-text("إجازة موقّعة"):has-text("يقبل الموقّع مسبقًا")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    if (!presignedType) console.log(`    لقطة: ${await shot(admin, 'presigned-type')}`);
    check('أنواع الطلبات: «يقبل طلبات موقّعة مسبقًا» مع منفّذ', presignedType);

    const leavePdf = path.join(work, 'leave-signed.pdf');
    await runPython(`from PIL import Image; Image.new("RGB", (1240, 1754), "white").save(${JSON.stringify(leavePdf)}, "PDF")`);
    await ahmed.page.goto(`${UI}/approvals`);
    await ahmed.page.getByRole('button', { name: 'طلب جديد' }).click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.selectOption('#req-type', { label: 'إجازة موقّعة' }).catch(() => undefined);
    await ahmed.page.fill('#req-title', 'إجازة يومين').catch(() => undefined);
    await ahmed.page.setInputFiles('#req-file', leavePdf).catch(() => undefined);
    await ahmed.page.click('[data-testid="presigned-yes"]', { timeout: 10000 }).catch(() => undefined);
    await ahmed.page.selectOption('#req-signer', { label: 'خالد الدوسري' }).catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'رفع للتنفيذ' }).click({ timeout: 10000 }).catch(() => undefined);
    const presignedFiled = await ahmed.page.waitForURL(/\/approvals\/[0-9a-f-]{36}$/, { timeout: 20000 }).then(() => true).catch(() => false);
    const presignedUrl = ahmed.page.url();
    const presignedBox = await ahmed.page.locator('[data-testid="presigned-box"]:has-text("موقّع من خالد الدوسري")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await mohamed2.page.goto(presignedUrl);
    const presignedExec = await mohamed2.page.locator('[data-testid="execute-panel"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('موقّع مسبقًا: يذهب للمنفّذ مباشرة بلا خطوات', presignedFiled && presignedBox && presignedExec,
      `filed=${presignedFiled} box=${presignedBox} exec=${presignedExec}`);

    await manager.page.goto(presignedUrl);
    await manager.page.getByTestId('dispute-open').click({ timeout: 15000 }).catch(() => undefined);
    await manager.page.getByTestId('dispute-confirm').click({ timeout: 5000 }).catch(() => undefined);
    const disputedShown = await manager.page.locator('[data-testid="presigned-box"]:has-text("لم يوقّعه")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const disputedDb = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.notifications.models import Notification as N; ' +
        `r = R.objects.get(id=${JSON.stringify(presignedUrl.split('/').pop())}); ` +
        'assert r.status == "rejected" and r.presigned_disputed_at; ' +
        'assert N.objects.filter(user=r.requested_by, ref_id=r.id, kind="approval_disputed").exists(); ' +
        'assert N.objects.filter(user=r.executor, ref_id=r.id, kind="approval_disputed").exists()',
    ).then(() => true).catch(() => false);
    check('موقّع مسبقًا: «لم أوقّعه» من الموقّع المذكور يوقف الطلب ويُبلغ مقدّمه والمنفّذ', disputedShown && disputedDb,
      `shown=${disputedShown} db=${disputedDb}`);

    // «مطّلعون على كل الطلبات»: المسؤول يضيف محمد — كل طلب يُرفع يصله نسخة للعلم.
    await admin.page.goto(`${UI}/request-types`);
    await admin.page.fill('#rt-observers', 'محمد').catch(() => undefined);
    await admin.page.locator('[role="listbox"] [role="option"]:has-text("محمد الشهري")').first().click({ timeout: 10000 }).catch(() => undefined);
    await admin.page.locator('h2:has-text("أنواع الطلبات بتوقيع")').click().catch(() => undefined);
    await admin.page.getByTestId('observers-save').click({ timeout: 10000 }).catch(() => undefined);
    const observersSaved = await admin.page.getByTestId('observers-msg').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    if (!observersSaved) console.log(`    لقطة: ${await shot(admin, 'observers')}`);
    check('مطّلعون على كل الطلبات: المسؤول يضيف موظفًا', observersSaved);

    // أحمد يرفع ملف الطلب — ويرى قبل الرفع مسار الاعتماد بالأسماء ومن يصله للعلم.
    const reqPdf = path.join(work, 'expense.pdf');
    await runPython(`from PIL import Image; Image.new("RGB", (1240, 1754), "white").save(${JSON.stringify(reqPdf)}, "PDF")`);
    await ahmed.page.goto(`${UI}/approvals`);
    await ahmed.page.getByRole('button', { name: 'طلب جديد' }).click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.selectOption('#req-type', { label: 'طلب صرف' }).catch(() => undefined);
    const chainShown = await ahmed.page.locator('[data-testid="chain-box"]:has-text("خالد الدوسري")').waitFor({ timeout: 10000 })
      .then(() => true).catch(() => false);
    const chainSteps = await ahmed.page.getByTestId('chain-step').count().catch(() => 0);
    const chainObservers = await ahmed.page.locator('[data-testid="chain-observers"]:has-text("محمد الشهري")').isVisible().catch(() => false);
    if (!chainShown) console.log(`    لقطة: ${await shot(ahmed, 'chain')}`);
    check('طلب جديد: «مسار الاعتماد» بالأسماء قبل الرفع، و«للعلم تلقائيًا»', chainShown && chainSteps === 2 && chainObservers,
      `chain=${chainShown} steps=${chainSteps} observers=${chainObservers}`);
    await ahmed.page.fill('#req-title', 'مستلزمات مكتبية').catch(() => undefined);
    await ahmed.page.setInputFiles('#req-file', reqPdf).catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'تقديم الطلب' }).click({ timeout: 10000 }).catch(() => undefined);
    const filed = await ahmed.page.waitForURL(/\/approvals\/[0-9a-f-]{36}$/, { timeout: 20000 }).then(() => true).catch(() => false);
    const requestUrl = ahmed.page.url();
    const filesShown = await ahmed.page.locator('[data-testid="request-files"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('طلب جديد: أحمد يرفع ملف طلب الصرف', filed && filesShown, `filed=${filed} files=${filesShown}`);

    // المطّلع: يصله إشعار «طلب جديد للعلم»، ويجده في تبويب «للعلم».
    const watchDb = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.accounts.models import User; ' +
        'from apps.notifications.models import Notification as N; ' +
        `r = R.objects.get(id=${JSON.stringify(requestUrl.split('/').pop())}); m = User.objects.get(username="mohamed"); ` +
        'assert str(m.id) in r.watchers; assert N.objects.filter(user=m, ref_id=r.id, kind="approval_watch_filed").exists()',
    ).then(() => true).catch(() => false);
    await mohamed2.page.goto(`${UI}/approvals`);
    await mohamed2.page.getByRole('tab', { name: 'للعلم', exact: true }).click({ timeout: 15000 }).catch(() => undefined);
    const watchTab = await mohamed2.page.locator(`a[href="/approvals/${requestUrl.split('/').pop()}"]`).waitFor({ timeout: 15000 })
      .then(() => true).catch(() => false);
    check('مطّلع على كل الطلبات: إشعار «طلب جديد للعلم» والطلب في تبويب «للعلم»', watchDb && watchTab, `db=${watchDb} tab=${watchTab}`);
    // باقي الاختبار بلا مطّلعين.
    await runPython('from apps.approvals.models import ApprovalObserver; ApprovalObserver.objects.all().delete()');

    // كل معتمد: اعتماد ← يرسم توقيعه مرة ← كلمة المرور ← توقيع واعتماد.
    let noPageBlocked = true;
    let placedBoxes = true;
    const signAs = async (dev, password, expectedCount, spot, url = requestUrl) => {
      await dev.page.goto(url);
      await dev.page.getByRole('button', { name: 'اعتماد', exact: true }).click({ timeout: 15000 }).catch(() => undefined);
      const pad = dev.page.locator('[data-testid="signature-pad"]');
      if (await pad.waitFor({ timeout: 8000 }).then(() => true).catch(() => false)) {
        const box = await pad.boundingBox();
        await dev.page.mouse.move(box.x + 30, box.y + 100);
        await dev.page.mouse.down();
        for (const [dx, dy] of [[90, 40], [160, 110], [260, 50], [340, 90]]) await dev.page.mouse.move(box.x + dx, box.y + dy, { steps: 6 });
        await dev.page.mouse.up();
        await dev.page.getByRole('button', { name: 'حفظ التوقيع' }).click().catch(() => undefined);
      }
      await dev.page.fill('#sign-password', password, { timeout: 10000 }).catch(() => undefined);
      const signBtn = dev.page.getByRole('button', { name: 'توقيع واعتماد' });
      noPageBlocked = noPageBlocked && (await signBtn.isDisabled().catch(() => false)); // لا توقيع قبل اختيار الصفحة
      await dev.page.selectOption('#sign-page', '1').catch(() => undefined);
      // الصفحة نفسها تظهر؛ نقرة تضع مربع التوقيع في المكان المختار.
      const pageCanvas = dev.page.locator('[data-testid="sign-page-canvas"]');
      if (await pageCanvas.waitFor({ timeout: 20000 }).then(() => true).catch(() => false)) {
        await dev.page.locator('[data-testid="sign-page-canvas"][data-ready="1"]').waitFor({ timeout: 20000 }).catch(() => undefined);
        await pageCanvas.scrollIntoViewIfNeeded().catch(() => undefined);
        const cb = await pageCanvas.boundingBox();
        await pageCanvas.click({ position: { x: cb.width * spot[0], y: cb.height * spot[1] } }).catch(() => undefined);
        const boxOk = await dev.page.locator('[data-testid="sign-box"]').isVisible().catch(() => false);
        if (!boxOk) console.log(`    لقطة المعاينة: ${await shot(dev, `placer-${dev.username}`)} — ready=${await pageCanvas.getAttribute('data-ready')} errors: ${dev.page.errors.slice(-3).join(' | ')}`);
        placedBoxes = placedBoxes && boxOk;
        if (process.env.SHOTS && boxOk) {
          await dev.page.locator('[data-testid="sign-box"]').scrollIntoViewIfNeeded().catch(() => undefined);
          console.log(`    لقطة اختيار المكان: ${await shot(dev, `placer-${dev.username}`)}`);
        }
      } else {
        placedBoxes = false;
        console.log(`    لقطة المعاينة: ${await shot(dev, `placer-${dev.username}`)} — errors: ${dev.page.errors.slice(-3).join(' | ')}`);
      }
      await dev.page.getByRole('button', { name: 'توقيع واعتماد' }).click({ timeout: 10000 }).catch(() => undefined);
      return dev.page.locator(`button:has-text("النسخة الموقّعة (${expectedCount} توقيع)")`).waitFor({ timeout: 20000 })
        .then(() => true).catch(() => false);
    };
    const bmSigned = await signAs(manager, 'Riyadh#Branch2026', 1, [0.3, 0.25]);
    const adminSigned = await signAs(admin, 'Admin@12345', 2, [0.7, 0.6]);
    const reqId = requestUrl.split('/').pop();
    const pdfOk = await runPython(
      'import io; from pypdf import PdfReader; from apps.approvals.models import ApprovalRequest as R; ' +
        'from apps.correspondence.services import read_blob; ' +
        `r = R.objects.get(id=${JSON.stringify(reqId)}); t = PdfReader(io.BytesIO(read_blob(r.signed_file))).pages[-1].extract_text(); ` +
        `open(${JSON.stringify(path.join(work, 'boxes.txt'))}, "w", encoding="utf-8").write(repr((r.status, r.signature_count, t.count(r.correspondence.reference_number), r.signature_boxes))); ` +
        'assert r.status == "approved" and r.signature_count == 2 and t.count(r.correspondence.reference_number) == 2; ' +
        'b = r.signature_boxes; assert len(b) == 2 and b[0]["y"] < b[1]["y"] and b[0]["x"] < b[1]["x"]',
    ).then(() => true).catch(() => false);
    if (!pdfOk) console.log(`    boxes: ${(await import('node:fs')).readFileSync(path.join(work, 'boxes.txt'), 'utf-8')}`);
    check('التوقيع: مدير الفرع ثم مدير النظام يوقّعان على الصفحة التي يختارانها، والـPDF فيه التوقيعان',
      bmSigned && adminSigned && pdfOk && noPageBlocked && placedBoxes, `bm=${bmSigned} admin=${adminSigned} pdf=${pdfOk} pageRequired=${noPageBlocked} placed=${placedBoxes}`);
    // المدير يجد الطلب بعد توقيعه في «وصلتني» وينزّل النسخة الموقّعة.
    await manager.page.goto(`${UI}/approvals`);
    await manager.page.getByRole('tab', { name: 'وصلتني' }).click({ timeout: 10000 }).catch(() => undefined);
    {
      // «قراري» والفلاتر: الطلب الموقّع تحت «اعتمدتها»، والبحث يضيّق ويرجع.
      const mp = manager.page;
      const signedRow = mp.locator(`a[href$="${requestUrl.split('/').pop()}"]`);
      const mineChips = mp.locator('[data-testid="mine-filter"] button');
      await mineChips.first().waitFor({ timeout: 15000 }).catch(() => undefined);
      await mineChips.filter({ hasText: 'اعتمدتها' }).click({ timeout: 10000 }).catch(() => undefined);
      const underApproved = await signedRow.first().isVisible({ timeout: 5000 }).catch(() => false);
      const waitingChip = mineChips.filter({ hasText: 'بانتظار قراري' });
      let notWaiting = true;
      if (await waitingChip.count()) {
        await waitingChip.click().catch(() => undefined);
        notWaiting = (await signedRow.count()) === 0;
      }
      await mineChips.filter({ hasText: 'الكل' }).click().catch(() => undefined);
      // شريط البحث يظهر حين يكون في القائمة أكثر من طلب.
      const total = await mp.locator('a[href^="/approvals/"]').count().catch(() => 0);
      const hasSearch = (await mp.locator('#lf-q-received').count()) > 0;
      let emptyShown = !hasSearch && total <= 1;
      if (hasSearch) {
        await mp.locator('#lf-q-received').fill('لا-يوجد-طلب-بهذا-الاسم').catch(() => undefined);
        emptyShown = await mp.getByText('لا طلبات بهذه الفلاتر').isVisible({ timeout: 5000 }).catch(() => false);
        await mp.getByRole('button', { name: 'مسح الفلاتر' }).click({ timeout: 5000 }).catch(() => undefined);
      }
      const back = await signedRow.first().isVisible({ timeout: 5000 }).catch(() => false);
      check('«وصلتني»: فلتر «اعتمدتها» يجمع ما وقّعه المدير، والبحث يضيّق ثم «مسح الفلاتر» يرجع',
        underApproved && notWaiting && emptyShown && back, `approved=${underApproved} notWaiting=${notWaiting} rows=${total} search=${hasSearch} empty=${emptyShown} back=${back}`);
    }
    await manager.page.locator(`a[href$="${requestUrl.split('/').pop()}"]`).first().click({ timeout: 15000 }).catch(() => undefined);
    const [bmDl] = await Promise.all([
      manager.page.waitForEvent('download', { timeout: 20000 }).catch(() => null),
      manager.page.locator('button:has-text("النسخة الموقّعة")').click({ timeout: 15000 }).catch(() => undefined),
    ]);
    check('«وصلتني»: المدير يجد الطلب بعد توقيعه وينزّل النسخة الموقّعة', Boolean(bmDl));
    await ahmed.page.goto(requestUrl);
    const [signedDl] = await Promise.all([
      ahmed.page.waitForEvent('download', { timeout: 20000 }).catch(() => null),
      ahmed.page.locator('button:has-text("النسخة الموقّعة")').click({ timeout: 15000 }).catch(() => undefined),
    ]);
    check('أحمد ينزّل النسخة الموقّعة', Boolean(signedDl) && signedDl.suggestedFilename().endsWith('.pdf'));
    // رمز التحقق: يظهر بجانب كل توقيع، وصفحة «التحقق من توقيع» تؤكده وترفض المزيّف.
    const printedCode = ((await ahmed.page.locator('[data-testid="verify-code"] span.font-mono').first().innerText({ timeout: 10000 })
      .catch(() => '')) || '').trim();
    await ahmed.page.goto(`${UI}/approvals`);
    await ahmed.page.getByRole('link', { name: 'التحقق من توقيع' }).click({ timeout: 10000 }).catch(() => undefined);
    await ahmed.page.fill('#verify-code', printedCode.toLowerCase()).catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'تحقق' }).click({ timeout: 10000 }).catch(() => undefined);
    const validText = await ahmed.page.locator('[data-testid="verify-valid"]').innerText({ timeout: 15000 }).catch(() => '');
    await ahmed.page.fill('#verify-code', 'AAAA-BBBB').catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'تحقق' }).click().catch(() => undefined);
    const fakeRejected = await ahmed.page.locator('[data-testid="verify-invalid"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('رمز التحقق: الحقيقي يُظهر الموقّع والطلب، والمزيّف «غير صحيح»',
      /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(printedCode) && validText.includes('توقيع صحيح') && validText.includes('خالد الدوسري') && fakeRejected,
      `code=${printedCode} valid=${validText.slice(0, 40)} fake=${fakeRejected}`);
    if (process.env.SHOTS) console.log(`    لقطة الطلب الموقّع: ${await shot(ahmed, 'signed-request')}`);

    // أكثر من ملف: «طلب واحد بمرفقاته» (عرض السعر للتوقيع، الفاتورة للاطلاع، والعقد للتوقيع)
    // — المعتمد يوقّع كل ملف «للتوقيع» بنفس الاعتماد. ثم «كل ملف طلب منفصل».
    const multi = ['quote', 'invoice', 'contract'].map((n) => path.join(work, `${n}.pdf`));
    await runPython(`from PIL import Image\nfor p in ${JSON.stringify(multi)}: Image.new("RGB", (1240, 1754), "white").save(p, "PDF")`);
    await ahmed.page.goto(`${UI}/approvals`);
    await ahmed.page.getByRole('button', { name: 'طلب جديد' }).click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.selectOption('#req-type', { label: 'طلب صرف' }).catch(() => undefined);
    await ahmed.page.fill('#req-title', 'شراء أجهزة').catch(() => undefined);
    await ahmed.page.setInputFiles('#req-file', multi).catch(() => undefined);
    const modeShown = await ahmed.page.getByTestId('files-mode').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    await ahmed.page.getByTestId('files-split').check().catch(() => undefined);
    const splitTitles = await ahmed.page.getByTestId('file-title').count().catch(() => 0);
    await ahmed.page.locator('input[name="req-files-mode"]').first().check().catch(() => undefined);
    await ahmed.page.getByTestId('file-kind').nth(1).selectOption('view').catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'تقديم الطلب' }).click({ timeout: 10000 }).catch(() => undefined);
    const multiFiled = await ahmed.page.waitForURL(/\/approvals\/[0-9a-f-]{36}$/, { timeout: 20000 }).then(() => true).catch(() => false);
    const multiUrl = ahmed.page.url();
    await ahmed.page.getByTestId('request-extra-file').nth(1).waitFor({ timeout: 15000 }).catch(() => undefined);
    const extraShown = await ahmed.page.getByTestId('request-extra-file').count().catch(() => 0);
    // مدير الفرع: صفحة التوقيع في الملف الرئيسي وفي العقد؛ الزر معطّل حتى يختارها.
    await manager.page.goto(multiUrl);
    await manager.page.getByRole('button', { name: 'اعتماد', exact: true }).click({ timeout: 15000 }).catch(() => undefined);
    await manager.page.fill('#sign-password', 'Riyadh#Branch2026', { timeout: 10000 }).catch(() => undefined);
    await manager.page.selectOption('#sign-page', '1').catch(() => undefined);
    const signFileShown = await manager.page.getByTestId('sign-file').count().catch(() => 0);
    const multiBlocked = await manager.page.getByRole('button', { name: 'توقيع واعتماد' }).isDisabled().catch(() => false);
    await manager.page.getByTestId('sign-file-page').first().selectOption('1').catch(() => undefined);
    await manager.page.getByRole('button', { name: 'توقيع واعتماد' }).click({ timeout: 10000 }).catch(() => undefined);
    await manager.page.locator('button:has-text("موقّع (1)")').waitFor({ timeout: 20000 }).catch(() => undefined);
    const multiId = multiUrl.split('/').pop();
    const multiDb = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; ' +
        `r = R.objects.get(id=${JSON.stringify(multiId)}); f = list(r.files.all()); ` +
        'assert r.signature_count == 1 and [(x.kind, x.signature_count) for x in f] == [("view", 0), ("sign", 1)], (r.signature_count, [(x.kind, x.signature_count) for x in f])',
    ).then(() => true).catch(() => false);
    if (!multiDb) console.log(`    لقطة: ${await shot(manager, 'multi-sign')}`);
    check('طلب واحد بمرفقاته: 3 ملفات (واحد للاطلاع)، والمعتمد يوقّع كل ملف «للتوقيع» بنفس الاعتماد',
      multiFiled && modeShown && splitTitles === 3 && extraShown === 2 && signFileShown === 1 && multiBlocked && multiDb,
      `filed=${multiFiled} mode=${modeShown} titles=${splitTitles} extra=${extraShown} signFile=${signFileShown} blocked=${multiBlocked} db=${multiDb}`);
    // «كل ملف طلب منفصل»: طلبان بضغطة واحدة، لكل منهما عنوانه.
    await ahmed.page.goto(`${UI}/approvals`);
    await ahmed.page.getByRole('button', { name: 'طلب جديد' }).click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.selectOption('#req-type', { label: 'طلب صرف' }).catch(() => undefined);
    await ahmed.page.fill('#req-title', 'صيانة').catch(() => undefined);
    await ahmed.page.setInputFiles('#req-file', multi.slice(0, 2)).catch(() => undefined);
    await ahmed.page.getByTestId('files-split').check().catch(() => undefined);
    await ahmed.page.getByTestId('file-title').first().fill('صيانة المكيفات').catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'تقديم 2 طلبات' }).click({ timeout: 10000 }).catch(() => undefined);
    const splitListed = await ahmed.page.locator('a[href^="/approvals/"]:has-text("صيانة المكيفات")').first().waitFor({ timeout: 20000 })
      .then(() => true).catch(() => false);
    const splitDb = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.correspondence.services import correspondence_content as cc; ' +
        'rs = [r for r in R.objects.filter(requested_by__username="ahmed", status="pending") if (cc(r.correspondence) or {}).get("subject", "").startswith("طلب صرف: صيانة")]; ' +
        'assert sorted(cc(r.correspondence)["subject"] for r in rs) == ["طلب صرف: صيانة", "طلب صرف: صيانة المكيفات"], len(rs); ' +
        `R.objects.filter(id__in=[r.id for r in rs] + [${JSON.stringify(multiId)}]).update(status="cancelled")`,
    ).then(() => true).catch(() => false);
    if (!splitListed) console.log(`    لقطة: ${await shot(ahmed, 'split')}`);
    check('كل ملف طلب منفصل: ملفان ← طلبان بضغطة واحدة، كلٌّ بعنوانه', splitListed && splitDb, `listed=${splitListed} db=${splitDb}`);

    // المدير التنفيذي يرى الطلب فورًا (بانتظار المدير المباشر) ويرفضه مباشرة دون انتظار.
    await runPython(
      'from apps.accounts.models import User; from apps.authorization.models import Role, UserRoleAssignment; ' +
        'from apps.approvals.models import ApprovalStep, ApprovalWorkflow; ' +
        'ex = User.objects.get(username="archivist"); ' +
        'UserRoleAssignment.objects.get_or_create(user=ex, role=Role.objects.get(code="executive"), institute=None, branch=None, department=None); ' +
        'w = ApprovalWorkflow.objects.create(name="طلب عهدة", signable=True, created_by=User.objects.get(username="admin")); ' +
        'ApprovalStep.objects.create(workflow=w, step_order=1, step_type="any", approver_selectors=[{"role": "branch_manager", "scope": "sender_branch"}]); ' +
        'ApprovalStep.objects.create(workflow=w, step_order=2, step_type="any", approver_selectors=[{"role": "executive", "scope": "central"}])',
    );
    // «أنواع الطلبات» لمدير النظام بس (2026-12-26): التنفيذي ما يشوفش الكارت، والصفحة تقوله كده.
    {
      await archivist.page.goto(`${UI}/admin`);
      await archivist.page.locator('h2:has-text("الإدارة")').waitFor({ timeout: 15000 }).catch(() => undefined);
      const exCard = await archivist.page.locator('a[href="/request-types"]').count();
      await archivist.page.goto(`${UI}/request-types`);
      const exBlocked = await archivist.page.locator('text=أنواع الطلبات لمدير النظام فقط').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await admin.page.goto(`${UI}/admin`);
      const adminCard = await admin.page.locator('a[href="/request-types"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      check('أنواع الطلبات لمدير النظام بس: المدير التنفيذي ما يشوفش الكارت والصفحة ترفض، والمسؤول يشوفها',
        exCard === 0 && exBlocked && adminCard, `exCard=${exCard} exBlocked=${exBlocked} adminCard=${adminCard}`);
    }
    // «الإدارة» للمدير التنفيذي = التقارير والمعاهد والفروع والأقسام بس، والهيكل قراءة بس (2026-12-26).
    {
      const xp = archivist.page;
      await xp.goto(`${UI}/admin`);
      await xp.locator('a[href="/reports"]').first().waitFor({ timeout: 15000 }).catch(() => undefined);
      const hrefs = (await xp.locator('main a[href^="/"]').evaluateAll((els) => els.map((e) => e.getAttribute('href')))).sort();
      const want = ['/branches', '/departments', '/institutes', '/reports'];
      await xp.goto(`${UI}/branches`);
      await xp.locator('h2:has-text("الفروع")').waitFor({ timeout: 15000 }).catch(() => undefined);
      await xp.locator('text=أقسام').first().waitFor({ timeout: 15000 }).catch(() => undefined);
      const addBtn = await xp.getByRole('button', { name: 'فرع جديد' }).count();
      const editBtn = await xp.locator('button[aria-label^="تعديل "]').count();
      check('«الإدارة» للمدير التنفيذي: التقارير والمعاهد والفروع والأقسام بس، والفروع من غير إضافة ولا تعديل',
        JSON.stringify(hrefs) === JSON.stringify(want) && addBtn === 0 && editBtn === 0,
        `hrefs=${hrefs.join(',')} add=${addBtn} edit=${editBtn}`);
    }
    await ahmed.page.goto(`${UI}/approvals`);
    await ahmed.page.getByRole('button', { name: 'طلب جديد' }).click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.selectOption('#req-type', { label: 'طلب عهدة' }).catch(() => undefined);
    await ahmed.page.fill('#req-title', 'لابتوب').catch(() => undefined);
    await ahmed.page.setInputFiles('#req-file', reqPdf).catch(() => undefined);
    // «نسخة للعلم»: محمد يتابع الطلب من تقديمه.
    await ahmed.page.fill('#req-watchers', 'محمد').catch(() => undefined);
    await ahmed.page.locator('[data-testid="watchers-field"] [role="listbox"] [role="option"]:has-text("محمد الشهري")').first().click({ timeout: 10000 }).catch(() => undefined);
    // «يُرسل بعد الاعتماد إلى»: سارة.
    await ahmed.page.fill('#deliver-to', 'سارة').catch(() => undefined);
    await ahmed.page.locator('[data-testid="deliver-after"] [role="listbox"] [role="option"]:has-text("سارة القحطاني")').first().click({ timeout: 10000 }).catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'تقديم الطلب' }).click({ timeout: 10000 }).catch(() => undefined);
    const execFiled = await ahmed.page.waitForURL(/\/approvals\/[0-9a-f-]{36}$/, { timeout: 20000 }).then(() => true).catch(() => false);
    const execReqId = ahmed.page.url().split('/').pop();
    const deliverShown = await ahmed.page.locator('[data-testid="deliver-info"]:has-text("بعد الاعتماد يُرسل إلى"):has-text("سارة القحطاني")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    if (!deliverShown) console.log(`    لقطة: ${await shot(ahmed, 'deliver-info')}`);
    check('طلب جديد: «يُرسل بعد الاعتماد إلى» يُحفظ ويظهر في صفحة الطلب', deliverShown);
    const watchShown = await ahmed.page.locator('[data-testid="watchers-info"]:has-text("محمد الشهري")').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    const watcherReads = await runPython(
      'from apps.accounts.models import User; from apps.approvals.models import ApprovalRequest as R; ' +
        'from apps.correspondence.services import can_read; ' +
        `r = R.objects.get(id=${JSON.stringify(execReqId)}); m = User.objects.get(username="mohamed"); ` +
        'assert r.watchers == [str(m.id)] and can_read(m, r.correspondence)',
    ).then(() => true).catch(() => false);
    check('«نسخة للعلم»: يظهر في الطلب، والمنسوخ يفتحه من تقديمه', watchShown && watcherReads, `shown=${watchShown} reads=${watcherReads}`);
    await archivist.page.goto(`${UI}/approvals`);
    const execChip = await archivist.page.locator(`a[href$="${execReqId}"] [data-testid="awaiting-manager-chip"]`)
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await archivist.page.goto(`${UI}/approvals/${execReqId}`);
    const earlyBox = await archivist.page.locator('[data-testid="early-decision"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await archivist.page.getByTestId('remind-approvers').click({ timeout: 10000 }).catch(() => undefined);
    const reminded = await archivist.page.locator('[data-testid="remind-note"]:has-text("أُرسل التذكير")').waitFor({ timeout: 10000 })
      .then(() => true).catch(() => false);
    const reminderDb = await runPython(
      'from apps.notifications.models import Notification as N; ' +
        `assert N.objects.filter(kind="approval_reminder", ref_id=${JSON.stringify(execReqId)}).exists()`,
    ).then(() => true).catch(() => false);
    check('المدير التنفيذي: «تذكير بالتوقيع» يصل لمن لم يوقّع في الخطوة الحالية', reminded && reminderDb, `ui=${reminded} db=${reminderDb}`);
    // «إعادة للمراجعة» بقت متاحة للتنفيذي قبل دوره (2026-12-29)، والتأجيل لأ.
    const earlyReturn = await archivist.page.locator('[data-testid="early-decision"] [data-testid="decide-returned"]').count();
    const earlyDefer = await archivist.page.locator('[data-testid="early-decision"] button:has-text("تأجيل")').count();
    check('المدير التنفيذي قبل دوره: «إعادة للمراجعة» ظاهرة جنب الاعتماد والرفض (من غير تأجيل)',
      earlyReturn === 1 && earlyDefer === 0, `return=${earlyReturn} defer=${earlyDefer}`);
    await archivist.page.getByRole('button', { name: 'رفض', exact: true }).click({ timeout: 15000 }).catch(() => undefined);
    await archivist.page.getByRole('button', { name: 'تأكيد', exact: true }).click({ timeout: 10000 }).catch(() => undefined);
    const execDone = await archivist.page.locator('text=تم تخطيها').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const execDb = await runPython(
      `from apps.approvals.models import ApprovalRequest as R; r = R.objects.get(id=${JSON.stringify(execReqId)}); ` +
        'assert r.status == "rejected" and [s.status for s in r.steps.order_by("step_order")] == ["skipped", "rejected"]',
    ).then(() => true).catch(() => false);
    if (!(execChip && earlyBox && execDone && execDb)) console.log(`    لقطة: ${await shot(archivist, 'exec-direct')}`);
    const watchNotified = await runPython(
      'from apps.notifications.models import Notification as N; ' +
        `assert N.objects.filter(kind="approval_watch_rejected", user__username="mohamed", ref_id=${JSON.stringify(execReqId)}).exists()`,
    ).then(() => true).catch(() => false);
    check('«نسخة للعلم»: يُبلَّغ بالنتيجة (رُفض)', watchNotified);
    check('المدير التنفيذي: يرى الطلب فورًا «بانتظار المدير المباشر» ويرفضه مباشرة (تُتخطى خطوة المدير)',
      execFiled && execChip && earlyBox && execDone && execDb, `filed=${execFiled} chip=${execChip} box=${earlyBox} done=${execDone} db=${execDb}`);

    // «طلب إعادة فتح» (2026-12-29): أحمد يطلب بالسبب، والمدير التنفيذي يوافق، وأحمد يعيد الإرسال
    // فيبدأ من أول خطوة في دورة جديدة والقديمة في السجل.
    {
      await ahmed.page.goto(`${UI}/approvals/${execReqId}`);
      const askBox = await ahmed.page.locator('[data-testid="reopen-request-box"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await ahmed.page.fill('#reopen-reason', 'أرفقت عرض السعر المطلوب').catch(() => undefined);
      await ahmed.page.getByTestId('reopen-send').click({ timeout: 10000 }).catch(() => undefined);
      const waiting = await ahmed.page.locator('[data-testid="reopen-pending"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await archivist.page.goto(`${UI}/approvals`);
      const chip = await archivist.page.locator(`a[href$="${execReqId}"] [data-testid="reopen-chip"]`)
        .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await archivist.page.goto(`${UI}/approvals/${execReqId}`);
      const reason = await archivist.page.locator('[data-testid="reopen-reason"]:has-text("أرفقت عرض السعر المطلوب")')
        .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await archivist.page.fill('#reopen-note', 'راجعه تاني').catch(() => undefined);
      await archivist.page.getByTestId('reopen-approve').click({ timeout: 10000 }).catch(() => undefined);
      await archivist.page.locator('[data-testid="reopen-decide-box"]').waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
      // «ملفات مع الملاحظة» بتظهر للطلب اللي من غير توقيع (2026-12-29): الطلب ده بتوقيع، فبنعرضه
      // لأحمد كأنه من غير توقيع (الخادم بيقبل الملفات مع الملاحظة على أي طلب).
      const detailUrl = new RegExp(`/api/v1/approvals/${execReqId}/$`);
      await ahmed.page.route(detailUrl, async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const res = await route.fetch();
        route.fulfill({ response: res, json: { ...(await res.json()), signable: false } });
      });
      await ahmed.page.reload();
      const panel = await ahmed.page.locator('[data-testid="resubmit-panel"]:has-text("وافق المدير التنفيذي على إعادة فتح الطلب")')
        .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await ahmed.page.fill('#resubmit-note', 'أرفقت عرض السعر').catch(() => undefined);
      await ahmed.page.locator('[data-testid="resubmit-note-file-input"]').setInputFiles({ name: 'عقد المدرب.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 contract-ok') }).catch(() => undefined);
      const notePicked = await ahmed.page.locator('[data-testid="resubmit-note-files"]:has-text("عقد المدرب.pdf")').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      await ahmed.page.getByRole('button', { name: 'إعادة الإرسال' }).click({ timeout: 10000 }).catch(() => undefined);
      await ahmed.page.locator('[data-testid="resubmit-panel"]').waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
      await ahmed.page.unroute(detailUrl);
      await archivist.page.goto(`${UI}/approvals/${execReqId}`);
      const noteChip = await archivist.page.locator('[data-testid="request-timeline"] [data-testid="event-file"]:has-text("عقد المدرب.pdf")').first()
        .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const noteDb = await runPython(
        `from apps.approvals.models import ApprovalRequest as R; r = R.objects.get(id=${JSON.stringify(execReqId)}); ` +
          'e = r.events.filter(kind="resubmitted").latest("created_at"); f = e.files.get(); ' +
          'assert "المدرب".encode() not in bytes(f.meta_enc)',
      ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
      check('إعادة الإرسال بملفات مع الملاحظة (طلب من غير توقيع): أحمد يرفق ملف، ويظهر للمدير التنفيذي في سجل الطلب تحت «إعادة إرسال»',
        notePicked && noteChip && noteDb, `picked=${notePicked} chip=${noteChip} db=${noteDb}`);
      const db = await runPython(
        `from apps.approvals.models import ApprovalRequest as R; r = R.objects.get(id=${JSON.stringify(execReqId)}); ` +
          'kinds = list(r.events.order_by("created_at").values_list("kind", flat=True)); ' +
          'assert r.status == "pending" and r.round == 2 and r.current_step_order == 1 and r.reopen_state == "", (r.status, r.round); ' +
          'assert [s.status for s in r.steps.order_by("step_order")] == ["active", "waiting"]; ' +
          'assert kinds[-3:] == ["reopen_requested", "reopen_approved", "resubmitted"] and "rejected" in kinds, kinds; ' +
          'from apps.notifications.models import Notification as N; ' +
          'assert N.objects.filter(kind="approval_reopened", ref_id=r.id, user__username="ahmed").exists(); ' +
          // ننضّف: الطلب يتلغي عشان ما يأثرش على اللي بعده.
          'from apps.approvals import services as s; s.cancel_request(r.requested_by, r)',
      ).then(() => true).catch((e) => String(e).slice(-300));
      if (!(askBox && waiting && chip && reason && panel && db === true)) console.log(`    لقطة: ${await shot(ahmed, 'reopen')}`);
      check('طلب مرفوض: مقدّمه يطلب إعادة الفتح بالسبب، والمدير التنفيذي يوافق، ويرجع يبدأ من أول خطوة بدورة جديدة',
        askBox && waiting && chip && reason && panel && db === true,
        `ask=${askBox} waiting=${waiting} chip=${chip} reason=${reason} panel=${panel} db=${db}`);
    }

    // معتمدان لنفس الخطوة؛ أحمد يزيل أحدهما فيختفي الطلب من عنده.
    await runPython(
      'from apps.accounts.models import User; from apps.authorization.models import Role, UserRoleAssignment; ' +
        'from apps.org.models import Branch; b = Branch.objects.get(name="فرع الرياض"); ' +
        'UserRoleAssignment.objects.get_or_create(user=User.objects.get(username="mohamed"), role=Role.objects.get(code="branch_manager"), institute=b.institute, branch=b)',
    );
    await ahmed.page.goto(`${UI}/approvals`);
    await ahmed.page.getByRole('button', { name: 'طلب جديد' }).click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.selectOption('#req-type', { label: 'طلب صرف' }).catch(() => undefined);
    await ahmed.page.fill('#req-title', 'طلب لإزالة معتمد').catch(() => undefined);
    await ahmed.page.setInputFiles('#req-file', reqPdf).catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'تقديم الطلب' }).click({ timeout: 10000 }).catch(() => undefined);
    await ahmed.page.waitForURL(/\/approvals\/[0-9a-f-]{36}$/, { timeout: 20000 }).catch(() => undefined);
    const secondUrl = ahmed.page.url();
    await ahmed.page.getByRole('button', { name: 'إزالة محمد الشهري من المعتمدين' }).click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'تأكيد الإزالة' }).click({ timeout: 10000 }).catch(() => undefined);
    await ahmed.page.waitForFunction(() => !document.body.innerText.includes('محمد الشهري'), null, { timeout: 15000 }).catch(() => undefined);
    const goneFromStep = !(await ahmed.page.locator('text=محمد الشهري').count());
    const blocked = await runPython(
      'from apps.accounts.models import User; from apps.approvals.models import ApprovalRequest as R; ' +
        'from apps.correspondence.services import can_read; ' +
        `r = R.objects.get(id=${JSON.stringify(secondUrl.split('/').pop())}); ` +
        'assert not can_read(User.objects.get(username="mohamed"), r.correspondence)',
    ).then(() => true).catch(() => false);
    await mohamed2.page.goto(`${UI}/approvals`);
    await mohamed2.page.waitForTimeout(1500);
    const notPending = !(await mohamed2.page.locator('text=طلب لإزالة معتمد').count());
    check('إزالة معتمد: أحمد يزيل محمد من طلبه فلا يراه ولا يعتمده', goneFromStep && blocked && notPending,
      `step=${goneFromStep} blocked=${blocked} list=${notPending}`);
    await ahmed.page.goto(secondUrl);
    await ahmed.page.getByRole('button', { name: 'إلغاء الطلب' }).click({ timeout: 10000 }).catch(() => undefined);
    await ahmed.page.locator('text=ملغى').first().waitFor({ timeout: 10000 }).catch(() => undefined);
    // عند المعتمد: الطلب الملغى ظاهر رماديًا ولا يُفتح.
    await manager.page.goto(`${UI}/approvals`);
    const greyRow = manager.page.locator('[data-testid="cancelled-request-row"]', { hasText: 'طلب لإزالة معتمد' });
    const greyShown = await greyRow.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const notLink = greyShown && (await greyRow.evaluate((el) => el.tagName !== 'A' && !el.closest('a')));
    await greyRow.click({ force: true }).catch(() => undefined);
    const stayed = manager.page.url().endsWith('/approvals');
    check('طلب ملغى: يبقى ظاهرًا عند المعتمد رماديًا ولا يُفتح', greyShown && notLink && stayed,
      `shown=${greyShown} notLink=${notLink} stayed=${stayed}`);
    // وعند مقدّمه في «طلباتي» كذلك، ورابطه المباشر (إشعار قديم) يقول إنه ملغى فقط.
    await ahmed.page.goto(`${UI}/approvals`);
    await ahmed.page.getByRole('tab', { name: 'طلباتي' }).click({ timeout: 10000 }).catch(() => undefined);
    const mineRow = ahmed.page.locator('[data-testid="cancelled-request-row"]', { hasText: 'طلب لإزالة معتمد' });
    const mineGrey = await mineRow.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await mineRow.click({ force: true }).catch(() => undefined);
    const mineStayed = ahmed.page.url().endsWith('/approvals');
    await ahmed.page.goto(secondUrl);
    const onlyNotice = await ahmed.page.locator('[data-testid="cancelled-request"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false)
      && !(await ahmed.page.locator('[data-testid="request-files"]').count());
    check('طلب ملغى: لا يُفتح من «طلباتي»، والرابط المباشر يعرض «هذا الطلب ملغى» فقط', mineGrey && mineStayed && onlyNotice,
      `grey=${mineGrey} stayed=${mineStayed} notice=${onlyNotice}`);
    await runPython(
      'from apps.authorization.models import UserRoleAssignment; UserRoleAssignment.objects.filter(user__username="mohamed", role__code="branch_manager").delete()',
    );

    section('8د) متابعة الطلب: تأجيل، إعادة بملاحظة، إعادة إرسال');
    await ahmed.page.goto(`${UI}/approvals`);
    await ahmed.page.getByRole('button', { name: 'طلب جديد' }).click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.selectOption('#req-type', { label: 'طلب صرف' }).catch(() => undefined);
    await ahmed.page.fill('#req-title', 'طلب للمتابعة').catch(() => undefined);
    await ahmed.page.setInputFiles('#req-file', reqPdf).catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'تقديم الطلب' }).click({ timeout: 10000 }).catch(() => undefined);
    await ahmed.page.waitForURL(/\/approvals\/[0-9a-f-]{36}$/, { timeout: 20000 }).catch(() => undefined);
    const followUrl = ahmed.page.url();
    const followId = followUrl.split('/').pop();
    // مدير الفرع يؤجّل بملاحظة.
    await manager.page.goto(followUrl);
    await manager.page.getByRole('button', { name: 'تأجيل' }).click({ timeout: 15000 }).catch(() => undefined);
    await manager.page.fill('#decision-note', 'بعد اجتماع الأحد').catch(() => undefined);
    await manager.page.getByRole('button', { name: 'تأكيد', exact: true }).click({ timeout: 10000 }).catch(() => undefined);
    const deferredShown = await manager.page.locator('[data-testid="deferred-chip"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await ahmed.page.goto(followUrl);
    const ahmedSeesDefer = await ahmed.page.locator('[data-testid="deferred-chip"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false)
      && (await ahmed.page.locator('[data-testid="event-note"]', { hasText: 'بعد اجتماع الأحد' }).count()) === 1;
    check('تأجيل: المدير يؤجّل بملاحظة، وأحمد يرى «مؤجَّل» والملاحظة في سجل الطلب', deferredShown && ahmedSeesDefer,
      `manager=${deferredShown} ahmed=${ahmedSeesDefer}`);
    // المدير يوقّع لاحقًا، ثم مدير النظام يعيده بملاحظة.
    const bmLater = await signAs(manager, 'Riyadh#Branch2026', 1, [0.3, 0.25], followUrl);
    await admin.page.goto(followUrl);
    await admin.page.getByRole('button', { name: 'إعادة للمراجعة' }).click({ timeout: 15000 }).catch(() => undefined);
    await admin.page.fill('#decision-note', 'أضف عرض السعر').catch(() => undefined);
    await admin.page.getByRole('button', { name: 'تأكيد', exact: true }).click({ timeout: 10000 }).catch(() => undefined);
    const returnedShown = await admin.page.locator('text=معاد للمراجعة').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    // أحمد يرى السبب ويعيد الإرسال بلا ملف جديد: يعود للخطوة 2 ويبقى توقيع المدير.
    await ahmed.page.goto(followUrl);
    const panel = await ahmed.page.locator('[data-testid="resubmit-panel"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const reasonShown = (await ahmed.page.locator('[data-testid="event-note"]', { hasText: 'أضف عرض السعر' }).count()) === 1;
    await ahmed.page.fill('#resubmit-note', 'أرسلت عرض السعر في رد على المراسلة').catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'إعادة الإرسال' }).click({ timeout: 10000 }).catch(() => undefined);
    const backPending = await ahmed.page.locator('[data-testid="resubmit-panel"]').waitFor({ state: 'detached', timeout: 15000 })
      .then(() => true).catch(() => false);
    const resumed = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.notifications.models import Notification as N; ' +
        `r = R.objects.get(id=${JSON.stringify(followId)}); ` +
        'assert r.status == "pending" and r.current_step_order == 2 and r.signature_count == 1; ' +
        'k = set(N.objects.filter(user=r.requested_by, ref_id=r.id).values_list("kind", flat=True)); ' +
        'assert {"approval_deferred", "approval_step_approved", "approval_returned"} <= k, k',
    ).then(() => true).catch(() => false);
    check('إعادة للمراجعة: السبب يظهر لأحمد، وإعادة الإرسال ترجعه للخطوة 2 مع بقاء توقيع المدير',
      bmLater && returnedShown && panel && reasonShown && backPending && resumed,
      `bm=${bmLater} returned=${returnedShown} panel=${panel} reason=${reasonShown} pending=${backPending} db=${resumed}`);
    const adminFinal = await signAs(admin, 'Admin@12345', 2, [0.7, 0.6], followUrl);
    const approvedNotified = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.notifications.models import Notification as N; ' +
        `r = R.objects.get(id=${JSON.stringify(followId)}); assert r.status == "approved"; ` +
        'assert N.objects.filter(user=r.requested_by, ref_id=r.id, kind="approval_approved").exists()',
    ).then(() => true).catch(() => false);
    check('بعد إعادة الإرسال: مدير النظام يوقّع فيُعتمد الطلب ويُبلَّغ أحمد «اعتُمد طلبك»', adminFinal && approvedNotified,
      `signed=${adminFinal} notified=${approvedNotified}`);
    // «رد» على ملاحظة المعتمد بعد الاعتماد: من شريط الملاحظة أعلى الصفحة، فيظهر الرد تحتها ويُبلَّغ صاحبها.
    await ahmed.page.goto(followUrl);
    const banner = ahmed.page.locator('[data-testid="note-banner"]');
    const bannerShown = await banner.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const bannerNote = await banner.innerText().catch(() => '');
    await banner.getByRole('link', { name: 'رد' }).click({ timeout: 5000 }).catch(() => undefined);
    const replyBox = ahmed.page.locator('[data-testid="comment-box"] textarea').first();
    await replyBox.fill('أرفقت عرض السعر في المراسلة').catch(() => undefined);
    await ahmed.page.locator('[data-testid="comment-box"]').first().getByRole('button', { name: 'إرسال' }).click({ timeout: 5000 }).catch(() => undefined);
    const replyShown = await ahmed.page.locator('[data-testid="event-replies"]', { hasText: 'أرفقت عرض السعر في المراسلة' })
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const replyNotified = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.notifications.models import Notification as N; ' +
        `r = R.objects.get(id=${JSON.stringify(followId)}); ` +
        'assert N.objects.filter(user__username="admin.sys", ref_id=r.id, kind="approval_comment_reply").exists() or '
        + 'N.objects.filter(ref_id=r.id, kind="approval_comment_reply").exists()',
    ).then(() => true).catch(() => false);
    check('رد على ملاحظة المعتمد: من شريط الملاحظة، يظهر تحتها ويُبلَّغ صاحبها', bannerShown && bannerNote.includes('أضف عرض السعر')
      && replyShown && replyNotified, `banner=${bannerShown} shown=${replyShown} notified=${replyNotified}`);
    // ملف في تعليق الطلب (2026-12-29): أحمد يرفق ملفًا من غير نص، ومدير النظام (معتمد) ينزّله بمحتواه، ومن لا يقرأ الطلب لا ينزّله.
    {
      // بالسحب والإفلات على خانة التعليق (2026-12-31)، ولصق لقطة شاشة يتضاف هو كمان ويتشال قبل الإرسال.
      const box = ahmed.page.locator('[data-testid="comment-box"]').last();
      const attachLabel = await box.getByText('إرفاق ملف', { exact: true }).isVisible().catch(() => false);
      await dropFiles(box.locator('textarea'), [{ name: 'عرض السعر.txt', mime: 'text/plain', text: 'price-quote-ok' }]).catch(() => undefined);
      const picked = await box.locator('[data-testid="comment-files"]:has-text("عرض السعر.txt")').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      await dropFiles(box.locator('textarea'), [{ name: 'image.png', mime: 'image/png', text: 'png' }], 'paste').catch(() => undefined);
      const pastedChip = box.locator('[data-testid="comment-files"] li', { hasText: 'لقطة-' });
      const pasted = await pastedChip.waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      await pastedChip.getByRole('button').click({ timeout: 5000 }).catch(() => undefined);
      const overlayGone = (await ahmed.page.getByTestId('file-drop-overlay').count().catch(() => 1)) === 0;
      await box.getByTestId('comment-send').click({ timeout: 10000 }).catch(() => undefined);
      const sent = await ahmed.page.locator('[data-testid="event-files"] [data-testid="event-file"]:has-text("عرض السعر.txt")').first()
        .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await admin.page.goto(followUrl);
      const chip = admin.page.locator('[data-testid="event-file"]:has-text("عرض السعر.txt")').first();
      await chip.waitFor({ timeout: 15000 }).catch(() => undefined);
      const [dl] = await Promise.all([admin.page.waitForEvent('download', { timeout: 20000 }).catch(() => null), chip.click().catch(() => undefined)]);
      let content = '';
      if (dl) {
        const file = path.join(ARTIFACTS, 'approval-comment-file.txt');
        await dl.saveAs(file);
        const { readFileSync } = await import('node:fs');
        content = readFileSync(file, 'utf8');
      }
      const fileDb = await runPython(
        'from apps.approvals.models import ApprovalRequest as R; from apps.accounts.models import User; '
          + 'from apps.correspondence.services import can_download, can_read; from apps.notifications.models import Notification as N; '
          + `r = R.objects.get(id=${JSON.stringify(followId)}); `
          + 'e = r.events.filter(kind="comment", files__isnull=False).get(); f = e.files.get(); '
          + 'assert e.note_enc is None and "السعر".encode() not in bytes(f.meta_enc); '
          + 'out = next(u for u in User.objects.filter(is_active=True) if not can_read(u, r.correspondence)); '
          + 'assert can_download(User.objects.get(username="admin"), f) and not can_download(out, f); '
          + 'assert N.objects.filter(ref_id=r.id, kind="approval_comment").exclude(user=r.requested_by).exists()',
      ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
      if (!sent) console.log(`    لقطة: ${await shot(ahmed, 'approval-comment-file')}`);
      check('ملف في تعليق الطلب: أحمد يسحب ملفًا ويفلته من غير نص (واللقطة الملزوقة تتضاف وتتشال)، ومدير النظام ينزّله بمحتواه، والاسم مختوم ومن لا يقرأ الطلب لا ينزّله',
        attachLabel && picked && pasted && overlayGone && sent && content === 'price-quote-ok' && fileDb,
        `label=${attachLabel} picked=${picked} pasted=${pasted} overlay=${overlayGone} sent=${sent} content=${content} db=${fileDb}`);
      // رسالة جديدة: ملف يتسحب ويتساب على الرسالة فيظهر في المرفقات.
      await ahmed.page.goto(`${UI}/mail/compose`);
      const composeDrop = ahmed.page.getByTestId('compose-drop');
      await composeDrop.waitFor({ timeout: 15000 }).catch(() => undefined);
      await dropFiles(composeDrop, [{ name: 'جدول المواعيد.txt', mime: 'text/plain', text: 'x' }]).catch(() => undefined);
      const composeFile = await composeDrop.locator('li', { hasText: 'جدول المواعيد.txt' }).waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      check('رسالة جديدة: سحب ملف وإفلاته على الرسالة يضيفه للمرفقات', composeFile, `file=${composeFile}`);
    }
    if (process.env.SHOTS) {
      await ahmed.page.goto(followUrl);
      await ahmed.page.locator('[data-testid="request-timeline"]').waitFor({ timeout: 10000 }).catch(() => undefined);
      console.log(`    لقطة سجل الطلب: ${await shot(ahmed, 'request-timeline')}`);
    }

    section('8هـ) التنفيذ بعد الاعتماد (المحاسب)');
    // المسؤول يحدد «بعد الاعتماد يُنفّذه» في نوع «طلب صرف».
    await admin.page.goto(`${UI}/request-types`);
    await admin.page.locator('[data-testid="request-type-row"]:has-text("طلب صرف")').first().getByTestId('request-type-edit').click({ timeout: 15000 }).catch(() => undefined);
    await admin.page.fill('#rt-executor', 'محمد').catch(() => undefined);
    await admin.page.locator('[role="listbox"] [role="option"]:has-text("محمد الشهري")').first().click({ timeout: 10000 }).catch(() => undefined);
    await admin.page.locator('h2:has-text("أنواع الطلبات بتوقيع")').click().catch(() => undefined);
    await admin.page.getByRole('button', { name: 'حفظ التعديل' }).click({ timeout: 10000 }).catch(() => undefined);
    const executorSaved = await admin.page.locator('[data-testid="request-type-row"]:has-text("طلب صرف"):has-text("يُنفّذه محمد الشهري")')
      .first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    if (!executorSaved) console.log(`    لقطة: ${await shot(admin, 'type-executor')}`);
    // الطلب المعتمد أعلاه قُدّم قبل التحديد: نربطه بالمنفّذ كما يحدث للطلبات الجديدة عند الاعتماد.
    // «إلغاء الطلب المعتمد» قبل تنفيذه: أحمد (مقدّمه) يلغيه بسبب جاهز — والسبب إجباري — ثم نعيده «بانتظار التنفيذ» لباقي المسار.
    await ahmed.page.goto(followUrl);
    await ahmed.page.getByTestId('cancel-approved-open').click({ timeout: 15000 }).catch(() => undefined);
    const cancelNeedsReason = await ahmed.page.getByTestId('cancel-approved-submit').isDisabled({ timeout: 10000 }).catch(() => false);
    await ahmed.page.getByRole('button', { name: 'تم السداد من حوالة أخرى' }).click({ timeout: 10000 }).catch(() => undefined);
    await ahmed.page.getByTestId('cancel-approved-submit').click({ timeout: 10000 }).catch(() => undefined);
    const cancelShown = await ahmed.page.locator('[data-testid="cancel-reason"]:has-text("تم السداد من حوالة أخرى")').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const cancelDb = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.notifications.models import Notification as N; ' +
        `r = R.objects.get(id=${JSON.stringify(followId)}); assert r.status == "cancelled", r.status; ` +
        'assert N.objects.filter(user=r.executor, ref_id=r.id, kind="approval_cancelled").exists(); ' +
        'R.objects.filter(id=r.id).update(status="approved")',
    ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
    if (!(cancelNeedsReason && cancelShown)) console.log(`    لقطة: ${await shot(ahmed, 'cancel-approved')}`);
    check('إلغاء طلب معتمد قبل تنفيذه: مقدّمه يختار «تم السداد من حوالة أخرى»، فيُلغى ويصل المنفّذ إشعار',
      cancelNeedsReason && cancelShown && cancelDb, `reason=${cancelNeedsReason} shown=${cancelShown} db=${cancelDb}`);

    // الطلب المعتمد أعلاه قُدّم قبل التحديد: ينتقل للمنفّذ تلقائيًا عند الحفظ، ومعه الطلبات المفتوحة الأخرى من النوع.
    await mohamed2.page.goto(`${UI}/approvals`);
    const execTab = mohamed2.page.getByRole('tab', { name: /طلبات للتنفيذ/ });
    const tabShown = await execTab.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await execTab.click({ timeout: 5000 }).catch(() => undefined);
    const stages = await mohamed2.page.locator('[data-testid="stage-filter"] button[aria-pressed="true"]:has-text("بانتظار التنفيذ")')
      .waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    if (!stages) console.log(`    لقطة: ${await shot(mohamed2, 'executor-tab')}`);
    // فلتر مقدّم الطلب يعرض أحمد، واختياره يُبقي طلبه ظاهرًا؛ ومربع التحديد لتنفيذ عدة طلبات.
    await mohamed2.page.selectOption('#ex-requester', { label: /أحمد العتيبي/ }).catch(async () => {
      const opt = await mohamed2.page.locator('#ex-requester option', { hasText: 'أحمد العتيبي' }).first().getAttribute('value').catch(() => null);
      if (opt) await mohamed2.page.selectOption('#ex-requester', opt).catch(() => undefined);
    });
    const filteredRow = await mohamed2.page.locator(`a[href="/approvals/${followId}"]`).waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const checkbox = (await mohamed2.page.locator('[data-testid="executor-list"] input[type="checkbox"]').count()) > 0;
    const stages2 = stages && filteredRow && checkbox;
    if (!stages2) console.log(`    فلتر/تحديد: row=${filteredRow} checkbox=${checkbox}`);
    await mohamed2.page.locator(`a[href="/approvals/${followId}"]`).click({ timeout: 15000 }).catch(() => undefined);
    const execPanel = await mohamed2.page.locator('[data-testid="execute-panel"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await mohamed2.page.fill('#execute-note', 'حُوّل المبلغ اليوم').catch(() => undefined);
    // فاتورتان في التنفيذ (PDF + صورة): يتجمعوا على الخادم في إيصال PDF واحد بصفحتين.
    const invoicePhoto = path.join(work, 'invoice-2.jpg');
    await runPython(`from PIL import Image; Image.new("RGB", (900, 1400), "gray").save(${JSON.stringify(invoicePhoto)}, "JPEG")`).catch(() => undefined);
    await mohamed2.page.setInputFiles('#execute-file', [reqPdf, invoicePhoto]).catch(() => undefined);
    const twoPicked = (await mohamed2.page.locator('[data-testid="execute-file-list"] li').count().catch(() => 0)) === 2;
    await mohamed2.page.getByTestId('execute-submit').click({ timeout: 10000 }).catch(() => undefined);
    const doneBadge = await mohamed2.page.locator('[data-testid="execution-badge"]:has-text("منفَّذ")').first()
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await ahmed.page.goto(followUrl);
    const ahmedSees = await ahmed.page.locator('[data-testid="execution-info"]:has-text("نفّذه محمد الشهري")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const receipt = (await ahmed.page.getByRole('button', { name: 'إيصال التنفيذ' }).count()) === 1;
    const executedDb = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.notifications.models import Notification as N; ' +
        `r = R.objects.get(id=${JSON.stringify(followId)}); assert r.status == "completed" and r.execution_file_id; ` +
        'assert N.objects.filter(user=r.requested_by, ref_id=r.id, kind="approval_executed").exists(); ' +
        'import io; from pypdf import PdfReader; from apps.correspondence.services import read_blob, file_meta; ' +
        'assert file_meta(r.execution_file)["name"] == "إيصالات التنفيذ (2 ملفات).pdf"; ' +
        'assert len(PdfReader(io.BytesIO(read_blob(r.execution_file))).pages) == 2',
    ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
    if (!(execPanel && doneBadge)) console.log(`    لقطة: ${await shot(mohamed2, 'execute')}`);
    check('التنفيذ: المحاسب يجد الطلب في «بانتظار التنفيذ» ويعلّمه «تم التنفيذ» بفاتورتين (PDF وصورة) تتجمعان في إيصال واحد، وأحمد يراه «منفَّذ»',
      executorSaved && tabShown && stages2 && execPanel && twoPicked && doneBadge && ahmedSees && receipt && executedDb,
      `type=${executorSaved} tab=${tabShown} stages=${stages} panel=${execPanel} two=${twoPicked} done=${doneBadge} ahmed=${ahmedSees} receipt=${receipt} db=${executedDb}`);

    // «بعد التنفيذ يدققه»: المسؤول يجعل خالد الدوسري مدققًا لطلب الصرف.
    await admin.page.goto(`${UI}/request-types`);
    await admin.page.locator('[data-testid="request-type-row"]:has-text("طلب صرف")').first().getByTestId('request-type-edit').click({ timeout: 15000 }).catch(() => undefined);
    await admin.page.fill('#rt-auditor', 'خالد').catch(() => undefined);
    await admin.page.locator('[role="listbox"] [role="option"]:has-text("خالد الدوسري")').first().click({ timeout: 10000 }).catch(() => undefined);
    await admin.page.locator('h2:has-text("أنواع الطلبات بتوقيع")').click().catch(() => undefined);
    // «مهلة التدقيق»: 24 ساعة.
    await admin.page.fill('#rt-audit-hours', '24').catch(() => undefined);
    // ساعات عمل (2026-12-26): الجمعة والإجازات الرسمية ما تتحسبش، والخانة بتقول كده.
    const workdaysHint = await admin.page.getByTestId('rt-audit-hours-workdays').innerText({ timeout: 5000 }).catch(() => '');
    check('مهلة التدقيق: الخانة بتوضح إن الجمعة والإجازات الرسمية ما تتحسبش', workdaysHint.includes('الجمعة'), workdaysHint.slice(0, 40));
    await admin.page.getByRole('button', { name: 'حفظ التعديل' }).click({ timeout: 10000 }).catch(() => undefined);
    const auditorSaved = await admin.page.locator('[data-testid="request-type-row"]:has-text("طلب صرف"):has-text("يدققه خالد الدوسري خلال 24 ساعة")')
      .first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    if (!auditorSaved) console.log(`    لقطة: ${await shot(admin, 'type-auditor')}`);
    // نعيد الطلب نفسه «بانتظار التنفيذ» لينفّذه محمد من جديد بعد تحديد المدقق.
    await runPython(
      'from apps.approvals.models import ApprovalRequest as R; ' +
        `R.objects.filter(id=${JSON.stringify(followId)}).update(status="approved", completed_at=None, audit_state="", auditor=None)`,
    );
    await mohamed2.page.goto(followUrl);
    await mohamed2.page.getByTestId('execute-submit').click({ timeout: 15000 }).catch(() => undefined);
    const toAuditBadge = await mohamed2.page.locator('[data-testid="audit-badge"]:has-text("لم يدقق")').first()
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    // خالد يجده في «للتدقيق» ويبدي ملاحظة، فيعود لمحمد.
    await manager.page.goto(`${UI}/approvals`);
    await manager.page.getByRole('tab', { name: /^للتدقيق/ }).click({ timeout: 15000 }).catch(() => undefined);
    const inAuditTab = await manager.page.locator(`[data-testid="audit-list"] a[href="/approvals/${followId}"]`).waitFor({ timeout: 15000 })
      .then(() => true).catch(() => false);
    await manager.page.goto(followUrl);
    const dueShown = await manager.page.locator('[data-testid="audit-due"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await manager.page.getByTestId('audit-mode-flagged').click({ timeout: 15000 }).catch(() => undefined);
    await manager.page.fill('#audit-note', 'الإيصال غير واضح — أرفق نسخة أوضح').catch(() => undefined);
    await manager.page.getByTestId('audit-submit').click({ timeout: 10000 }).catch(() => undefined);
    const flaggedBadge = await manager.page.locator('[data-testid="audit-badge"]:has-text("ملاحظة تدقيق")').first()
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    // صاحب الطلب (أحمد) يوصله إشعار ويشوف الملاحظة في كارت من غير خانة رد (2026-12-26).
    await ahmed.page.goto(followUrl);
    const ownerCard = await ahmed.page.locator('[data-testid="audit-note-card"]:has-text("الإيصال غير واضح")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const ownerNoReply = (await ahmed.page.locator('[data-testid="resend-audit-panel"]').count()) === 0;
    const ownerNotified = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.notifications.models import Notification as N; ' +
        `r = R.objects.get(id=${JSON.stringify(followId)}); ` +
        'n = N.objects.get(user=r.requested_by, ref_id=r.id, kind="approval_audit_noted"); assert "واضح" not in n.title_generic',
    ).then(() => true).catch(() => false);
    check('ملاحظة التدقيق: صاحب الطلب يوصله إشعار بعنوان ثابت ويشوف الملاحظة في كارت من غير رد',
      ownerCard && ownerNoReply && ownerNotified, `card=${ownerCard} noReply=${ownerNoReply} notified=${ownerNotified}`);
    // محمد يرد ويرفق إيصالًا جديدًا ← يعود لخالد ← «سليم».
    await mohamed2.page.goto(followUrl);
    const resendShown = await mohamed2.page.locator('[data-testid="resend-audit-panel"]:has-text("الإيصال غير واضح")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await mohamed2.page.fill('#resend-audit-note', 'أرفقت نسخة أوضح').catch(() => undefined);
    await mohamed2.page.setInputFiles('#resend-audit-file', reqPdf).catch(() => undefined);
    await mohamed2.page.getByTestId('resend-audit-submit').click({ timeout: 10000 }).catch(() => undefined);
    await mohamed2.page.locator('[data-testid="audit-badge"]:has-text("لم يدقق")').first().waitFor({ timeout: 15000 }).catch(() => undefined);
    await manager.page.goto(followUrl);
    await manager.page.getByTestId('audit-submit').click({ timeout: 15000 }).catch(() => undefined);
    const passedBadge = await manager.page.locator('[data-testid="audit-badge"]:has-text("مدقَّق")').first()
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const auditDb = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.notifications.models import Notification as N; ' +
        `r = R.objects.get(id=${JSON.stringify(followId)}); assert r.audit_state == "passed" and r.audited_at; ` +
        'assert list(r.events.filter(kind__startswith="audit").order_by("created_at").values_list("kind", flat=True)) == ' +
        '["audit_flagged", "audit_resent", "audit_passed"]; ' +
        'assert N.objects.filter(user=r.executor, ref_id=r.id, kind="approval_audit_flagged").exists(); ' +
        'assert N.objects.filter(user=r.requested_by, ref_id=r.id, kind="approval_audited").exists()',
    ).then(() => true).catch(() => false);
    if (!(flaggedBadge && passedBadge)) console.log(`    لقطة: ${await shot(manager, 'audit')}`);
    check('التدقيق بعد التنفيذ: يصل للمدقق، «ملاحظة تدقيق» تعيده للمنفّذ، يرد بإيصال جديد، ثم «سليم»',
      auditorSaved && toAuditBadge && inAuditTab && flaggedBadge && resendShown && passedBadge && auditDb,
      `type=${auditorSaved} pending=${toAuditBadge} tab=${inAuditTab} flagged=${flaggedBadge} resend=${resendShown} passed=${passedBadge} db=${auditDb}`);
    // «مهلة التدقيق»: الطلب نفسه بانتظار التدقيق ومهلته انتهت ← المهمة الدورية تغلقه «تدقيق تلقائي».
    await runPython(
      'from datetime import timedelta; from django.utils import timezone; from django.core.management import call_command; ' +
        'from apps.approvals.models import ApprovalRequest as R; ' +
        `R.objects.filter(id=${JSON.stringify(followId)}).update(audit_state="pending", audited_at=None, audit_due_at=timezone.now() - timedelta(minutes=5)); ` +
        'call_command("expire_audits")',
    ).catch(() => undefined);
    await manager.page.goto(followUrl);
    const autoBadge = await manager.page.locator('[data-testid="audit-badge"][data-auto="1"]:has-text("تدقيق تلقائي")').first()
      .waitFor({ timeout: 15000 }).then(async () => {
        // لون مختلف عن «مدقَّق ✓» الأخضر.
        const bg = await manager.page.locator('[data-testid="audit-badge"][data-auto="1"]').first().evaluate((el) => getComputedStyle(el).backgroundColor);
        return bg !== 'rgb(209, 250, 229)' && bg !== 'rgba(0, 0, 0, 0)';
      }).catch(() => false);
    const noPanel = (await manager.page.locator('[data-testid="audit-panel"]').count()) === 0;
    const autoEvent = await manager.page.getByText('انتهت مهلة تدقيقه').first().isVisible({ timeout: 5000 }).catch(() => false);
    const autoDb = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.notifications.models import Notification as N; ' +
        `r = R.objects.get(id=${JSON.stringify(followId)}); assert r.audit_state == "passed" and r.audit_auto; ` +
        'assert N.objects.filter(user=r.auditor, ref_id=r.id, kind="approval_audit_auto").exists()',
    ).then(() => true).catch(() => false);
    check('مهلة التدقيق: 24 ساعة من «أنواع الطلبات»، تظهر للمدقق، وبعد انتهائها يُغلق الطلب «تدقيق تلقائي» بلا لوحة تدقيق',
      dueShown && autoBadge && noPanel && autoEvent && autoDb,
      `due=${dueShown} badge=${autoBadge} noPanel=${noPanel} event=${autoEvent} db=${autoDb}`);
    // «إعادة فتح التدقيق»: المسؤول يعيد «تدقيق تلقائي» إلى «لم يدقق» بمهلة جديدة ← المدقق يدقّقه فعلًا.
    await admin.page.goto(followUrl);
    const reopenBox = await admin.page.getByTestId('audit-reopen-box').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await admin.page.getByTestId('audit-reopen').click({ timeout: 10000 }).catch(() => undefined);
    await admin.page.getByTestId('audit-reopen-confirm').click({ timeout: 10000 }).catch(() => undefined);
    const reopenedBadge = await admin.page.locator('[data-testid="audit-badge"]:has-text("لم يدقق")').first()
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await manager.page.goto(followUrl);
    const auditPanelBack = await manager.page.getByTestId('audit-panel').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await manager.page.getByTestId('audit-submit').click({ timeout: 10000 }).catch(() => undefined);
    const rePassedBadge = await manager.page.locator('[data-testid="audit-badge"]:has-text("مدقَّق")').first()
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const reopenDb = await runPython(
      'from apps.approvals.models import ApprovalRequest as R; from apps.audit.models import AuditLog as L; ' +
        `r = R.objects.get(id=${JSON.stringify(followId)}); assert r.audit_state == "passed" and not r.audit_auto; ` +
        'assert "audit_reopened" in list(r.events.values_list("kind", flat=True)); ' +
        'assert L.objects.filter(action="approval_audit_reopened").count() == 1',
    ).then(() => true).catch(() => false);
    if (!(reopenBox && reopenedBadge && rePassedBadge)) console.log(`    لقطة: ${await shot(admin, 'audit-reopen')}`);
    check('إعادة فتح التدقيق: «تدقيق تلقائي» يعود «لم يدقق» بمهلة جديدة كاملة، والمدقق يدقّقه فعلًا، ويُسجَّل في السجل والتدقيق',
      reopenBox && reopenedBadge && auditPanelBack && rePassedBadge && reopenDb,
      `box=${reopenBox} badge=${reopenedBadge} panel=${auditPanelBack} passed=${rePassedBadge} db=${reopenDb}`);

    {
      // مدير النظام (أكثر من طلب في «وصلتني»): البحث والنوع يضيّقان ثم يرجعان.
      const ap = admin.page;
      await ap.goto(`${UI}/approvals`);
      await ap.getByRole('tab', { name: 'وصلتني' }).click({ timeout: 10000 }).catch(() => undefined);
      const rowsSel = 'a[href^="/approvals/"]:not([href*="verify"])';
      await ap.locator('#lf-q-received').waitFor({ timeout: 15000 }).catch(() => undefined);
      const before = await ap.locator(rowsSel).count();
      const ref = ((await ap.locator(`${rowsSel} span.font-mono`).first().innerText({ timeout: 5000 }).catch(() => '')) || '').trim();
      await ap.locator('#lf-q-received').fill(ref.toLowerCase()).catch(() => undefined);
      await ap.locator('[data-testid="list-count"]').waitFor({ timeout: 5000 }).catch(() => undefined);
      const one = await ap.locator(rowsSel).count();
      await ap.locator('#lf-q-received').fill('لا-يوجد-طلب-بهذا-الاسم').catch(() => undefined);
      const empty = await ap.getByText('لا طلبات بهذه الفلاتر').isVisible({ timeout: 5000 }).catch(() => false);
      await ap.getByRole('button', { name: 'مسح الفلاتر' }).click({ timeout: 5000 }).catch(() => undefined);
      const after = await ap.locator(rowsSel).count();
      check('فلاتر «وصلتني»: البحث برقم الطلب يُظهره وحده، وبلا نتيجة «لا طلبات بهذه الفلاتر»، و«مسح الفلاتر» يرجع الكل',
        before > 1 && one === 1 && empty && after === before, `before=${before} ref=${ref} one=${one} empty=${empty} after=${after}`);
    }

    {
      // «مرحلة الطلب»: الموقّع ورقيًا تحت «عند المنفّذ مباشرة»، وليس «عند المعتمدين»، والعدد يطابق.
      const ap = ahmed.page;
      const pid = presignedUrl.split('/').pop();
      // الطلب الموقّع ورقيًا رُفض بـ«لم أوقّعه» فوق؛ نعيده «بانتظار التنفيذ» ليظهر في مرحلته.
      await runPython(
        'from apps.approvals.models import ApprovalRequest as R; ' +
          `R.objects.filter(id=${JSON.stringify(pid)}).update(status="approved", presigned_disputed_at=None, decided_at=None)`,
      ).catch(() => undefined);
      await ap.goto(`${UI}/approvals`);
      await ap.getByRole('tab', { name: 'طلباتي' }).click({ timeout: 10000 }).catch(() => undefined);
      const chips = ap.locator('[data-testid="stage-filter-list"] button');
      await chips.first().waitFor({ timeout: 15000 }).catch(() => undefined);
      const directChip = chips.filter({ hasText: 'عند المنفّذ مباشرة' });
      await directChip.waitFor({ timeout: 10000 }).catch(() => undefined);
      const directLabel = (await directChip.textContent({ timeout: 5000 }).catch((e) => `ERR ${e.message.slice(0, 80)}`)) || '';
      await directChip.click({ timeout: 5000 }).catch(() => undefined);
      const shownDirect = await ap.locator(`a[href$="${pid}"]`).isVisible({ timeout: 5000 }).catch(() => false);
      const n = Number((directLabel.match(/\((\d+)\)/) || [])[1] || -1);
      const rowsNow = await ap.locator('a[href^="/approvals/"]:not([href*="verify"])').count();
      const apprChip = chips.filter({ hasText: 'عند المعتمدين' });
      let notUnderApprovers = true;
      if (await apprChip.count()) {
        await apprChip.click().catch(() => undefined);
        notUnderApprovers = (await ap.locator(`a[href$="${pid}"]`).count()) === 0;
      }
      await chips.filter({ hasText: 'كل المراحل' }).click().catch(() => undefined);
      check('«مرحلة الطلب»: الموقّع ورقيًا تحت «عند المنفّذ مباشرة» لا «عند المعتمدين»، والعدد يطابق القائمة',
        shownDirect && n === rowsNow && notUnderApprovers, `direct=${shownDirect} chip=${n} label=${directLabel} rows=${rowsNow} notApprovers=${notUnderApprovers}`);
    }

    {
      // تعديل إيصال التنفيذ وطلب تصحيحه: قبل الاطلاع تعديل مباشر (استبدال/حذف مع بقاء النسخ)،
      // وبعد الاطلاع يُقفل ويطلب رافعه تصحيحًا يبتّ فيه المدقق مستقلين، والقرار الأول يحسم.
      section('8هـ-2) تعديل إيصال التنفيذ وطلب تصحيحه');
      const pid = presignedUrl.split('/').pop();
      const reset = () => runPython(
        'from apps.approvals.models import ApprovalRequest as R; ' +
          `R.objects.filter(id=${JSON.stringify(pid)}).update(status="approved", completed_at=None, execution_file=None, audit_state="", auditor=None, execution_blocked_at=None, decided_at=None)`,
      ).catch(() => undefined);
      // نجعل خالد الدوسري مدققًا لنوع «إجازة موقّعة» — يُنسخ إلى الطلب عند التنفيذ.
      await runPython(
        'from apps.accounts.models import User; from apps.approvals.models import ApprovalWorkflow as W; ' +
          'W.objects.filter(name="إجازة موقّعة").update(auditor=User.objects.get(username="manager"))',
      ).catch(() => undefined);

      // أ) التعديل المباشر قبل الاطلاع: استبدال ثم حذف، والنسخ تبقى في السجل.
      await reset();
      await mohamed2.page.goto(presignedUrl);
      await mohamed2.page.getByTestId('execute-panel').waitFor({ timeout: 15000 }).catch(() => undefined);
      await mohamed2.page.setInputFiles('#execute-file', reqPdf).catch(() => undefined);
      await mohamed2.page.getByTestId('execute-submit').click({ timeout: 10000 }).catch(() => undefined);
      const editBox = await mohamed2.page.getByTestId('receipt-edit-box').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await mohamed2.page.getByTestId('receipt-replace-open').click({ timeout: 10000 }).catch(() => undefined);
      await mohamed2.page.setInputFiles('#receipt-replace-file', reqPdf).catch(() => undefined);
      await mohamed2.page.getByTestId('receipt-replace-submit').click({ timeout: 10000 }).catch(() => undefined);
      await mohamed2.page.getByTestId('receipt-history').waitFor({ timeout: 15000 }).catch(() => undefined);
      await mohamed2.page.getByTestId('receipt-delete-open').click({ timeout: 10000 }).catch(() => undefined);
      await mohamed2.page.getByTestId('receipt-delete-submit').click({ timeout: 10000 }).catch(() => undefined);
      const receiptGone = await mohamed2.page.locator('[data-testid="execution-info"] button:has-text("إيصال التنفيذ")')
        .waitFor({ state: 'detached', timeout: 15000 }).then(() => true).catch(() => false);
      const directDb = await runPython(
        'from apps.approvals.models import ApprovalRequest as R; from apps.correspondence.models import StoredFile as S; ' +
          `r = R.objects.get(id=${JSON.stringify(pid)}); ` +
          'assert r.status == "completed" and r.execution_file_id is None; ' +
          'rows = sorted(r.execution_receipts.values_list("end_reason", flat=True)); ' +
          'assert rows == ["removed", "replaced"], rows; ' +
          'assert all(S.objects.get(id=f).deleted_at is None for f in r.execution_receipts.values_list("file_id", flat=True))',
      ).then(() => true).catch(() => false);
      check('الإيصال قبل الاطلاع: استبدال وحذف مباشران من صفحة الطلب، والنسخ القديمة محفوظة في السجل دون فقدان',
        editBox && receiptGone && directDb, `edit=${editBox} gone=${receiptGone} db=${directDb}`);

      // ب) الاطلاع يقفل التعديل المباشر ويظهر «طلب تصحيح الإيصال».
      await reset();
      await mohamed2.page.goto(presignedUrl);
      await mohamed2.page.setInputFiles('#execute-file', reqPdf).catch(() => undefined);
      await mohamed2.page.getByTestId('execute-submit').click({ timeout: 10000 }).catch(() => undefined);
      await mohamed2.page.locator('[data-testid="execution-info"] button:has-text("إيصال التنفيذ")').waitFor({ timeout: 15000 }).catch(() => undefined);
      await ahmed.page.goto(presignedUrl);
      const [viewDl] = await Promise.all([
        ahmed.page.waitForEvent('download', { timeout: 20000 }).catch(() => null),
        ahmed.page.locator('button:has-text("إيصال التنفيذ")').click({ timeout: 15000 }).catch(() => undefined),
      ]);
      await mohamed2.page.reload();
      const lockBox = await mohamed2.page.getByTestId('receipt-correction-box').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const lockText = await mohamed2.page.getByTestId('receipt-correction-box').innerText({ timeout: 5000 }).catch(() => '');
      const viewedReason = lockText.includes('اطّلع مشارك آخر');
      const viewersDb = await runPython(
        'from apps.approvals.models import ExecutionReceiptView as V; ' +
          'assert V.objects.filter(viewer__username="ahmed").exists()',
      ).then(() => true).catch(() => false);
      check('بعد الاطلاع: تنزيل الإيصال يقفل التعديل المباشر ويُظهر «طلب تصحيح الإيصال»، ويُسجَّل المشاهد بوقته',
        Boolean(viewDl) && lockBox && viewedReason && viewersDb,
        `dl=${Boolean(viewDl)} box=${lockBox} reason=${viewedReason} db=${viewersDb}`);

      // ج) رافع الإيصال يطلب تصحيحًا ← المدقق يعتمد ← الإيصال الجديد يصبح الحالي والطلب على حاله.
      await mohamed2.page.getByTestId('receipt-correction-open').click({ timeout: 10000 }).catch(() => undefined);
      await mohamed2.page.fill('#receipt-correction-reason', 'أرفقت إيصالًا خاطئًا بالخطأ').catch(() => undefined);
      await mohamed2.page.setInputFiles('#receipt-correction-file', reqPdf).catch(() => undefined);
      await mohamed2.page.getByTestId('receipt-correction-submit').click({ timeout: 10000 }).catch(() => undefined);
      const statusBox = await mohamed2.page.getByTestId('receipt-correction-status').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const askDb = await runPython(
        'from apps.approvals.models import ApprovalRequest as R; from apps.notifications.models import Notification as N; ' +
          `r = R.objects.get(id=${JSON.stringify(pid)}); c = r.receipt_corrections.get(status="pending"); ` +
          'assert c.reason_enc; ' +
          'assert N.objects.filter(user=r.auditor, ref_id=r.id, kind="approval_receipt_correction_requested").exists()',
      ).then(() => true).catch(() => false);
      await manager.page.goto(presignedUrl);
      const reviewPanel = await manager.page.getByTestId('receipt-correction-review').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await manager.page.getByTestId('correction-approve-open').click({ timeout: 10000 }).catch(() => undefined);
      await manager.page.getByTestId('correction-approve-submit').click({ timeout: 10000 }).catch(() => undefined);
      await manager.page.locator('[data-testid="receipt-history"] summary').click({ timeout: 10000 }).catch(() => undefined);
      const correctedShown = await manager.page.locator('[data-testid="receipt-corrections-history"]:has-text("اعتُمد التصحيح")')
        .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const approveDb = await runPython(
        'from apps.approvals.models import ApprovalRequest as R; from apps.correspondence.models import StoredFile as S; ' +
          'from apps.notifications.models import Notification as N; from apps.audit.models import AuditLog as L; ' +
          `r = R.objects.get(id=${JSON.stringify(pid)}); c = r.receipt_corrections.get(); ` +
          'assert r.status == "completed" and r.execution_file_id == c.new_file_id; ' +
          'assert r.execution_receipts.filter(end_reason="corrected").count() == 1; ' +
          'assert all(S.objects.get(id=f).deleted_at is None for f in r.execution_receipts.values_list("file_id", flat=True)); ' +
          'assert N.objects.filter(user=r.executor, ref_id=r.id, kind="approval_receipt_correction_approved").exists(); ' +
          'assert L.objects.filter(action="approval_receipt_correction_approved", target_id=r.id).exists(); ' +
          'assert "receipt_correction_requested" in list(r.events.values_list("kind", flat=True))',
      ).then(() => true).catch(() => false);
      check('طلب التصحيح: رافع الإيصال يرسله بسبب وملف ← المدقق يعتمد مستقلًا ← الإيصال الجديد حالي والطلب والتدقيق على حالهما',
        statusBox && askDb && reviewPanel && correctedShown && approveDb,
        `status=${statusBox} ask=${askDb} review=${reviewPanel} shown=${correctedShown} db=${approveDb}`);

      // د) القرار الثاني بعد الحسم مرفوض: تختفي لوحة المراجعة ولا يُنشأ قرار جديد.
      const secondPanel = (await manager.page.getByTestId('receipt-correction-review').count()) === 0;
      const secondDb = await runPython(
        'from apps.approvals.models import ExecutionReceiptCorrection as C; assert C.objects.count() == 1',
      ).then(() => true).catch(() => false);
      check('قرار ثانٍ بعد الحسم: تختفي لوحة المراجعة ولا يُنشأ قرار جديد', secondPanel && secondDb, `panel=${secondPanel} db=${secondDb}`);
    }

    section('8و) التذكيرات');
    // أحمد يكلّف محمدًا بمهمة بعد ساعتين، ومحمد يجدها ويعلّمها «تمّت»؛ والإشعار بلا عنوانها.
    await ahmed.page.goto(`${UI}/reminders`);
    await ahmed.page.getByTestId('new-reminder').click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.getByRole('button', { name: 'مهمة', exact: true }).click({ timeout: 5000 }).catch(() => undefined);
    await ahmed.page.fill('#rm-title', 'تسليم كشف الحضور').catch(() => undefined);
    const due = new Date(Date.now() + 2 * 3600 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    const local = `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}T${pad(due.getHours())}:${pad(due.getMinutes())}`;
    await ahmed.page.fill('#rm-at', local).catch(() => undefined);
    await ahmed.page.locator('label:has-text("لي أنا") input').uncheck().catch(() => undefined);
    await ahmed.page.fill('#rm-people', 'محمد').catch(() => undefined);
    await ahmed.page.locator('[role="listbox"] [role="option"]:has-text("محمد الشهري")').first().click({ timeout: 10000 }).catch(() => undefined);
    await ahmed.page.locator('h2:has-text("التذكيرات")').click().catch(() => undefined);
    await ahmed.page.getByTestId('save-reminder').click({ timeout: 10000 }).catch(() => undefined);
    const reminderSaved = await ahmed.page.locator('[data-testid="reminder-detail"]:has-text("تسليم كشف الحضور")')
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    if (!reminderSaved) console.log(`    لقطة: ${await shot(ahmed, 'reminder-new')}`);
    await mohamed2.page.goto(`${UI}/reminders`);
    const reminderRow = mohamed2.page.locator('[data-testid="reminder-row"]', { hasText: 'تسليم كشف الحضور' });
    const reminderListed = await reminderRow.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    await reminderRow.click({ timeout: 5000 }).catch(() => undefined);
    await mohamed2.page.getByTestId('reminder-done').click({ timeout: 10000 }).catch(() => undefined);
    const reminderDone = await mohamed2.page.locator('text=تمّت ✓').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const userReminderDb = await runPython(
      'from apps.reminders.models import ReminderTarget as T; from apps.notifications.models import Notification as N; ' +
        't = T.objects.get(user__username="mohamed", reminder__created_by__username="ahmed"); assert t.done_at; ' +
        'n = N.objects.get(user__username="mohamed", kind="reminder_assigned"); assert "كشف" not in n.title_generic; ' +
        'assert N.objects.filter(user__username="ahmed", kind="reminder_done").exists()',
    ).then(() => true).catch(() => false);
    check('التذكيرات: أحمد يكلّف محمدًا بمهمة، فيجدها محمد ويعلّمها «تمّت» ويُبلَّغ أحمد (والإشعار بلا العنوان)',
      reminderSaved && reminderListed && reminderDone && userReminderDb,
      `saved=${reminderSaved} listed=${reminderListed} done=${reminderDone} db=${userReminderDb}`);
    // «تذكير بموعد» من رسالة أرسلها أحمد: العنوان والمستلمون جاهزون.
    await ahmed.page.goto(`${UI}/mail/sent`);
    await ahmed.page.locator(`button:has-text("${subject}")`).first().click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.getByTestId('reminder-from-mail').first().click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.waitForFunction(() => (document.querySelector('#rm-title')?.value ?? '') !== '', null, { timeout: 15000 }).catch(() => undefined);
    const fromMailTitle = await ahmed.page.locator('#rm-title').inputValue({ timeout: 5000 }).catch(() => '');
    const fromMailPeople = await ahmed.page.locator('[data-testid="reminder-form"]').innerText().catch(() => '');
    if (!fromMailTitle) console.log(`    لقطة: ${await shot(ahmed, 'reminder-from-mail')}`);
    check('«تذكير بموعد» من رسالة: العنوان ومستلموها جاهزون في التذكير', fromMailTitle.includes(subject) && fromMailPeople.includes('محمد الشهري'),
      `title=${Boolean(fromMailTitle)} people=${fromMailPeople.includes('محمد الشهري')}`);
    // من رد محمد على رسالة أحمد: المحادثة بدأها أحمد، فالحضور جاهزون والعنوان بلا «رد:».
    await ahmed.page.goto(`${UI}/mail/inbox`);
    await ahmed.page.locator(`button:has-text("رد: ${subject}")`).first().click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.getByTestId('reminder-from-mail').first().click({ timeout: 15000 }).catch(() => undefined);
    await ahmed.page.waitForFunction(() => (document.querySelector('#rm-title')?.value ?? '') !== '', null, { timeout: 15000 }).catch(() => undefined);
    const fromReplyTitle = await ahmed.page.locator('#rm-title').inputValue({ timeout: 5000 }).catch(() => '');
    await ahmed.page.locator('[data-testid="reminder-form"]:has-text("محمد الشهري")').waitFor({ timeout: 10000 }).catch(() => undefined);
    const fromReplyPeople = await ahmed.page.locator('[data-testid="reminder-form"]').innerText().catch(() => '');
    check('«تذكير بموعد» من رد في محادثة بدأتها: الحضور جاهزون والعنوان عنوان الأصل',
      fromReplyTitle.trim() === subject && fromReplyPeople.includes('محمد الشهري'), `title=${fromReplyTitle.slice(0, 30)} people=${fromReplyPeople.includes('محمد الشهري')}`);

    section('8ز) طلبات التدقيق للفروع');
    {
      // المسؤول: سارة ترسل طلبات التدقيق، ومحمد محاسب فرع الرياض (مديره خالد).
      const ap = admin.page;
      await ap.goto(`${UI}/request-types`);
      await ap.locator('[data-testid="ba-settings"]').waitFor({ timeout: 15000 }).catch(() => undefined);
      await ap.fill('#ba-filers', 'سارة').catch(() => undefined);
      await ap.locator('[role="listbox"] [role="option"]:has-text("سارة القحطاني")').first().click({ timeout: 10000 }).catch(() => undefined);
      await ap.locator('[data-testid="ba-settings"] h3').click().catch(() => undefined);
      const row = ap.locator('[data-testid="ba-branch-row"]:has-text("خالد الدوسري")').first();
      await row.locator('input').first().fill('محمد').catch(() => undefined);
      await row.locator('[role="option"]:has-text("محمد الشهري")').first().click({ timeout: 10000 }).catch(() => undefined);
      await ap.locator('[data-testid="ba-settings"] h3').click().catch(() => undefined);
      await ap.getByTestId('ba-settings-save').click({ timeout: 10000 }).catch(() => undefined);
      const settingsSaved = await ap.locator('[data-testid="ba-settings-msg"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!settingsSaved) console.log(`    لقطة: ${await shot(admin, 'ba-settings')}`);

      // سارة: «طلبات التدقيق» من الموافقات ← طلب جديد لفرع الرياض.
      const sp = sara.page;
      await sp.goto(`${UI}/approvals`);
      const linkShown = await sp.getByTestId('ba-link').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await sp.goto(`${UI}/branch-audits`);
      await sp.getByTestId('ba-new-btn').click({ timeout: 15000 }).catch(() => undefined);
      await sp.locator('#ba-branch option:has-text("الرياض")').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
      const ryd = await sp.evaluate(() => [...document.querySelectorAll('#ba-branch option')].find((o) => o.textContent?.includes('الرياض'))?.value ?? '');
      await sp.selectOption('#ba-branch', ryd).catch(() => undefined);
      await sp.fill('#ba-title', 'إيراد يوم الخميس').catch(() => undefined);
      await sp.fill('#ba-note', 'راجعوا إيراد الخميس وأرسلوا الكشف').catch(() => undefined);
      await sp.getByTestId('ba-send').click({ timeout: 10000 }).catch(() => undefined);
      await sp.waitForURL(/\/branch-audits\/[0-9a-f-]{36}$/, { timeout: 15000 }).catch(() => undefined);
      const baUrl = sp.url();
      const baId = baUrl.split('/').pop() ?? '';
      const recipients = await sp.getByTestId('ba-recipients').innerText({ timeout: 15000 }).catch(() => '');
      const sentOk = /[0-9a-f-]{36}$/.test(baUrl) && recipients.includes('خالد الدوسري') && recipients.includes('محمد الشهري');
      if (!sentOk) console.log(`    لقطة: ${await shot(sara, 'ba-new')}`);
      check('طلب تدقيق: المسؤول يحدد المرسِل ومحاسب الفرع، وسارة ترسله لفرع الرياض فيصل لمديره ومحاسبه في طلب واحد',
        settingsSaved && linkShown && sentOk, `settings=${settingsSaved} link=${linkShown} sent=${sentOk} to=${recipients.slice(0, 60)}`);

      // المدير التنفيذي يتابع من أول خطوة: الطلب في قائمته قبل المهلة، بلا لوحة قرار ولا رد.
      await archivist.page.goto(`${UI}/branch-audits`);
      const execListed = await archivist.page.locator(`a[href$="${baId}"]`).first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await archivist.page.goto(`${UI}/branch-audits/${baId}`);
      const execOpens = await archivist.page.locator('[data-testid="ba-status"][data-status="open"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const execNoPanels = (await archivist.page.locator('[data-testid="ba-decide-panel"], #ba-answer-note').count().catch(() => 1)) === 0;
      check('طلب تدقيق: المدير التنفيذي يراه من لحظة الإرسال (قبل المهلة)، بلا لوحة قرار',
        execListed && execOpens && execNoPanels, `listed=${execListed} open=${execOpens} noPanels=${execNoPanels}`);

      // المحاسب يرد ← سارة تعيده بملاحظة ← تنتهي المهلة (المهمة الدورية) ← إنذار والمدير التنفيذي يقرر.
      await mohamed2.page.goto(`${UI}/branch-audits/${baId}`);
      await mohamed2.page.fill('#ba-answer-note', 'أرسلنا الكشف').catch(() => undefined);
      await mohamed2.page.getByTestId('ba-answer-send').click({ timeout: 15000 }).catch(() => undefined);
      const answered = await mohamed2.page.locator('[data-testid="ba-status"][data-status="answered"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await sp.goto(`${UI}/branch-audits/${baId}`);
      await sp.fill('#ba-review-note', 'الكشف ناقص يوم الجمعة').catch(() => undefined);
      await sp.getByTestId('ba-return').click({ timeout: 15000 }).catch(() => undefined);
      const returned = await sp.locator('[data-testid="ba-status"][data-status="open"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await runPython(
        'from datetime import timedelta; from django.utils import timezone; from django.core.management import call_command; ' +
          'from apps.branch_audits.models import BranchAuditRequest as R; ' +
          `R.objects.filter(id=${JSON.stringify(baId)}).update(due_at=timezone.now() - timedelta(minutes=5)); ` +
          'call_command("branch_audit_deadlines")',
      ).catch(() => undefined);
      const xp = archivist.page;
      await xp.goto(`${UI}/branch-audits/${baId}`);
      const overdueShown = await xp.locator('[data-testid="ba-status"][data-status="overdue"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const warningEvent = await xp.locator('[data-testid="ba-event"][data-kind="overdue"]').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      await xp.locator('[data-testid="ba-decide-panel"] button:has-text("خصم")').click({ timeout: 15000 }).catch(() => undefined);
      await xp.fill('#ba-amount', '1').catch(() => undefined);
      await xp.fill('#ba-decide-note', 'تأخر بدون عذر').catch(() => undefined);
      await xp.getByTestId('ba-decide').click({ timeout: 10000 }).catch(() => undefined);
      const decided = await xp.locator('[data-testid="ba-event"][data-kind="decision"]:has-text("خصم يوم")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!(overdueShown && decided)) console.log(`    لقطة: ${await shot(archivist, 'ba-decide')}`);

      // المدير يرد متأخرًا ← سارة تقبل وتغلق ← التقرير: إنذار واحد على الفرع.
      await manager.page.goto(`${UI}/branch-audits/${baId}`);
      await manager.page.fill('#ba-answer-note', 'أرسلنا كشف الجمعة').catch(() => undefined);
      await manager.page.getByTestId('ba-answer-send').click({ timeout: 15000 }).catch(() => undefined);
      await manager.page.locator('[data-testid="ba-status"][data-status="answered"]').waitFor({ timeout: 15000 }).catch(() => undefined);
      await sp.goto(`${UI}/branch-audits/${baId}`);
      await sp.getByTestId('ba-close').click({ timeout: 15000 }).catch(() => undefined);
      const closed = await sp.locator('[data-testid="ba-status"][data-status="closed"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await xp.goto(`${UI}/branch-audits`);
      await xp.getByRole('tab', { name: 'تقرير الفروع' }).click({ timeout: 15000 }).catch(() => undefined);
      const reportWarn = await xp.locator('[data-testid="ba-report-row"]:has-text("الرياض") [data-testid="ba-report-warnings"]').first()
        .innerText({ timeout: 15000 }).catch(() => '');
      const baDb = await runPython(
        'from apps.branch_audits.models import BranchAuditRequest as R; from apps.notifications.models import Notification as N; ' +
          `r = R.objects.get(id=${JSON.stringify(baId)}); assert r.status == "closed" and r.warnings == 1; ` +
          'assert list(r.events.order_by("created_at").values_list("kind", flat=True)) == ' +
          '["filed", "answered", "returned", "overdue", "decision", "answered", "closed"]; ' +
          'assert N.objects.filter(user__username="archivist", ref_id=r.id, kind="branch_audit_escalated").exists(); ' +
          'assert N.objects.filter(user__username="archivist", ref_id=r.id, kind="branch_audit_watch_filed").exists(); ' +
          'assert N.objects.filter(user__username="archivist", ref_id=r.id, kind="branch_audit_closed").exists(); ' +
          'assert N.objects.filter(user__username="mohamed", ref_id=r.id, kind="branch_audit_decision").exists(); ' +
          'assert all("إيراد" not in n.title_generic for n in N.objects.filter(ref_id=r.id))',
      ).then(() => true).catch(() => false);
      check('طلب تدقيق: المحاسب يرد، سارة تعيده، تنتهي المهلة فيُسجَّل إنذار ويقرر المدير التنفيذي «خصم يوم»، يرد المدير وتغلقه سارة، والتقرير يعدّ الإنذار',
        answered && returned && overdueShown && warningEvent && decided && closed && reportWarn.trim() === '1' && baDb,
        `answered=${answered} returned=${returned} overdue=${overdueShown} warning=${warningEvent} decided=${decided} closed=${closed} report=${reportWarn} db=${baDb}`);
    }

    section('8ح) التكليف بإنشاء مهمة');
    {
      // المسؤول يضبط المهلتين من «أنواع الطلبات» (تذكير بعد ساعة عمل، تنبيه بعد ساعتين).
      const ap = admin.page;
      await ap.goto(`${UI}/request-types`);
      const settingsCard = await ap.locator('[data-testid="to-settings"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await ap.fill('#to-remind_hours', '1').catch(() => undefined);
      await ap.fill('#to-escalate_hours', '2').catch(() => undefined);
      await ap.getByTestId('to-settings-save').click({ timeout: 10000 }).catch(() => undefined);
      const toSettingsSaved = await ap.locator('[data-testid="to-settings-msg"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!toSettingsSaved) console.log(`    لقطة: ${await shot(admin, 'to-settings')}`);

      // محادثة يقرأها مدير الفرع: أحمد يرسل لخالد.
      const toSubject = 'متابعة موردي الكتب';
      await runPython(
        'import uuid; from apps.accounts.models import User; '
          + 'from apps.correspondence.services import create_correspondence, resolve_sender_membership; '
          + 'a = User.objects.get(username="ahmed"); k = User.objects.get(username="manager"); '
          + 'create_correspondence(requester=a, to_ids=[str(k.id)], cc_ids=[], bcc_ids=[], priority="normal", '
          + 'classification="normal", due_date=None, membership_id=resolve_sender_membership(a).id, '
          + `client_ref=uuid.uuid4(), subject=${JSON.stringify(toSubject)}, `
          + 'body="راجع عروض أسعار الموردين وأرسل التوصية.", attachment_ids=[], send=True)',
      ).catch((e) => console.log(`    إنشاء المحادثة فشل: ${e.message}`));

      // خالد يفتحها ويكلّف محمدًا بإنشاء مهمة على برنامج المهام.
      const mp = manager.page;
      await mp.goto(`${UI}/mail/inbox`);
      await mp.locator(`button:has-text("${toSubject}")`).first().click({ timeout: 15000 }).catch(() => undefined);
      await mp.getByTestId('task-order-btn').click({ timeout: 15000 }).catch(() => undefined);
      await mp.locator('[data-testid="to-form"]').waitFor({ timeout: 15000 }).catch(() => undefined);
      await mp.fill('#to-assignee', 'محمد').catch(() => undefined);
      await mp.locator('[role="listbox"] [role="option"]:has-text("محمد الشهري")').first().click({ timeout: 10000 }).catch(() => undefined);
      await mp.fill('#to-note', 'أولوية عالية').catch(() => undefined);
      // اسم مكتوب في «المهمة لمن؟» ولم يُختر من القائمة: لا إرسال (كان يُتجاهل بصمت)، ثم «المهمة لي أنا».
      await mp.fill('#to-performer', 'سارة').catch(() => undefined);
      await mp.locator('h3:has-text("إنشاء مهمة بخصوص")').click({ timeout: 5000 }).catch(() => undefined);
      const unpickedBlocked = (await mp.getByTestId('to-unpicked').isVisible().catch(() => false))
        && (await mp.getByTestId('to-send').isDisabled().catch(() => false));
      await mp.getByTestId('to-for-me').check({ timeout: 5000 }).catch(() => undefined);
      const sendable = await mp.getByTestId('to-send').isEnabled().catch(() => false);
      await mp.getByTestId('to-send').click({ timeout: 10000 }).catch(() => undefined);
      const stripShown = await mp.locator('[data-testid="to-strip"]:has-text("محمد الشهري"):has-text("ينجزها خالد الدوسري")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const pillOpen = await mp.locator('[data-testid="to-strip"] [data-testid="to-status"][data-status="open"]').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      const sourceUrl = mp.url();
      check('إنشاء مهمة: المسؤول يضبط المهلتين، وخالد يكلّف محمدًا من المحادثة فيظهر التكليف فيها',
        settingsCard && toSettingsSaved && stripShown && pillOpen, `card=${settingsCard} settings=${toSettingsSaved} strip=${stripShown} pill=${pillOpen}`);
      check('إنشاء مهمة: اسم مكتوب لم يُختر من القائمة يمنع الإرسال بتنبيه، و«المهمة لي أنا» تجعل المدير منجزها',
        unpickedBlocked && sendable && stripShown, `blocked=${unpickedBlocked} sendable=${sendable} forMe=${stripShown}`);

      // محمد: التكليف في قائمته، وأصبح «نسخة» على المحادثة فيقرؤها ورسالة التكليف، ويؤكد الإنشاء.
      const m2 = mohamed2.page;
      await m2.goto(`${UI}/task-orders`);
      const moRow = m2.locator('[data-testid="to-row"]', { hasText: toSubject });
      const moListed = await moRow.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await moRow.click({ timeout: 5000 }).catch(() => undefined);
      await m2.getByTestId('to-confirm').click({ timeout: 15000 }).catch(() => undefined);
      const moCreated = await m2.locator('[data-testid="to-status"][data-status="created"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await m2.goto(`${UI}/mail/inbox`);
      await m2.locator(`button:has-text("${toSubject}")`).first().click({ timeout: 15000 }).catch(() => undefined);
      const moReads = await m2.locator('text=عروض أسعار الموردين').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const moMail = await m2.locator('button:has-text("تكليف بإنشاء مهمة:")').count().catch(() => 0);
      if (!(moListed && moCreated && moReads)) console.log(`    لقطة: ${await shot(mohamed2, 'to-confirm')}`);
      const db1 = await runPython(
        'from apps.task_orders.models import TaskOrder as O; from apps.notifications.models import Notification as N; '
          + 'from apps.correspondence.models import CorrespondenceParticipant as P; '
          + 'from apps.audit.models import AuditLog as L; '
          + 'o = O.objects.get(assignee__username="mohamed", ordered_by__username="manager"); '
          + 'assert o.status == "created" and o.done_at; '
          + 'assert list(o.events.order_by("created_at").values_list("kind", flat=True)) == ["ordered", "created"]; '
          + 'assert o.correspondence.participants.filter(user__username="mohamed", kind="to").exists(); '
          + 'assert P.objects.filter(correspondence=o.source, user__username="mohamed", kind="cc", removed_at__isnull=True).exists(); '
          + 'assert N.objects.filter(user__username="mohamed", kind="task_order_new", ref_id=o.id).exists(); '
          + 'assert N.objects.filter(user__username="manager", kind="task_order_created", ref_id=o.id).exists(); '
          + 'assert L.objects.filter(action="task_order_given").exists() and L.objects.filter(action="task_order_confirmed").exists()',
      ).then(() => true).catch(() => false);
      check('إنشاء مهمة: محمد يجد التكليف ويؤكد «تم إنشاء المهمة»، ويرى المحادثة ورسالة التكليف في واردها (وإشعاران وتدقيق)',
        moListed && moCreated && moReads && moMail > 0 && db1, `listed=${moListed} created=${moCreated} reads=${moReads} mail=${moMail} db=${db1}`);

      // «النقاش» بين خالد ومحمد فقط (وبعد إنشاء المهمة أيضًا): محمد يستفسر، وخالد يرى «بانتظار ردك» في القائمة والصفحة ويرد.
      const moOrder = m2.locator('[data-testid="to-row"]', { hasText: toSubject }).first();
      await m2.goto(`${UI}/task-orders`);
      await moOrder.click({ timeout: 15000 }).catch(() => undefined);
      await m2.fill('#to-comment', 'رقم المهمة على البرنامج 7 — هل أضيف المورد الثالث؟').catch(() => undefined);
      await m2.getByTestId('to-question').check({ timeout: 5000 }).catch(() => undefined);
      await m2.getByTestId('to-comment-send').click({ timeout: 10000 }).catch(() => undefined);
      const askedWaits = await m2.locator('[data-testid="to-question-waiting"][data-who="other"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const mgOrder = mp.locator('[data-testid="to-row"]', { hasText: toSubject }).first();
      await mp.goto(`${UI}/task-orders`);
      const badge = await mgOrder.locator('[data-testid="to-question-badge"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await mgOrder.click({ timeout: 5000 }).catch(() => undefined);
      const waitsForMe = await mp.locator('[data-testid="to-question-waiting"][data-who="me"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const asked = await mp.locator('[data-testid="to-message"][data-kind="question"]:has-text("المورد الثالث")').count().catch(() => 0);
      await mp.fill('#to-comment', 'نعم، أضفه.').catch(() => undefined);
      await mp.getByTestId('to-comment-send').click({ timeout: 10000 }).catch(() => undefined);
      const answered = await mp.locator('[data-testid="to-message"]:has-text("نعم، أضفه.")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const noLongerWaits = (await mp.getByTestId('to-question-waiting').count().catch(() => 1)) === 0;
      await m2.reload();
      const moSeesAnswer = await m2.locator('[data-testid="to-message"]:has-text("نعم، أضفه.")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!(askedWaits && badge && waitsForMe && answered && moSeesAnswer)) console.log(`    لقطة: ${await shot(manager, 'to-discussion')}`);
      const db1b = await runPython(
        'from apps.task_orders.models import TaskOrder as O; from apps.notifications.models import Notification as N; '
          + 'o = O.objects.get(assignee__username="mohamed", ordered_by__username="manager"); '
          + 'q = o.events.get(kind="question"); assert "المورد".encode() not in bytes(q.note_enc); '
          + 'assert N.objects.filter(user__username="manager", kind="task_order_question", ref_id=o.id).exists(); '
          + 'assert N.objects.filter(user__username="mohamed", kind="task_order_comment", ref_id=o.id).exists(); '
          + 'assert not N.objects.filter(kind__in=["task_order_question", "task_order_comment"]).exclude(user__username__in=["manager", "mohamed"]).exists()',
      ).then(() => true).catch(() => false);
      check('النقاش على التكليف: محمد يستفسر بعد الإنشاء، وخالد يرى «بانتظار ردك» ويرد، والرد يصل لمحمد وحده (مختوم)',
        askedWaits && badge && waitsForMe && asked > 0 && answered && noLongerWaits && moSeesAnswer && db1b,
        `asked=${askedWaits} badge=${badge} me=${waitsForMe} q=${asked} answered=${answered} cleared=${noLongerWaits} mo=${moSeesAnswer} db=${db1b}`);

      // ملف في النقاش (2026-12-28): خالد يرفق ملفًا من غير نص، ومحمد ينزّله؛ والملف مختوم وللطرفين بس.
      {
        await mp.setInputFiles('[data-testid="to-file-input"]', { name: 'قائمة الموردين.txt', mimeType: 'text/plain', buffer: Buffer.from('supplier-list-ok') }).catch(() => undefined);
        const picked = await mp.locator('[data-testid="to-files"]:has-text("قائمة الموردين.txt")').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
        await mp.getByTestId('to-comment-send').click({ timeout: 10000 }).catch(() => undefined);
        const sent = await mp.locator('[data-testid="to-message"] [data-testid="to-message-file"]:has-text("قائمة الموردين.txt")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        await m2.reload();
        const chip = m2.locator('[data-testid="to-message"] [data-testid="to-message-file"]:has-text("قائمة الموردين.txt")').first();
        await chip.waitFor({ timeout: 15000 }).catch(() => undefined);
        const [dl] = await Promise.all([m2.waitForEvent('download', { timeout: 20000 }).catch(() => null), chip.click().catch(() => undefined)]);
        let content = '';
        if (dl) {
          const file = path.join(ARTIFACTS, 'task-order-file.txt');
          await dl.saveAs(file);
          const { readFileSync } = await import('node:fs');
          content = readFileSync(file, 'utf8');
        }
        const fileDb = await runPython(
          'from apps.task_orders.models import TaskOrderEvent as E; from apps.correspondence.services import can_download; from apps.accounts.models import User; '
            + 'e = E.objects.filter(order__assignee__username="mohamed", order__ordered_by__username="manager", files__isnull=False).get(); '
            + 'f = e.files.get(); assert "الموردين".encode() not in bytes(f.meta_enc); '
            + 'assert can_download(User.objects.get(username="mohamed"), f) and not can_download(User.objects.get(username="sara"), f)',
        ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
        if (!sent) console.log(`    لقطة: ${await shot(manager, 'to-file')}`);
        check('النقاش على التكليف: خالد يرفق ملفًا من غير نص، ومحمد ينزّله بمحتواه، والملف مختوم ولا ينزّله غير الطرفين',
          picked && sent && content === 'supplier-list-ok' && fileDb, `picked=${picked} sent=${sent} content=${content} db=${fileDb}`);
      }

      // خالد يكلّف سارة على المحادثة نفسها، ولا تؤكد حتى بعد المهلة.
      await mp.goto(sourceUrl);
      await mp.getByTestId('task-order-btn').click({ timeout: 15000 }).catch(() => undefined);
      await mp.locator('[data-testid="to-form"]').waitFor({ timeout: 15000 }).catch(() => undefined);
      await mp.fill('#to-assignee', 'سارة').catch(() => undefined);
      await mp.locator('[role="listbox"] [role="option"]:has-text("سارة القحطاني")').first().click({ timeout: 10000 }).catch(() => undefined);
      // نقل التركيز لخانة الملاحظة يغلق قائمة الاقتراحات المفتوحة فوق زر الإرسال.
      await mp.fill('#to-note', 'أولوية قصوى').catch(() => undefined);
      await mp.getByTestId('to-send').click({ timeout: 10000 }).catch(() => undefined);
      const stripSara = await mp.locator('[data-testid="to-strip"]:has-text("سارة القحطاني")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!stripSara) {
        console.log(`    لقطة: ${await shot(manager, 'to-second-order')}`);
        console.log(`    main: ${(await mp.locator('main').innerText().catch(() => '')).slice(0, 400)}`);
        console.log(`    خطأ النموذج: ${await mp.locator('[data-testid="to-form"] .text-red-600').innerText().catch(() => '')}`);
      }
      await runPython(
        'from datetime import timedelta; from django.utils import timezone; '
          + 'from django.core.management import call_command; from apps.task_orders.models import TaskOrder as O; '
          + 'o = O.objects.get(assignee__username="sara", status="open"); '
          + 'O.objects.filter(id=o.id).update(remind_at=timezone.now() - timedelta(hours=2), '
          + 'escalate_at=timezone.now() - timedelta(minutes=5)); '
          + 'call_command("send_user_reminders")',
      ).catch((e) => console.log(`    تأخير المهلة فشل: ${e.message}`));
      await mp.goto(`${UI}/task-orders`);
      const lateShown = await mp.locator('[data-testid="to-row"]:has-text("سارة القحطاني") [data-testid="to-status"][data-status="late"]')
        .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!lateShown) console.log(`    صفوف القائمة: ${(await mp.locator('[data-testid="to-row"]').allInnerTexts().catch(() => [])).join(' | ').slice(0, 300)}`);
      await mp.locator('[data-testid="to-row"]:has-text("سارة القحطاني")').first().click({ timeout: 5000 }).catch(() => undefined);
      const decidePanel = await mp.locator('[data-testid="to-decide-panel"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await mp.locator('[data-testid="to-decide-panel"] button:has-text("خصم")').click({ timeout: 10000 }).catch(() => undefined);
      await mp.fill('#to-amount', '1').catch(() => undefined);
      await mp.fill('#to-decide-note', 'تأخر بدون عذر').catch(() => undefined);
      await mp.getByTestId('to-decide').click({ timeout: 10000 }).catch(() => undefined);
      const decisionShown = await mp.locator('[data-testid="to-event"][data-kind="decision"]:has-text("خصم يوم")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      check('إنشاء مهمة: ما لم يُؤكد يُعلَّم «لم يتفاعل» بعد المهلة، وصاحب التكليف يقرر «خصم يوم» بملاحظة',
        lateShown && decidePanel && decisionShown, `late=${lateShown} panel=${decidePanel} decision=${decisionShown}`);

      // خالد ينقل التكليف لمحمد: يُغلق «نُقل لموظف آخر» ويُفتح تكليف جديد نضيف لا يرى فيه ما قُرر على سارة.
      await mp.getByTestId('to-reassign-open').click({ timeout: 15000 }).catch(() => undefined);
      await mp.fill('#to-reassign', 'محمد').catch(() => undefined);
      await mp.locator('[role="listbox"] [role="option"]:has-text("محمد الشهري")').first().click({ timeout: 10000 }).catch(() => undefined);
      // إبعاد التركيز عن منتقي الأسماء يغلق قائمته قبل ضغطة الإرسال.
      await mp.locator('h2:has-text("إنشاء مهمة")').first().click({ timeout: 5000 }).catch(() => undefined);
      await mp.getByTestId('to-reassign-send').click({ timeout: 10000 }).catch(() => undefined);
      const moved = await mp.locator('[data-testid="to-detail"]:has-text("محمد الشهري") [data-testid="to-status"][data-status="open"]')
        .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!moved) {
        console.log(`    لقطة: ${await shot(manager, 'to-reassign')}`);
        console.log(`    url: ${mp.url()}`);
        console.log(`    testids: ${(await mp.locator('[data-testid]').evaluateAll((els) => els.map((e) => e.dataset.testid)).catch(() => [])).filter((t) => t.startsWith('to-')).join(',')}`);
        console.log(`    خطأ النقل: ${await mp.locator('text=تعذر النقل').innerText().catch(() => '')}`);
      }
      const newDetailOk = moved && (await mp.locator('[data-testid="to-detail"] [data-testid="to-event"]').count().catch(() => 9)) === 1;
      await m2.goto(`${UI}/task-orders`);
      const openRow = m2.locator('[data-testid="to-row"]:has-text("متابعة موردي الكتب") [data-testid="to-status"][data-status="open"]');
      const openListed = await openRow.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await openRow.locator('xpath=ancestor::*[@data-testid="to-row"][1]').click({ timeout: 5000 }).catch(() => undefined);
      await m2.getByTestId('to-confirm').click({ timeout: 15000 }).catch(() => undefined);
      const reconfirmed = await m2.locator('[data-testid="to-status"][data-status="created"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const db2 = await runPython(
        'from apps.task_orders.models import TaskOrder as O; '
          + 'old = O.objects.get(assignee__username="sara"); '
          + 'assert old.status == "replaced" and old.done_at; '
          + 'assert list(old.events.order_by("created_at").values_list("kind", flat=True)) == ["ordered", "late", "decision", "replaced"]; '
          + 'assert O.objects.filter(assignee__username="mohamed", status="created").count() == 2; '
          + 'new = O.objects.order_by("-created_at").first(); '
          + 'assert new.source_id == old.source_id and list(new.events.values_list("kind", flat=True)) == ["ordered", "created"]',
      ).then(() => true).catch(() => false);
      check('إنشاء مهمة: النقل لموظف آخر يغلق التكليف «نُقل لموظف آخر» ويفتح جديدًا بلا قراراته، ومحمد يؤكده',
        moved && newDetailOk && openListed && reconfirmed && db2, `moved=${moved} detail=${newDetailOk} open=${openListed} confirmed=${reconfirmed} db=${db2}`);
    }

    section('8ط) طلب الاعتماد يتبع المحادثة');
    {
      // أحمد يرسل لخالد ومحمد ونسخة لسارة، ثم يطلب اعتماد خالد ومحمد على رسالته من أسفلها.
      const apSubject = 'تغيير بريد المعهد';
      const apNote = 'لا مانع بعد المناقشة مع الفرع';
      await runPython(
        'import uuid; from apps.accounts.models import User; '
          + 'from apps.correspondence.services import create_correspondence, resolve_sender_membership; '
          + 'U = User.objects.get; a = U(username="ahmed"); '
          + 'create_correspondence(requester=a, to_ids=[str(U(username="manager").id), str(U(username="mohamed").id), str(U(username="sara").id)], '
          + 'cc_ids=[], bcc_ids=[], priority="normal", classification="normal", due_date=None, '
          + 'membership_id=resolve_sender_membership(a).id, client_ref=uuid.uuid4(), '
          + `subject=${JSON.stringify(apSubject)}, body="يرجى اعتماد تغيير اسم البريد.", attachment_ids=[], send=True)`,
      ).catch((e) => console.log(`    إنشاء المحادثة فشل: ${e.message}`));
      const a1 = ahmed.page;
      const mp = manager.page;
      const m2 = mohamed2.page;
      const s1 = sara.page;
      const openMail = async (p, folder) => {
        await p.goto(`${UI}/mail/${folder}`);
        await p.locator(`button:has-text("${apSubject}")`).first().click({ timeout: 15000 }).catch(() => undefined);
      };
      await openMail(a1, 'sent');
      await a1.getByTestId('approval-build').click({ timeout: 15000 }).catch(() => undefined);
      await a1.locator('label:has-text("خالد الدوسري") input[type="checkbox"]').check({ timeout: 10000 }).catch(() => undefined);
      await a1.locator('label:has-text("محمد الشهري") input[type="checkbox"]').check({ timeout: 10000 }).catch(() => undefined);
      await a1.getByRole('button', { name: 'إرسال طلب الاعتماد', exact: true }).click({ timeout: 10000 }).catch(() => undefined);
      const apFiled = await a1.getByTestId('thread-approval').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!apFiled) console.log(`    لقطة: ${await shot(ahmed, 'thread-approval-file')}`);

      // محمد يعتمد بملاحظة، ثم يرد أحمد على المحادثة: الرسالة الأحدث ليست التي عليها الطلب.
      await runPython(
        'from apps.accounts.models import User; from apps.approvals.models import ApprovalRequest as R; '
          + 'from apps.approvals.services import decide; '
          + 'U = User.objects.get; r = R.objects.order_by("-created_at").first(); '
          + `decide(user=U(username="mohamed"), request_id=r.id, decision="approved", note=${JSON.stringify(apNote)})`,
      ).catch((e) => console.log(`    القرار فشل: ${e.message}`));
      await openMail(m2, 'inbox');
      await m2.getByRole('button', { name: 'رد', exact: true }).first().click({ timeout: 15000 }).catch(() => undefined);
      await m2.fill('[aria-label="نص الرد"]', 'تمت المناقشة مع الفرع').catch(() => undefined);
      const noWarnForDecided = (await m2.getByTestId('reply-not-decision').count()) === 0;
      await m2.getByRole('button', { name: 'إرسال الرد', exact: true }).click({ timeout: 10000 }).catch(() => undefined);
      const replied = await m2.locator('text=2 رسائل').first().waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
      if (!replied) console.log(`    لقطة: ${await shot(mohamed2, 'thread-approval-reply')}`);

      // سارة («إلى»، ليست معتمدة) تفتح آخر رسالة: الطلب والملاحظة أعلى المحادثة، وفي «وصلتني» بعنوانه.
      await openMail(s1, 'inbox');
      const saraStrip = await s1.locator(`[data-testid="thread-approval"]:has-text("${apNote}")`).waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const saraWaiting = await s1.locator('[data-testid="thread-approval-waiting"]:has-text("خالد الدوسري")').count().catch(() => 0);
      if (!saraStrip) console.log(`    لقطة: ${await shot(sara, 'thread-approval-sara')}`);
      await s1.goto(`${UI}/approvals`);
      await s1.locator('button:has-text("وصلتني")').first().click({ timeout: 10000 }).catch(() => undefined);
      const saraListed = await s1.locator(`a[href^="/approvals/"]:has-text("${apSubject}")`).first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);

      // خالد قراره مطلوب: الشريط يقول ذلك، والرد بالبريد ينبّهه أنه ليس اعتمادًا ويفتح الطلب.
      await openMail(mp, 'inbox');
      const managerStrip = await mp.locator('[data-testid="thread-approval-open"]:has-text("بانتظار قرارك")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await mp.getByRole('button', { name: 'رد', exact: true }).first().click({ timeout: 15000 }).catch(() => undefined);
      const warned = await mp.getByTestId('reply-not-decision').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      await mp.locator('[data-testid="reply-not-decision"] a').click({ timeout: 10000 }).catch(() => undefined);
      const toRequest = await mp.waitForURL(/\/approvals\/[0-9a-f-]{36}$/, { timeout: 15000 }).then(() => true).catch(() => false);
      if (!managerStrip || !warned) console.log(`    لقطة: ${await shot(manager, 'thread-approval-manager')}`);
      check('طلب الاعتماد على رسالة يظهر أعلى المحادثة بعد الرد عليها، بمن قرر ومن يُنتظر وآخر ملاحظة، وفي «وصلتني» بعنوانه لكل من وصلته',
        apFiled && replied && saraStrip && saraWaiting > 0 && saraListed,
        `filed=${apFiled} replied=${replied} strip=${saraStrip} waiting=${saraWaiting} listed=${saraListed}`);
      check('من قراره مطلوب: الشريط ينبّهه، والرد بالبريد يوضح أنه ليس اعتمادًا ويفتح الطلب، ومن قرر لا يُنبَّه',
        managerStrip && warned && toRequest && noWarnForDecided,
        `strip=${managerStrip} warned=${warned} opens=${toRequest} decidedQuiet=${noWarnForDecided}`);

      // أحمد يرد ويضيف نورة ويختار أن ترى الرسائل السابقة: تفتح المحادثة كلها وطلب الاعتماد عليها.
      await openMail(a1, 'sent');
      await a1.getByRole('button', { name: 'رد', exact: true }).first().click({ timeout: 15000 }).catch(() => undefined);
      const histBefore = await a1.getByTestId('reply-history').count();
      await a1.fill('#reply-cc', 'نورة').catch(() => undefined);
      await a1.locator('[role="listbox"] [role="option"]:has-text("نورة الحربي")').first().click({ timeout: 10000 }).catch(() => undefined);
      await a1.fill('[aria-label="نص الرد"]', 'أضفت نورة للمتابعة').catch(() => undefined);
      const histBox = a1.locator('[data-testid="reply-history"] label', { hasText: 'نورة الحربي' });
      const histText = await histBox.innerText({ timeout: 10000 }).catch(() => '');
      const histOff = !(await histBox.locator('input').isChecked().catch(() => true));
      await histBox.locator('input').check({ timeout: 5000 }).catch(() => undefined);
      await a1.getByRole('button', { name: 'إرسال الرد', exact: true }).click({ timeout: 10000 }).catch(() => undefined);
      await a1.locator('text=3 رسائل').first().waitFor({ timeout: 20000 }).catch(() => undefined);
      const n1 = archivist.page;
      await openMail(n1, 'inbox');
      const noraAll = await n1.locator('text=3 رسائل').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const noraRequest = await n1.getByTestId('thread-approval').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!noraAll || !histText) console.log(`    لقطة: ${await shot(ahmed, 'reply-history')} ${await shot(archivist, 'reply-history-nora')}`);
      check('الرد: من يُضاف لا يرى ما سبق إلا باختيار المرسل، وعندها يرى المحادثة كلها وطلب الاعتماد عليها',
        histBefore === 0 && histOff && histText.includes('رسالتان') && noraAll && noraRequest,
        `before=${histBefore} offByDefault=${histOff} label=${histText.trim()} all=${noraAll} request=${noraRequest}`);
    }

    section('8ي) تقرير دورة الطلبات');
    {
      // مدير الفرع: الرابط المباشر يعود بالبريد (قسم الإدارة)، والخادم يرفض أصلًا.
      await manager.page.goto(`${UI}/reports/request-cycle`);
      const bouncedCycle = await manager.page.waitForURL(/\/mail\/inbox/, { timeout: 15000 }).then(() => true).catch(() => false);

      // المسؤول: بطاقة التقرير في صفحة التقارير.
      await admin.page.goto(`${UI}/reports`);
      const cycleCard = await admin.page.locator('a[href="/reports/request-cycle"]').waitFor({ timeout: 15000 })
        .then(() => true).catch(() => false);

      // فتح التقرير واختيار نوع «طلب صرف»: كل سطر يسمي من نفّذ كل خطوة.
      // نعيد التحميل أولًا حتى تُحسب «إلى» بتاريخ اليوم — الجولة قد تعبر منتصف
      // الليل فتبقى الصفحة على الأمس وتخفي طلبات تم إنشاؤها بعده.
      await admin.page.goto(`${UI}/reports/request-cycle`);
      await admin.page.reload();
      await admin.page.selectOption('#c-type', { label: 'طلب صرف' }).catch(() => undefined);
      await admin.page.getByRole('button', { name: 'عرض', exact: true }).click({ timeout: 10000 }).catch(() => undefined);
      const firstCell = admin.page.locator('td:has-text("أحمد العتيبي")').first();
      const tableShown = await firstCell.waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
      const cycleText = await admin.page.locator('table').last().innerText().catch(() => '');
      const stepsOk = cycleText.includes('خالد الدوسري') && cycleText.includes('مدير النظام') && cycleText.includes('اعتمد');
      const execOk = cycleText.includes('محمد الشهري') && cycleText.includes('تم التنفيذ');
      const auditOk = cycleText.includes('خالد الدوسري') && (cycleText.includes('سليم') || cycleText.includes('تدقيق تلقائي'));
      const tilesOk = await admin.page.locator('text=إجمالي الطلبات').first().isVisible().catch(() => false);

      // توسيع السطر: سجل الأحداث بأسماء الفاعلين.
      await firstCell.click({ timeout: 10000 }).catch(() => undefined);
      const timelineShown = await admin.page.locator('text=سجل الأحداث').first().waitFor({ timeout: 10000 })
        .then(() => true).catch(() => false);

      // «التدقيق التلقائي» حالة مستقلة + «إعادة فتح التدقيق» من التقرير نفسه:
      // نقلب الطلب المنفَّذ إلى مغلق-تلقائيًا (كما يفعل expire_audits) فتفلتره بطاقته
      // ببشارته وتصفر «تم التدقيق — سليم»، ثم المدير يعيد فتحه من زر في السطر
      // فيعود «لم يدقق» — دون أن يكون قارئًا للطلب أصلًا.
      const toAuto = await runPython(
        'from django.utils import timezone; ' +
        'from apps.approvals.models import ApprovalRequest as R; ' +
        `r = R.objects.get(id=${JSON.stringify(followId)}); ` +
        'assert r.status == "completed" and r.auditor_id is not None; ' +
        'r.audit_state = "passed"; r.audit_auto = True; r.audited_at = timezone.now(); r.audit_due_at = None; ' +
        'r.save(update_fields=["audit_state", "audit_auto", "audited_at", "audit_due_at"]); print("ok")',
      ).then(() => true).catch(() => false);
      await admin.page.reload();
      await admin.page.selectOption('#c-type', { label: 'طلب صرف' }).catch(() => undefined);
      await admin.page.getByRole('button', { name: 'عرض', exact: true }).click({ timeout: 10000 }).catch(() => undefined);
      await admin.page.locator('td:has-text("أحمد العتيبي")').first().waitFor({ timeout: 20000 }).catch(() => undefined);
      const digits = (t) => parseInt(t.replace(/[^\d]/g, ''), 10);
      const totalBefore = await admin.page.getByTestId('cycle-tile-total').innerText().then(digits).catch(() => null);
      // (1) بطاقة «تدقيق تلقائي» تفلتر ببشارته و«تم التدقيق — سليم» = 0 (فصل الحالتين)
      const autoTileCount = await admin.page.getByTestId('cycle-tile-audit-auto').innerText().then(digits).catch(() => null);
      await admin.page.getByTestId('cycle-tile-audit-auto').click();
      await admin.page.getByTestId('cycle-quickfilter').waitFor({ timeout: 15000 }).catch(() => undefined);
      const autoRowsOnly = await admin.page.locator('[data-testid^="cycle-row-"]')
        .evaluateAll((rows) => rows.length > 0 && rows.every((r) => (r.lastElementChild?.textContent ?? '').includes('تدقيق تلقائي')))
        .catch(() => false);
      const autoBadges = await admin.page.getByTestId('cycle-auto-badge').count().catch(() => 0);
      const autoRowCount = await admin.page.locator('[data-testid^="cycle-row-"]').count().catch(() => 0);
      const passedZero = await admin.page.getByTestId('cycle-tile-audit-passed').innerText().then(digits).catch(() => null) === 0;
      const totalIsAuto = await admin.page.getByTestId('cycle-tile-total').innerText().then(digits).catch(() => null) === autoTileCount;
      // (2) زر «إعادة فتح التدقيق» في سطر «تلقائي» ← يعود «لم يدقق»
      const reopenBtn = admin.page.getByTestId(`cycle-reopen-${followId}`);
      const reopenShown = await reopenBtn.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await reopenBtn.click({ timeout: 10000 }).catch(() => undefined);
      await admin.page.getByTestId(`cycle-reopen-confirm-${followId}`).locator('button:has-text("نعم")').click({ timeout: 10000 }).catch(() => undefined);
      await admin.page.locator('text=لا طلبات بهذه الفلاتر').first().waitFor({ timeout: 15000 })
        .then(() => true).catch(() => false);
      const autoZero = await admin.page.getByTestId('cycle-tile-audit-auto').innerText().then(digits).catch(() => null) === 0;
      // نمسح فلتر «تلقائي» أولًا ليقرأ «لم يدقق» من ملخص كل الطلبات لا من ملخص المُفلتر
      await admin.page.getByTestId('cycle-quickfilter').locator('button:has-text("مسح")').click({ timeout: 10000 }).catch(() => undefined);
      await admin.page.getByTestId('cycle-quickfilter').waitFor({ timeout: 10000 }).then(() => false).catch(() => true);
      await admin.page.getByTestId('cycle-tile-total').filter({ hasText: String(totalBefore) }).first()
        .waitFor({ timeout: 15000 }).catch(() => undefined); // اكتمل الجلب بلا فلتر
      // يعود «لم يدقق»: بطاقته تفلتره وحده، وقيد الاعتماد لا يظهر فيه
      const pendingBefore = await admin.page.getByTestId('cycle-tile-audit-pending').innerText().then(digits).catch(() => null);
      await admin.page.getByTestId('cycle-tile-audit-pending').click();
      const chipShown = await admin.page.getByTestId('cycle-quickfilter').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const pendingRowsOnly = await admin.page.locator('[data-testid^="cycle-row-"]')
        .evaluateAll((rows) => rows.length > 0 && rows.every((r) => (r.lastElementChild?.textContent ?? '').includes('لم يدقق')))
        .catch(() => false);
      const noPreAuditRows = await admin.page.locator('table').last().innerText()
        .then((t) => !t.includes('صيانة')).catch(() => false); // قيد الاعتماد لا يظهر في فلتر التدقيق
      const totalMatches = await admin.page.getByTestId('cycle-tile-total').innerText().then(digits).catch(() => null) === pendingBefore;
      await admin.page.getByTestId('cycle-quickfilter').locator('button:has-text("مسح")').click({ timeout: 10000 }).catch(() => undefined);
      const cleared = await admin.page.getByTestId('cycle-quickfilter').waitFor({ timeout: 10000 }).then(() => false).catch(() => true);
      const totalBack = await admin.page.getByTestId('cycle-tile-total').innerText().then(digits).catch(() => null) === totalBefore;
      const tilesClickable = toAuto && autoRowsOnly && autoBadges === autoRowCount && autoRowCount >= 1 && passedZero && totalIsAuto
        && reopenShown && autoZero && chipShown && pendingRowsOnly && noPreAuditRows && totalMatches && cleared && totalBack;
      if (!tilesClickable) console.log(`    لقطة: ${await shot(admin, 'cycle-tiles')} — auto=${toAuto} rowsOnly=${autoRowsOnly} badges=${autoBadges}/${autoRowCount} passedZero=${passedZero} totalIsAuto=${totalIsAuto} reopen=${reopenShown} autoZero=${autoZero} chip=${chipShown} pendingRows=${pendingRowsOnly} noPreAudit=${noPreAuditRows} match=${totalMatches} cleared=${cleared} back=${totalBack}`);

      // Excel: ملف xlsx يُنزَّل.
      const [cycleDl] = await Promise.all([
        admin.page.waitForEvent('download', { timeout: 20000 }).catch(() => null),
        admin.page.getByRole('button', { name: 'Excel' }).click({ timeout: 10000 }).catch(() => undefined),
      ]);
      let cycleXlsx = false;
      if (cycleDl) {
        const file = path.join(ARTIFACTS, 'cycle.xlsx');
        await cycleDl.saveAs(file);
        const { readFileSync } = await import('node:fs');
        cycleXlsx = readFileSync(file).subarray(0, 2).toString('latin1') === 'PK';
      }

      // PDF: ملف %PDF يُنزَّل بنفس الفلاتر المعروضة.
      const [pdfDl] = await Promise.all([
        admin.page.waitForEvent('download', { timeout: 20000 }).catch(() => null),
        admin.page.getByRole('button', { name: 'تصدير PDF' }).click({ timeout: 10000 }).catch(() => undefined),
      ]);
      let cyclePdf = false;
      if (pdfDl) {
        const file = path.join(ARTIFACTS, 'cycle.pdf');
        await pdfDl.saveAs(file);
        const { readFileSync } = await import('node:fs');
        cyclePdf = readFileSync(file).subarray(0, 4).toString('latin1') === '%PDF';
      }
      if (!cyclePdf) console.log(`    لقطة: ${await shot(admin, 'cycle-pdf')}`);

      // كل عرض وتصدير يُدقَّقان بعدد الصفوف فقط.
      const cycleAuditDb = await runPython(
        'from apps.audit.models import AuditLog as L; ' +
          'v = L.objects.filter(action="request_cycle_viewed").count(); ' +
          'fmts = set(L.objects.filter(action="request_cycle_exported").values_list("metadata__format", flat=True)); ' +
          'm = L.objects.filter(action="request_cycle_viewed").last().metadata; ' +
          'assert v >= 1 and fmts == {"xlsx", "pdf"} and m.get("rows", 0) >= 1 and "مستلزمات" not in str(m)',
      ).then(() => true).catch(() => false);

      if (!(tableShown && stepsOk)) console.log(`    لقطة: ${await shot(admin, 'cycle-report')} — console: ${admin.page.errors.slice(-3).join(' | ')}`);
      check('تقرير دورة الطلبات: مدير الفرع يُحال للبريد والمسؤول يفتح التقرير من صفحة التقارير',
        bouncedCycle && cycleCard, `bounced=${bouncedCycle} card=${cycleCard}`);
      check('تقرير دورة الطلبات: الجدول يسمي معتمد كل خطوة ومنفّذ الطلب ومدققه بأوقاتهم',
        tableShown && stepsOk && execOk && auditOk && tilesOk,
        `table=${tableShown} steps=${stepsOk} exec=${execOk} audit=${auditOk} tiles=${tilesOk}`);
      check('تقرير دورة الطلبات: «التدقيق التلقائي» حالة مستقلة ببطاقتها ولا يُحتسب «تم التدقيق — سليم»، وزر «إعادة فتح التدقيق» يعيده «لم يدقق» (للمدير المركزي دون قراءة الطلب)',
        tilesClickable, `auto + rowsOnly + badges + passedZero + totalIsAuto + reopen + autoZero + chip + pendingRows + noPreAudit + match + clear + back`);
      check('تقرير دورة الطلبات: توسيع السطر يعرض سجل الأحداث، وتصدير Excel وPDF يعملان، والعرض والتصديران يُدقَّقان',
        timelineShown && cycleXlsx && cyclePdf && cycleAuditDb, `timeline=${timelineShown} xlsx=${cycleXlsx} pdf=${cyclePdf} audit=${cycleAuditDb}`);
    }

    section('8ك) متابعة الفروع — الاجتماع اليومي');
    {
      // المسؤول يفعّل الاجتماع لفرع الرياض بموقعه ويحدد رئيس القسم المالي (أحمد) من الواجهة.
      const ap = admin.page;
      // نافذة تغطي وقت التشغيل أيًا كان — قبل التفعيل: الفرع اللي يتفعّل بعد آخر موعد يبدأ من بكرة.
      await runPython(
        'from apps.branch_meetings.models import MeetingConfig; ' +
          'MeetingConfig.objects.update_or_create(pk=1, defaults={"window_start": 0, "window_end": 1438, "remind_before": 0, "close_grace": 1, "off_days": []})',
      ).catch(() => undefined);
      await ap.goto(`${UI}/branch-meetings`);
      await ap.getByTestId('bm-tabs').getByRole('tab', { name: 'الإعدادات' }).click({ timeout: 15000 }).catch(() => undefined);
      const bmRow = ap.locator('[data-testid="bm-branch-row"][data-branch*="الرياض"]').first();
      await bmRow.waitFor({ timeout: 15000 }).catch(() => undefined);
      await bmRow.locator('input[id^="bm-coords-"]').fill('24.7136, 46.6753').catch(() => undefined);
      await bmRow.getByTestId('bm-enabled').check().catch(() => undefined);
      await bmRow.locator('input[id$="-finance"]').fill('أحمد').catch(() => undefined);
      await bmRow.locator('[role="option"]:has-text("أحمد العتيبي")').first().click({ timeout: 10000 }).catch(() => undefined);
      await ap.locator('h2:has-text("متابعة الفروع")').click().catch(() => undefined);
      await ap.getByTestId('bm-settings-save').click({ timeout: 10000 }).catch(() => undefined);
      const bmSaved = await ap.locator('[data-testid="bm-settings-msg"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!bmSaved) console.log(`    لقطة: ${await shot(admin, 'bm-settings')}`);
      // باقي الرؤساء.
      await runPython(
        'from apps.accounts.models import User; from apps.org.models import Branch; ' +
          'from apps.branch_meetings.models import DepartmentHead; ' +
          'b = Branch.objects.get(code="RYD"); ' +
          'DepartmentHead.objects.update_or_create(branch=b, department="marketing", defaults={"user": User.objects.get(username="sara")}); ' +
          'DepartmentHead.objects.update_or_create(branch=b, department="training", defaults={"user": User.objects.get(username="mohamed")})',
      ).catch(() => undefined);
      const settingsDb = await runPython(
        'from apps.branch_meetings.models import BranchSite, DepartmentHead; ' +
          'from apps.branch_meetings import services as bs; ' +
          's = BranchSite.objects.get(branch__code="RYD"); assert s.enabled and abs(s.latitude - 24.7136) < 1e-6; ' +
          'assert s.enabled_since == bs.local_today(), s.enabled_since; ' +
          'assert DepartmentHead.objects.get(branch__code="RYD", department="finance").user.username == "ahmed"',
      ).then(() => true).catch(() => false);
      check('متابعة الفروع: المسؤول يفعّل الاجتماع اليومي لفرع الرياض بموقعه ويحدد رئيس القسم المالي (والفرع يتحسب من النهارده لأن الموعد لسه مفتوح)',
        bmSaved && settingsDb, `saved=${bmSaved} db=${settingsDb}`);
      // التفعيل والتعيينات لمدير النظام بس (2026-12-26): التنفيذي يشوف الفروع مقفولة.
      {
        const xp = archivist.page;
        await xp.goto(`${UI}/branch-meetings?tab=settings`);
        const locked = await xp.locator('[data-testid="bm-branch-row"]').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        const enabledOff = await xp.locator('[data-testid="bm-branch-row"] [data-testid="bm-enabled"]').first().isDisabled({ timeout: 5000 }).catch(() => false);
        check('متابعة الفروع: تفعيل الفروع وتعيين الرؤساء لمدير النظام بس — التنفيذي يشوفها مقفولة',
          locked && enabledOff, `locked=${locked} disabled=${enabledOff}`);
      }

      // خانات تقارير الأقسام: المسؤول يزود خانة رقمية مشتركة لقسم التدريب (الخانات الافتراضية من محضر 2026-12-22).
      const fieldsCard = ap.getByTestId('bm-fields');
      await fieldsCard.getByRole('button', { name: 'قسم التدريب' }).click({ timeout: 10000 }).catch(() => undefined);
      const defaultsShown = await fieldsCard.locator('[data-testid="bm-shared-field"][data-label="نتائج الاختبارات"]').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      await fieldsCard.locator('#bm-field-label').fill('عدد الزيارات الصفية').catch(() => undefined);
      await fieldsCard.locator('#bm-field-kind').selectOption('number').catch(() => undefined);
      await fieldsCard.getByTestId('bm-field-add').click({ timeout: 10000 }).catch(() => undefined);
      const sharedAdded = await fieldsCard.locator('[data-testid="bm-shared-field"][data-label="عدد الزيارات الصفية"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await fieldsCard.getByRole('button', { name: 'الموارد البشرية' }).click({ timeout: 10000 }).catch(() => undefined);
      const hrDefaults = await fieldsCard.locator('[data-testid="bm-shared-field"][data-label="حالة نطاقات"]').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      if (!sharedAdded) console.log(`    لقطة: ${await shot(admin, 'bm-fields')}`);
      check('متابعة الفروع: خانات التقارير الافتراضية موجودة (التدريب والموارد البشرية)، والمسؤول يزود خانة رقمية مشتركة',
        defaultsShown && sharedAdded && hrDefaults, `defaults=${defaultsShown} added=${sharedAdded} hr=${hrDefaults}`);

      // «القبول والتسجيل» (خانات التسجيل القديمة) و«القسم الإداري» الجديد بخاناته العامة (2026-12-28).
      {
        await fieldsCard.getByRole('button', { name: 'القبول والتسجيل' }).click({ timeout: 10000 }).catch(() => undefined);
        const admissions = await fieldsCard.locator('[data-testid="bm-shared-field"][data-label="أعداد المسجلين من المعهد"]').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
        await fieldsCard.getByRole('button', { name: 'القسم الإداري' }).click({ timeout: 10000 }).catch(() => undefined);
        const general = await fieldsCard.locator('[data-testid="bm-shared-field"][data-label="الصيانة والمرافق"]').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
        const generalNoReg = (await fieldsCard.locator('[data-testid="bm-shared-field"][data-label="أعداد المسجلين من المعهد"]').count().catch(() => 1)) === 0;
        check('متابعة الفروع: خانات التسجيل بقت في «القبول والتسجيل»، و«القسم الإداري» الجديد بخاناته الإدارية العادية',
          admissions && general && generalNoReg, `admissions=${admissions} general=${general} clean=${generalNoReg}`);
      }

      // «برامج التسويق» (2026-12-28): الخمسة الافتراضية، والمسؤول يزود برنامج فيتعمل له خانتين في تقرير التسويق.
      {
        const pc = ap.getByTestId('bm-programs');
        await pc.waitFor({ timeout: 15000 }).catch(() => undefined);
        const defaults = await pc.getByTestId('bm-program-label').count().catch(() => 0);
        await pc.getByTestId('bm-program-add').click({ timeout: 10000 }).catch(() => undefined);
        await pc.getByTestId('bm-program-label').last().fill('الإنجليزي للأطفال').catch(() => undefined);
        await pc.getByTestId('bm-programs-save').click({ timeout: 10000 }).catch(() => undefined);
        const savedMsg = await pc.locator('text=اتحفظت.').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        await fieldsCard.getByRole('button', { name: 'قسم التسويق' }).click({ timeout: 10000 }).catch(() => undefined);
        const progField = await fieldsCard.locator('[data-testid="bm-shared-field"][data-label="الإنجليزي للأطفال — المسجلين"]:has-text("برامج التسويق")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        const progDb = await runPython(
          'from apps.branch_meetings.models import MeetingConfig, ReportField; ' +
            'ps = MeetingConfig.objects.get(pk=1).programs; assert [p["label"] for p in ps][-1] == "الإنجليزي للأطفال" and len(ps) == 6, ps; ' +
            'assert ReportField.objects.filter(program=ps[-1]["key"], active=True, kind="number").count() == 2',
        ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
        if (!savedMsg || !progField) console.log(`    لقطة: ${await shot(admin, 'bm-programs')}`);
        check('متابعة الفروع: «برامج التسويق» فيها الخمسة الافتراضية، والمسؤول يزود برنامج فيظهر له خانتين أرقام في تقرير التسويق من غير زرار إزالة',
          defaults === 5 && savedMsg && progField && progDb, `defaults=${defaults} saved=${savedMsg} field=${progField} db=${progDb}`);
      }

      // مدير الفرع بره الفرع: يبدأ الاجتماع «عن بُعد» بسبب من الويب، والكود يظهر على شاشته.
      const mp = manager.page;
      await mp.goto(`${UI}/home`);
      const railShown = await mp.locator('nav a[href="/branch-meetings"]').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await mp.goto(`${UI}/branch-meetings`);
      const card = mp.locator('[data-testid="bm-card"][data-branch*="الرياض"]').first();
      await card.locator('select').selectOption('visit', { timeout: 15000 }).catch(() => undefined);
      await card.getByTestId('bm-start-remote').click({ timeout: 10000 }).catch(() => undefined);
      await card.locator('[data-testid="bm-status"][data-status="open"]').waitFor({ timeout: 15000 }).catch(() => undefined);
      await card.getByTestId('bm-open').click({ timeout: 15000 }).catch(() => undefined);
      await mp.waitForURL(/\/branch-meetings\/[0-9a-f-]{36}$/, { timeout: 15000 }).catch(() => undefined);
      const bmId = mp.url().split('/').pop() ?? '';
      await mp.waitForFunction(() => /^\d{6}$/.test(document.querySelector('[data-testid="bm-code"]')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => undefined);
      const codeShown = /^\d{6}$/.test(await mp.getByTestId('bm-code').innerText({ timeout: 5000 }).catch(() => ''));
      if (!codeShown) console.log(`    لقطة: ${await shot(manager, 'bm-start')}`);
      check('متابعة الفروع: المدير يبدأ الاجتماع عن بُعد (زيارة) ويظهر له كود الحضور المتغير',
        railShown && /^[0-9a-f-]{36}$/.test(bmId) && codeShown, `rail=${railShown} id=${bmId.slice(0, 8)} code=${codeShown}`);

      // موظفو الفرع غير المحددين لا يرون شيئًا (قرار المستخدم 2026-12-22): لا بطاقة ولا محضر ولا تسجيل حضور.
      const plainHidden = await runPython(
        'from apps.org.models import EmployeeMembership; from apps.branch_meetings import services; ' +
          'from apps.branch_meetings.models import BranchMeeting, DepartmentHead; ' +
          'heads = set(DepartmentHead.objects.filter(branch__code="RYD").values_list("user_id", flat=True)); ' +
          'us = [e.user for e in EmployeeMembership.objects.filter(branch__code="RYD", ended_on__isnull=True, user__is_active=True).select_related("user") if e.user_id not in heads]; ' +
          'plain = [u for u in us if not (services.managed_branch_ids(u) or services.regional_branch_ids(u) or services.can_manage(u) or services.is_executive(u) or services.quality_branch_ids(u) or services.witness_branch_ids(u))]; ' +
          'assert plain, "no plain employee"; assert all(services.today_cards(u) == [] for u in plain); ' +
          `m = BranchMeeting.objects.get(id=${JSON.stringify(bmId)}); ` +
          'assert not any(services.is_member(u, m) or services.headed_departments(u, m.branch) or services.is_witness(u, m.branch) for u in plain)',
      ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
      check('متابعة الفروع: موظف الفرع غير المحدد في إعداداته لا يرى الاجتماع (لا بطاقة ولا محضر ولا حضور)', plainHidden, `hidden=${plainHidden}`);

      // أحمد ومحمد يسجّلان من موبايلاتهما داخل الفرع (كأنه التطبيق: الكود + الموقع)، وسارة غائبة.
      const checkedIn = await runPython(
        'from apps.accounts.models import User; from apps.branch_meetings import services; ' +
          'from apps.branch_meetings.models import BranchMeeting; ' +
          `m = BranchMeeting.objects.get(id=${JSON.stringify(bmId)}); ` +
          'loc = {"latitude": 24.7139, "longitude": 46.6753, "accuracy": 10, "mocked": False}; ' +
          '[services.check_in(User.objects.get(username=u), m, code=services.current_code(m)[0], mode="in_branch", location=loc, from_app=True) for u in ("ahmed", "mohamed")]',
      ).then(() => true).catch(() => false);
      // محمد يملأ تقرير التدريب من الخانات، ويزود خانة خاصة بفرعه، ويؤكد؛ وأحمد يؤكد من الويب.
      const op = mohamed2.page;
      await op.goto(`${UI}/branch-meetings/${bmId}`);
      const tItem = op.locator('[data-testid="bm-item"][data-dept="training"]');
      await tItem.locator('[data-label="نتائج الاختبارات"]').fill('اختبار الدفعة الثانية', { timeout: 15000 }).catch(() => undefined);
      await tItem.locator('select[data-label="هل تمت الاختبارات؟"]').selectOption('yes').catch(() => undefined);
      await tItem.locator('[data-label="عدد الزيارات الصفية"]').fill('٢').catch(() => undefined);
      await tItem.locator('[data-label="المعوقات"]').fill('قاعة التدريب تحت الصيانة').catch(() => undefined);
      await tItem.getByTestId('bm-item-save-training').click({ timeout: 10000 }).catch(() => undefined);
      await op.waitForFunction(() => document.querySelector('[data-testid="bm-item-save-training"]')?.hasAttribute('disabled'), null, { timeout: 10000 }).catch(() => undefined);
      await tItem.getByTestId('bm-newfield-open-training').click({ timeout: 10000 }).catch(() => undefined);
      await tItem.locator('#bm-newfield-training').fill('زيارات أولياء الأمور').catch(() => undefined);
      await tItem.locator('#bm-newfield-attach-training').selectOption('optional').catch(() => undefined);
      await tItem.getByTestId('bm-newfield-add-training').click({ timeout: 10000 }).catch(() => undefined);
      const branchField = await tItem.locator('[data-label="زيارات أولياء الأمور"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const itemDb = await runPython(
        'from apps.branch_meetings import services; from apps.branch_meetings.models import MeetingItem, ReportField; ' +
          `i = MeetingItem.objects.get(meeting_id=${JSON.stringify(bmId)}, department="training"); ` +
          'v = {x["label"]: x["value"] for x in services.item_values(i)}; ' +
          'assert v["نتائج الاختبارات"] == "اختبار الدفعة الثانية" and v["هل تمت الاختبارات؟"] == "yes" and v["عدد الزيارات الصفية"] == "2", v; ' +
          'f = ReportField.objects.get(label="زيارات أولياء الأمور"); assert f.branch.code == "RYD" and f.created_by.username == "mohamed"',
      ).then(() => true).catch(() => false);
      if (!itemDb || !branchField) console.log(`    لقطة: ${await shot(mohamed2, 'bm-item')}`);
      check('متابعة الفروع: رئيس التدريب يملأ تقريره من الخانات (نص ونعم/لا ورقم بأرقام عربية) ويزود خانة خاصة بفرعه',
        itemDb && branchField, `db=${itemDb} branchField=${branchField}`);

      // «إرفاق ملف» في الخانة (2026-12-29): الخانة الجديدة «ملف اختياري»، محمد يرفع كشف ويحفظ، والمدير ينزّله.
      {
        await tItem.locator('[data-testid="bm-box-file-input"][data-box="زيارات أولياء الأمور"]')
          .setInputFiles({ name: 'كشف الزيارات.txt', mimeType: 'text/plain', buffer: Buffer.from('visits-sheet-ok') }, { timeout: 10000 }).catch(() => undefined);
        const picked = await tItem.locator('[data-testid="bm-box-files"][data-box="زيارات أولياء الأمور"] [data-testid="bm-box-file"]:has-text("كشف الزيارات.txt")')
          .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        await tItem.getByTestId('bm-item-save-training').click({ timeout: 10000 }).catch(() => undefined);
        await op.waitForFunction(() => document.querySelector('[data-testid="bm-item-save-training"]')?.hasAttribute('disabled'), null, { timeout: 10000 }).catch(() => undefined);
        await mp.goto(`${UI}/branch-meetings/${bmId}`);
        const chip = mp.locator('[data-testid="bm-item"][data-dept="training"] [data-testid="bm-box-file"]:has-text("كشف الزيارات.txt")').first();
        await chip.waitFor({ timeout: 15000 }).catch(() => undefined);
        const [dl] = await Promise.all([mp.waitForEvent('download', { timeout: 20000 }).catch(() => null), chip.click().catch(() => undefined)]);
        let content = '';
        if (dl) {
          const file = path.join(ARTIFACTS, 'box-file.txt');
          await dl.saveAs(file);
          const { readFileSync } = await import('node:fs');
          content = readFileSync(file, 'utf8');
        }
        const fileDb = await runPython(
          'from apps.branch_meetings.models import MeetingItemFile, ReportField; from apps.correspondence.services import can_download; from apps.accounts.models import User; ' +
            `r = MeetingItemFile.objects.get(item__meeting_id=${JSON.stringify(bmId)}, item__department="training"); ` +
            'assert ReportField.objects.get(label="زيارات أولياء الأمور").attach == "optional" and str(r.field_id) == str(ReportField.objects.get(label="زيارات أولياء الأمور").id); ' +
            'assert "الزيارات".encode() not in bytes(r.file.meta_enc); ' +
            'from apps.branch_meetings.models import MeetingMember; ' +
            'assert can_download(User.objects.get(username="manager"), r.file); ' +
            'out = User.objects.exclude(id__in=MeetingMember.objects.filter(meeting_id=r.item.meeting_id).values("user_id")).exclude(id=r.file.uploader_id).first(); ' +
            'assert out is not None and not can_download(out, r.file)',
        ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
        if (!picked || content !== 'visits-sheet-ok') console.log(`    لقطة: ${await shot(mohamed2, 'bm-box-file')}`);
        check('متابعة الفروع: خانة «ملف اختياري» — رئيس التدريب يرفع كشف ويحفظ، والمدير ينزّله بمحتواه، والملف مختوم',
          picked && content === 'visits-sheet-ok' && fileDb, `picked=${picked} content=${content} db=${fileDb}`);
      }

      // «مفيش جديد» (2026-12-29): محمد يعلّم «شكاوى الطلاب وحلولها» بسبب وملاحظة بدل ما يكتب، ويحفظ.
      {
        const box = 'شكاوى الطلاب وحلولها';
        await op.reload();
        const t2 = op.locator('[data-testid="bm-item"][data-dept="training"]');
        await t2.locator(`[data-testid="bm-none-toggle"][data-box="${box}"]`).click({ timeout: 15000 }).catch(() => undefined);
        const editor = t2.locator(`[data-testid="bm-none-editor"][data-box="${box}"]`);
        await editor.locator('select').selectOption('done_before', { timeout: 10000 }).catch(() => undefined);
        await editor.locator('input').fill('اتحلّت امبارح').catch(() => undefined);
        await t2.getByTestId('bm-item-save-training').click({ timeout: 10000 }).catch(() => undefined);
        await op.waitForFunction(() => document.querySelector('[data-testid="bm-item-save-training"]')?.hasAttribute('disabled'), null, { timeout: 10000 }).catch(() => undefined);
        await op.reload();
        const kept = await op.locator(`[data-testid="bm-item"][data-dept="training"] [data-testid="bm-none-toggle"][data-box="${box}"][aria-pressed="true"]`)
          .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        const noneDb = await runPython(
          'from apps.branch_meetings import services; from apps.branch_meetings.models import MeetingItem; ' +
            `i = MeetingItem.objects.get(meeting_id=${JSON.stringify(bmId)}, department="training"); ` +
            `v = {x["label"]: x for x in services.item_values(i)}[${JSON.stringify(box)}]; ` +
            'assert v.get("none") == "done_before" and v.get("none_note") == "اتحلّت امبارح" and v["value"] == "", v; ' +
            'assert "امبارح".encode() not in bytes(i.body_enc); ' +
            'v2 = {x["label"]: x for x in services.item_values(i)}; assert v2["نتائج الاختبارات"]["value"] == "اختبار الدفعة الثانية"',
        ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
        if (!kept) console.log(`    لقطة: ${await shot(mohamed2, 'bm-none')}`);
        check('متابعة الفروع: «مفيش جديد» — رئيس التدريب يعلّم خانة بسبب «تم إنجازه قبل كده» وملاحظة بدل ما يكتب، والباقي زي ما هو (مختوم)',
          kept && noneDb, `kept=${kept} db=${noneDb}`);
      }
      await op.getByTestId('bm-confirm').click({ timeout: 15000 }).catch(() => undefined);
      const mohamedConfirmed = await mohamed2.page.locator('text=أكدت حضورك والمحضر').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await ahmed.page.goto(`${UI}/branch-meetings/${bmId}`);
      await ahmed.page.getByTestId('bm-confirm').click({ timeout: 15000 }).catch(() => undefined);
      const ahmedConfirmed = await ahmed.page.locator('text=أكدت حضورك والمحضر').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      check('متابعة الفروع: رئيسا القسمين يسجّلان من داخل الفرع، ومحمد يكتب بند التدريب، والاثنان يؤكدان المحضر',
        checkedIn && mohamedConfirmed && ahmedConfirmed, `checkIn=${checkedIn} mohamed=${mohamedConfirmed} ahmed=${ahmedConfirmed}`);

      // المدير يعتمد تقرير التدريب بتوجيه، ثم يكتب القرارات ويقفل ← «ناقص» (سارة غائبة بلا إجازة)، والإثبات اثنان.
      await mp.goto(`${UI}/branch-meetings/${bmId}`);
      const mItem = mp.locator('[data-testid="bm-item"][data-dept="training"]');
      await mItem.locator('#bm-review-training').fill('تابعوا الصيانة مع الإدارة', { timeout: 15000 }).catch(() => undefined);
      await mItem.getByTestId('bm-approve-training').click({ timeout: 10000 }).catch(() => undefined);
      const approved = await mItem.locator('[data-testid="bm-approved"]:has-text("تابعوا الصيانة")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const approvedDb = await runPython(
        'from apps.branch_meetings.models import MeetingItem; ' +
          `i = MeetingItem.objects.get(meeting_id=${JSON.stringify(bmId)}, department="training"); ` +
          'assert i.approved_at and i.approved_by_id == i.meeting.manager_id; ' +
          'assert "الصيانة".encode() not in bytes(i.review_enc)',
      ).then(() => true).catch(() => false);
      if (!approved) console.log(`    لقطة: ${await shot(manager, 'bm-approve')}`);
      check('متابعة الفروع: مدير الفرع يعتمد تقرير التدريب بتوجيه مختوم', approved && approvedDb, `ui=${approved} db=${approvedDb}`);

      // التوصيات: المدير يكتب اثنتين (تدريب + عامة) ويعلّم الأولى «تمت» — والثانية تفضل مفتوحة.
      const acts = mp.getByTestId('bm-actions');
      await acts.locator('#bm-action-text').fill('تجهيز القاعة الثانية للتدريب', { timeout: 15000 }).catch(() => undefined);
      await acts.locator('#bm-action-dept').selectOption('training').catch(() => undefined);
      await acts.getByTestId('bm-action-add').click({ timeout: 10000 }).catch(() => undefined);
      await acts.locator('[data-testid="bm-action"]:has-text("تجهيز القاعة")').waitFor({ timeout: 15000 }).catch(() => undefined);
      await acts.locator('#bm-action-text').fill('مراجعة عقود الطلاب الجدد').catch(() => undefined);
      await acts.locator('#bm-action-dept').selectOption('').catch(() => undefined);
      await acts.getByTestId('bm-action-add').click({ timeout: 10000 }).catch(() => undefined);
      await acts.locator('[data-testid="bm-action"]:has-text("مراجعة عقود")').waitFor({ timeout: 15000 }).catch(() => undefined);
      await acts.locator('[data-testid="bm-action"]:has-text("تجهيز القاعة")').getByTestId('bm-action-done').click({ timeout: 10000 }).catch(() => undefined);
      const actDone = await acts.locator('[data-testid="bm-action"][data-status="done"]:has-text("تجهيز القاعة")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const actOpen = await acts.locator('[data-testid="bm-action"][data-status="open"]:has-text("مراجعة عقود")').count().catch(() => 0);
      const actsDb = await runPython(
        'from apps.branch_meetings.models import MeetingAction; ' +
          `rows = list(MeetingAction.objects.filter(meeting_id=${JSON.stringify(bmId)})); ` +
          'assert sorted(a.status for a in rows) == ["done", "open"], rows; assert all("القاعة".encode() not in bytes(a.body_enc) for a in rows)',
      ).then(() => true).catch(() => false);
      if (!actDone) console.log(`    لقطة: ${await shot(manager, 'bm-actions')}`);
      check('متابعة الفروع: المدير يكتب توصيتين في المحضر ويعلّم واحدة «تمت» (مختومة)', actDone && actOpen === 1 && actsDb,
        `done=${actDone} open=${actOpen} db=${actsDb}`);

      // «إنشاء مهمة» من التوصية المفتوحة: تكليف عادي لأحمد، يظهر حاله على التوصية، وأحمد يفتح منه المحضر.
      const openAct = acts.locator('[data-testid="bm-action"]:has-text("مراجعة عقود")');
      await openAct.getByTestId('bm-action-order-open').click({ timeout: 10000 }).catch(() => undefined);
      await openAct.locator('input[id^="bm-order-"]:not([id^="bm-order-note-"])').fill('أحمد').catch(() => undefined);
      await mp.locator('[role="option"]:has-text("أحمد العتيبي")').first().click({ timeout: 10000 }).catch(() => undefined);
      await openAct.locator('input[id^="bm-order-note-"]').fill('قبل نهاية الأسبوع').catch(() => undefined);
      await openAct.getByTestId('bm-action-order-send').click({ timeout: 10000 }).catch(() => undefined);
      const orderShown = await openAct.locator('[data-testid="bm-action-order"][data-status="open"]:has-text("أحمد")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const orderHref = await openAct.locator('[data-testid="bm-action-order"] a').getAttribute('href', { timeout: 10000 }).catch(() => '');
      const orderId = (orderHref ?? '').split('/').pop() ?? '';
      const orderDb = await runPython(
        'from apps.task_orders.models import TaskOrder; ' +
          `o = TaskOrder.objects.get(id=${JSON.stringify(orderId)}); ` +
          `assert o.assignee.username == "ahmed" and o.source_id is None and str(o.meeting_action.meeting_id) == ${JSON.stringify(bmId)}`,
      ).then(() => true).catch(() => false);
      await ahmed.page.goto(`${UI}/task-orders/${orderId}`);
      const toMeeting = await ahmed.page.getByTestId('to-source').getAttribute('href', { timeout: 15000 }).catch(() => '');
      if (!orderShown) console.log(`    لقطة: ${await shot(manager, 'bm-order')}`);
      check('متابعة الفروع: المدير ينشئ مهمة من التوصية لأحمد (تكليف «إنشاء مهمة» عادي)، وأحمد يفتح منه محضر الاجتماع',
        orderShown && orderDb && toMeeting === `/branch-meetings/${bmId}`, `shown=${orderShown} db=${orderDb} order=${orderId.slice(0, 8)} link=${toMeeting}`);
      // من غير «حفظ القرارات» (2026-12-28): القفل نفسه يحفظ القرارات المكتوبة الأول، وما تضيعش.
      await mp.fill('#bm-decisions', 'نقل التدريب للقاعة الثانية لحين الصيانة').catch(() => undefined);
      await mp.getByTestId('bm-close').click({ timeout: 10000 }).catch(() => undefined);
      const partial = await mp.locator('h2 + [data-testid="bm-status"][data-status="partial"], [data-testid="bm-meeting"] [data-testid="bm-status"][data-status="partial"]')
        .first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const absentText = await mp.locator('text=غاب بدون إجازة').first().innerText({ timeout: 10000 }).catch(() => '');
      const proofsText = await mp.getByTestId('bm-proofs').innerText({ timeout: 5000 }).catch(() => '');
      if (!partial) console.log(`    لقطة: ${await shot(manager, 'bm-close')}`);
      check('متابعة الفروع: المدير يكتب القرارات ويقفل المحضر علطول (القفل بيحفظها)، فيحدد النظام «ناقص» لغياب سارة بلا إجازة',
        partial && absentText.includes('سارة') && proofsText.includes('2'), `partial=${partial} absent=${absentText.slice(0, 40)} proofs=${proofsText.slice(0, 30)}`);

      // المدير التنفيذي: مشارك من البداية — يقرأ المحضر، والتقرير الشهري يعدّه.
      const xp = archivist.page;
      await xp.goto(`${UI}/branch-meetings/${bmId}`);
      const execReads = await xp.locator('[data-testid="bm-item"][data-dept="training"]:has-text("اختبار الدفعة الثانية"):has([data-testid="bm-approved"])').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const execDecisions = await xp.getByTestId('bm-decisions-text').innerText({ timeout: 10000 }).catch(() => '');
      await xp.goto(`${UI}/branch-meetings`);
      await xp.getByTestId('bm-tabs').getByRole('tab', { name: 'تقرير الشهر' }).click({ timeout: 15000 }).catch(() => undefined);
      const reportRow = await xp.locator('[data-testid="bm-report-row"]:has-text("الرياض")').first().innerText({ timeout: 15000 }).catch(() => '');
      const bmDb = await runPython(
        'from apps.branch_meetings.models import BranchMeeting, MeetingItem; from apps.notifications.models import Notification as N; ' +
          'from apps.audit.models import AuditLog; ' +
          `m = BranchMeeting.objects.get(id=${JSON.stringify(bmId)}); ` +
          'assert m.status == "partial" and m.proofs == 2 and m.mode == "remote" and m.remote_reason == "visit"; ' +
          'from apps.accounts.models import User; assert m.absent_ids == [str(User.objects.get(username="sara").id)]; ' +
          'i = MeetingItem.objects.get(meeting=m, department="training"); assert "اختبار".encode() not in bytes(i.body_enc); ' +
          'assert set(N.objects.filter(ref_id=m.id, kind="branch_meeting_started").values_list("user__username", flat=True)) == {"ahmed", "sara", "mohamed"}; ' +
          'assert all("اختبار" not in n.title_generic and "القاعة" not in n.title_generic for n in N.objects.filter(ref_id=m.id)); ' +
          'assert not any("24.71" in str(x) for x in AuditLog.objects.filter(target_id=m.id).values_list("metadata", flat=True))',
      ).then(() => true).catch(() => false);
      if (!execReads) console.log(`    لقطة: ${await shot(archivist, 'bm-exec')}`);
      check('متابعة الفروع: المدير التنفيذي يقرأ المحضر والقرارات، والتقرير الشهري يعدّ «ناقص»، والمحتوى مختوم والإشعارات بلا محتوى ولا موقع في السجل',
        execReads && execDecisions.includes('الثانية لحين الصيانة') && /الرياض/.test(reportRow) && reportRow.includes('100%') && bmDb,
        `reads=${execReads} decisions=${execDecisions.slice(0, 20)} report=${reportRow.replace(/\s+/g, ' ').slice(0, 60)} db=${bmDb}`);

      // «تقرير الشهر المفصّل» (2026-12-28): التوصيات وحالها، وتقارير الأقسام، والتسويق حسب البرنامج قدام المستهدف.
      // أرقام التسويق تُكتب هنا مباشرة (سارة رئيسة التسويق غابت عن الاجتماع).
      await runPython(
        'from apps import vault; from apps.accounts.models import User; ' +
          'from apps.branch_meetings.models import BranchMeeting, MeetingItem, ReportField; ' +
          `m = BranchMeeting.objects.get(id=${JSON.stringify(bmId)}); ` +
          'f = lambda metric: ReportField.objects.get(program="diplomas", metric=metric, active=True); ' +
          'i = MeetingItem(meeting=m, department="marketing", author=User.objects.get(username="sara")); ' +
          'i.body_enc = vault.seal_json({"values": [{"field_id": str(f(k).id), "label": f(k).label, "kind": "number", "value": v} for k, v in (("inquiries", "10"), ("registered", "4"))]}, purpose="branch-meeting-item", owner=i.id); ' +
          'i.save()',
      ).catch((e) => console.log(`    ${String(e).slice(0, 300)}`));
      {
        await mp.goto(`${UI}/branch-meetings?tab=report`);
        await mp.locator('[data-testid="bm-report-row"]:has-text("الرياض")').first().getByTestId('bm-report-open').click({ timeout: 15000 }).catch(() => undefined);
        await mp.getByTestId('bm-report-detail').click({ timeout: 15000 }).catch(() => undefined);
        await mp.waitForURL(/\/branch-meetings\/month\/[0-9a-f-]{36}/, { timeout: 15000 }).catch(() => undefined);
        const branchId = (mp.url().split('/month/')[1] ?? '').split('?')[0];
        await mp.getByTestId('bm-month-title').waitFor({ timeout: 15000 }).catch(() => undefined);
        await mp.locator('[data-testid="bm-month-rate"]:has-text("50%")').waitFor({ timeout: 10000 }).catch(() => undefined);
        const rate = await mp.getByTestId('bm-month-rate').innerText({ timeout: 10000 }).catch(() => '');
        await mp.getByTestId('bm-month-actions').getByRole('button', { name: /^الكل/ }).click({ timeout: 10000 }).catch(() => undefined);
        const doneState = await mp.locator('[data-testid="bm-month-action"][data-status="done"]:has-text("تجهيز القاعة") [data-testid="bm-month-action-state"]').innerText({ timeout: 10000 }).catch(() => '');
        const openState = await mp.locator('[data-testid="bm-month-action"][data-status="open"]:has-text("مراجعة عقود")').innerText({ timeout: 10000 }).catch(() => '');
        const reg = await mp.locator('[data-testid="bm-program"][data-program="diplomas"] [data-testid="bm-program-registered"]').innerText({ timeout: 10000 }).catch(() => '');
        await mp.getByTestId('bm-targets-edit').click({ timeout: 10000 }).catch(() => undefined);
        await mp.locator('[data-testid="bm-target-input"][data-program="diplomas"]').fill('8').catch(() => undefined);
        await mp.getByTestId('bm-targets-save').click({ timeout: 10000 }).catch(() => undefined);
        const ach = await mp.locator('[data-testid="bm-program"][data-program="diplomas"] [data-testid="bm-program-achievement"]').innerText({ timeout: 15000 }).catch(() => '');
        const trainingDept = await mp.locator('[data-testid="bm-month-dept"][data-dept="training"]').innerText({ timeout: 10000 }).catch(() => '');
        if (!ach.includes('50%')) console.log(`    لقطة: ${await shot(manager, 'bm-month-detail')}`);
        check('تقرير الشهر المفصّل: المدير يفتحه من تقرير الشهر، فيه التوصية اللي تمت (في نفس اليوم) والمفتوحة بأيامها ومهمتها، وتقرير التدريب، ويحدد مستهدف الدبلومات فتطلع النسبة',
          rate.includes('50%') && doneState.includes('تمت') && openState.includes('مفتوحة من') && openState.includes('أحمد') && reg.trim() === '4' && ach.includes('50%') && trainingDept.includes('اختبار الدفعة الثانية'),
          `rate=${rate} done=${doneState} open=${openState.replace(/\s+/g, ' ').slice(0, 80)} reg=${reg} ach=${ach} dept=${trainingDept.length}`);
        // «تقارير الأقسام في الاجتماعات»: كل قسم كتب كام من الاجتماعات المنعقدة، واللي ما كتبش خالص الأول، ومطابق للخادم.
        const covRows = await mp.getByTestId('bm-month-coverage-row').evaluateAll((els) => els.map((e) => [e.getAttribute('data-dept'), Number(e.getAttribute('data-written'))])).catch(() => []);
        const covNone = await mp.getByTestId('bm-month-coverage-none').count().catch(() => -1);
        const covUi = covRows.map(([d, w]) => `${d}:${w}`).join('|');
        const covDb = await runPython(
          'from apps.accounts.models import User; from apps.branch_meetings import month_report; from apps.branch_meetings.models import BranchMeeting; '
            + `m = BranchMeeting.objects.get(id=${JSON.stringify(bmId)}); `
            + 'rep = month_report.detail(User.objects.get(username="manager"), m.branch, m.date); '
            + 'got = "|".join(f"{c[\'department\']}:{c[\'written\']}" for c in rep["coverage"]); '
            + `assert got == ${JSON.stringify(covUi)}, got`,
        ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
        const zerosFirst = covRows.every(([, w], i) => w > 0 || covRows.slice(0, i).every(([, x]) => x === 0));
        const hasZero = covRows.some(([, w]) => w === 0);
        check('تقرير الشهر المفصّل: «تقارير الأقسام في الاجتماعات» — التدريب كتب، واللي ما كتبش ولا تقرير الأول بشارته، ومطابق للخادم',
          covRows.length > 0 && covRows.some(([d, w]) => d === 'training' && w >= 1) && zerosFirst && (covNone === (hasZero ? 1 : 0)) && covDb,
          `ui=${covUi} db=${covDb} none=${covNone}`);

        // رئيس قسم التدريب: قسمه بس — توصية التدريب وتقريره، من غير التسويق ولا القرارات ولا التوصية العامة.
        await op.goto(`${UI}/branch-meetings?tab=today`);
        await op.locator('[data-testid="bm-card"][data-branch*="الرياض"]').getByTestId('bm-month-link').click({ timeout: 15000 }).catch(() => undefined);
        const scopeText = await op.getByTestId('bm-month-scope').innerText({ timeout: 15000 }).catch(() => '');
        await op.getByTestId('bm-month-actions').getByRole('button', { name: /^الكل/ }).click({ timeout: 10000 }).catch(() => undefined);
        const headActions = await op.getByTestId('bm-month-action').allInnerTexts().catch(() => []);
        const headPrograms = await op.getByTestId('bm-month-programs').count().catch(() => 1);
        const headDepts = await op.getByTestId('bm-month-dept').evaluateAll((els) => els.map((e) => e.getAttribute('data-dept'))).catch(() => []);
        check('تقرير الشهر المفصّل: رئيس قسم التدريب يفتحه من بطاقة اليوم ويشوف قسمه بس (توصيته وتقريره، من غير التسويق ولا التوصية العامة)',
          scopeText.includes('قسم التدريب') && headActions.length === 1 && headActions[0].includes('تجهيز القاعة') && headPrograms === 0 && headDepts.join() === 'training',
          `scope=${scopeText} actions=${headActions.length} programs=${headPrograms} depts=${headDepts.join()}`);
        const headCov = await op.getByTestId('bm-month-coverage-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-dept'))).catch(() => []);
        check('تقرير الشهر المفصّل: رئيس التدريب يشوف تغطية قسمه بس', headCov.join() === 'training', `cov=${headCov.join()}`);

        // المدير التنفيذي: مقارنة البرامج بين الفروع في تقرير الشهر.
        await xp.goto(`${UI}/branch-meetings?tab=report`);
        const cmp = await xp.locator('[data-testid="bm-programs-row"]:has-text("الرياض")').first().innerText({ timeout: 15000 }).catch(() => '');
        const tgtDb = await runPython(
          'from apps.branch_meetings.models import ProgramTarget; from apps.audit.models import AuditLog; ' +
            `t = ProgramTarget.objects.get(branch_id=${JSON.stringify(branchId)}); assert b"diplomas" not in bytes(t.targets_enc) and t.set_by.username == "manager"; ` +
            'assert list(AuditLog.objects.filter(action="branch_program_targets").values_list("metadata", flat=True)) == [{"programs": 1}]',
        ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
        check('التسويق حسب البرنامج: المدير التنفيذي يشوف الفروع جنب بعض في تقرير الشهر (4 من 8 = 50%)، والمستهدف مختوم والسجل بالعدد بس',
          /4\s*\/\s*8/.test(cmp) && cmp.includes('50%') && tgtDb, `row=${cmp.replace(/\s+/g, ' ').slice(0, 80)} db=${tgtDb}`);
      }

      // التقرير الشامل الأسبوعي: اليوم يُجعل آخر يوم عمل في الأسبوع (الأيام بعده إجازة) فيقدر المدير يسلّم.
      await runPython(
        'from apps.branch_meetings import services; from apps.branch_meetings.models import MeetingConfig; ' +
          'd = services.local_today(); after = [(d.weekday() + i) % 7 for i in range(1, (4 - d.weekday()) % 7 + 1)]; ' +
          'MeetingConfig.objects.filter(pk=1).update(off_days=after)',
      ).catch(() => undefined);
      await mp.goto(`${UI}/branch-meetings`);
      await mp.getByTestId('bm-tabs').getByRole('tab', { name: 'التقرير الأسبوعي' }).click({ timeout: 15000 }).catch(() => undefined);
      // من السبت للأربع التبويب بيفتح على الأسبوع اللي فات؛ من الخميس على الحالي.
      const wOpenDay = new Date().getDay();
      const wRange0 = await mp.getByTestId('bm-weekly-range').innerText({ timeout: 15000 }).catch(() => '');
      const wBackBtn = await mp.getByRole('button', { name: 'الأسبوع الحالي' }).count();
      check('متابعة الفروع: «التقرير الأسبوعي» يفتح على الأسبوع اللي فات من السبت للأربع، وعلى الحالي الخميس والجمعة',
        (wOpenDay === 4 || wOpenDay === 5) ? wBackBtn === 0 : wBackBtn === 1, `day=${wOpenDay} range=${wRange0} backBtn=${wBackBtn}`);
      if (wBackBtn) await mp.getByRole('button', { name: 'الأسبوع الحالي' }).click().catch(() => undefined);
      const wRow = mp.locator('[data-testid="bm-weekly-row"][data-branch*="الرياض"]').first();
      const wRowText = await wRow.innerText({ timeout: 15000 }).catch(() => '');
      await wRow.getByTestId('bm-weekly-open').click({ timeout: 10000 }).catch(() => undefined);
      await mp.waitForURL(/\/branch-meetings\/weekly\/[0-9a-f-]{36}$/, { timeout: 15000 }).catch(() => undefined);
      const weeklyId = mp.url().split('/').pop() ?? '';
      const achievementText = await mp.getByTestId('bm-weekly-achievement').innerText({ timeout: 15000 }).catch(() => '');
      const visits = await mp.locator('[data-testid="bm-weekly-dept"][data-dept="training"] [data-testid="bm-weekly-field"][data-label="عدد الزيارات الصفية"]').innerText({ timeout: 10000 }).catch(() => '');
      await mp.locator('#bm-weekly-notes').fill('أسبوع مستقر، والتدريب انتقل للقاعة الثانية').catch(() => undefined);
      await mp.getByTestId('bm-weekly-submit').click({ timeout: 10000 }).catch(() => undefined);
      const submitted = await mp.locator('[data-testid="bm-weekly-state"]:has-text("سُلّم")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const weeklyDb = await runPython(
        'from apps.branch_meetings.models import WeeklyReport; from apps.notifications.models import Notification as N; ' +
          `r = WeeklyReport.objects.get(id=${JSON.stringify(weeklyId)}); ` +
          'assert r.submitted_at and r.actions_done == 1 and r.actions_total == 2 and "القاعة".encode() not in bytes(r.notes_enc); ' +
          'assert N.objects.filter(ref_id=r.id, kind="branch_weekly_submitted", user__username="archivist").exists(); ' +
          'assert all("القاعة" not in n.title_generic for n in N.objects.filter(ref_id=r.id))',
      ).then(() => true).catch(() => false);
      if (!submitted) console.log(`    لقطة: ${await shot(manager, 'bm-weekly')}`);
      check('متابعة الفروع: التقرير الشامل الأسبوعي يجمع الخانات ويحسب نسبة الإنجاز 50%، والمدير يكتب ملاحظاته ويسلّمه فيُبلَّغ التنفيذي',
        wRowText.includes('50%') && achievementText.includes('50%') && visits.includes('2') && submitted && weeklyDb,
        `row=${wRowText.replace(/\s+/g, ' ').slice(0, 60)} ach=${achievementText} visits=${visits.replace(/\s+/g, ' ')} submitted=${submitted} db=${weeklyDb}`);
      // المدير التنفيذي يفتحه من الإشعار ويقرأ الملاحظات.
      await xp.goto(`${UI}/branch-meetings/weekly/${weeklyId}`);
      const execNotes = await xp.getByTestId('bm-weekly-notes-text').innerText({ timeout: 15000 }).catch(() => '');
      check('متابعة الفروع: المدير التنفيذي يقرأ التقرير الأسبوعي المسلَّم وملاحظات المدير', execNotes.includes('انتقل للقاعة الثانية'), `notes=${execNotes.slice(0, 30)}`);
      // «تقييم الأسبوع»: كارت في التقرير بالبنود الخمسة والاجتماعات محسوبة، وعمود في المقارنة، وأوزان للتنفيذي.
      const weekScore = (await xp.getByTestId('bm-week-eval-score').innerText({ timeout: 15000 }).catch(() => '')).trim();
      const weekParts = await xp.getByTestId('bm-week-eval-part').count().catch(() => 0);
      const weekMeetings = (await xp.locator('[data-testid="bm-week-eval-part"][data-key="meetings"]').innerText().catch(() => ''));
      await xp.goto(`${UI}/branch-meetings?tab=weekly`);
      await xp.getByRole('button', { name: 'الأسبوع السابق' }).waitFor({ timeout: 15000 }).catch(() => undefined);
      if (await xp.getByRole('button', { name: 'الأسبوع الحالي' }).count()) await xp.getByRole('button', { name: 'الأسبوع الحالي' }).click().catch(() => undefined);
      let overviewScore = '';
      for (let i = 0; i < 3 && !overviewScore.includes('%'); i += 1) {
        overviewScore = (await xp.locator('[data-testid="bm-weekly-row"][data-branch*="الرياض"] [data-testid="bm-weekly-score"]').first()
          .innerText({ timeout: 5000 }).catch(() => '')).trim();
        if (!overviewScore.includes('%')) await xp.getByRole('button', { name: 'الأسبوع السابق' }).click().catch(() => undefined);
      }
      const weekConfig = await xp.getByTestId('bm-week-eval-config-open').isVisible().catch(() => false);
      check('تقييم الأسبوع: كارت في التقرير الأسبوعي بالبنود الخمسة (الاجتماعات محسوبة) وعمود في مقارنة الفروع، وأوزان للمدير التنفيذي',
        /%$/.test(weekScore) && weekParts === 5 && weekMeetings.includes('%') && overviewScore.includes('%') && weekConfig,
        `score=${weekScore} parts=${weekParts} meetings=${weekMeetings.replace(/\s+/g, ' ').slice(0, 40)} overview=${overviewScore} config=${weekConfig}`);
      // إضافات العرض (2026-12-26): كروت الأرقام فوق «نظرة عامة»، و«ترتيب الفروع»، و«بطاقة الفرع».
      {
        await xp.goto(`${UI}/branch-meetings?tab=overview`);
        await xp.getByTestId('ov-kpi').first().waitFor({ timeout: 20000 }).catch(() => undefined);
        const kpis = await xp.getByTestId('ov-kpi').count();
        await xp.locator('[data-testid="ov-kpi"][data-kpi="score"]').click().catch(() => undefined);
        const pressed = await xp.locator('[data-testid="ov-kpi"][data-kpi="score"]').getAttribute('aria-pressed').catch(() => null);
        const ranking = await xp.getByTestId('ov-ranking').isVisible({ timeout: 10000 }).catch(() => false);
        const lane = xp.locator('[data-testid="ov-lane"][data-branch*="الرياض"]').first();
        await lane.locator('button[aria-expanded]').click({ timeout: 10000 }).catch(() => undefined);
        await lane.getByRole('link', { name: /بطاقة الفرع/ }).click({ timeout: 10000 }).catch(() => undefined);
        const cardTitle = await xp.getByTestId('bc-title').innerText({ timeout: 15000 }).catch(() => '');
        const strip = await xp.locator('[data-testid="bc-strip"] li').count().catch(() => 0);
        const rate = await xp.getByTestId('bc-rate').innerText({ timeout: 5000 }).catch(() => '');
        check('متابعة الفروع: 4 كروت أرقام فوق «نظرة عامة» بتترتب عليها الفروع، وكارت «ترتيب الفروع»، و«بطاقة الفرع» فيها أيام الشهر ونسبة الانعقاد',
          kpis === 4 && pressed === 'true' && ranking && cardTitle.includes('الرياض') && strip >= 28 && rate.includes('%'),
          `kpis=${kpis} pressed=${pressed} ranking=${ranking} card=${cardTitle} days=${strip} rate=${rate}`);
      }
      await runPython('from apps.branch_meetings.models import MeetingConfig; MeetingConfig.objects.filter(pk=1).update(off_days=[])').catch(() => undefined);

      // معيار WKA: التنفيذي يفتح تقييم الشهر لفرع الرياض ويحدد المتوقع (بأرقام عربية).
      await xp.goto(`${UI}/branch-meetings?tab=wka`);
      const wkaRow = xp.locator('[data-testid="wka-row"][data-branch*="الرياض"]').first();
      await wkaRow.getByTestId('wka-open').click({ timeout: 15000 }).catch(() => undefined);
      await xp.waitForURL(/\/branch-meetings\/wka\/[0-9a-f-]{36}$/, { timeout: 15000 }).catch(() => undefined);
      const wkaId = xp.url().split('/').pop() ?? '';
      await xp.getByTestId('wka-target-rev_total').fill('١٠٠٬٠٠٠', { timeout: 15000 }).catch(() => undefined);
      await xp.getByTestId('wka-target-expenses').fill('50000').catch(() => undefined);
      await xp.getByTestId('wka-save').click({ timeout: 10000 }).catch(() => undefined);
      const targetSet = await xp.locator('[data-testid="wka-line"][data-key="rev_total"][data-status="blank"] [data-testid="wka-formula"]:has-text("المتوقع 100,000")')
        .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const noValueInputs = (await xp.locator('[data-testid^="wka-value-"]').count().catch(() => 1)) === 0;
      await xp.getByTestId('wka-off-adm_proj').click({ timeout: 10000 }).catch(() => undefined);
      const projOff = await xp.locator('[data-testid="wka-node"][data-key="adm_proj"][data-status="off"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      if (!targetSet || !projOff) console.log(`    لقطة: ${await shot(archivist, 'wka-exec')}`);
      check('معيار WKA: المدير التنفيذي يحدد المتوقع (بأرقام عربية) ويعلّم «المشاريع الخارجية» لا ينطبق، ومن غير خانات أرقام الفرع',
        /^[0-9a-f-]{36}$/.test(wkaId) && targetSet && noValueInputs && projOff, `id=${wkaId.slice(0, 8)} target=${targetSet} noInputs=${noValueInputs} off=${projOff}`);

      // مدير الفرع يُدخل الأرقام ويرفق كشف إثبات للمالية؛ الاجتماعات والتوصيات يحسبها النظام.
      await mp.goto(`${UI}/branch-meetings/wka/${wkaId}`);
      await mp.getByTestId('wka-value-rev_total').fill('80000', { timeout: 15000 }).catch(() => undefined);
      await mp.getByTestId('wka-value-expenses').fill('60000').catch(() => undefined);
      await mp.getByTestId('wka-value-vis_school').fill('30').catch(() => undefined);
      await mp.getByTestId('wka-value-trn_comments').fill('12').catch(() => undefined);
      await mp.getByTestId('wka-save').click({ timeout: 10000 }).catch(() => undefined);
      await mp.getByTestId('wka-savebar').waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
      const linePct = async (key) => (await mp.locator(`[data-testid="wka-line"][data-key="${key}"] [data-testid="wka-pct"]`).innerText({ timeout: 10000 }).catch(() => '')).trim();
      const pcts = { rev: await linePct('rev_total'), exp: await linePct('expenses'), vis: await linePct('vis_school'), trn: await linePct('trn_comments'),
        meet: await linePct('mgr_meetings'), mins: await linePct('mgr_minutes') };
      await mp.getByTestId('wka-proof-input-fin').setInputFiles({ name: 'كشف الإيرادات.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 wka') }).catch(() => undefined);
      const proofShown = await mp.locator('[data-testid="wka-proofs"][data-section="fin"] [data-testid="wka-proof"]:has-text("كشف الإيرادات")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const noTargetInputs = (await mp.locator('[data-testid^="wka-target-"]').count().catch(() => 1)) === 0;
      const wkaDb = await runPython(
        'from apps.accounts.models import User; from apps.branch_meetings import wka; from apps.branch_meetings.models import WkaMonth, WkaProof; ' +
          'from rest_framework.exceptions import PermissionDenied; from apps.audit.models import AuditLog; ' +
          `w = WkaMonth.objects.get(id=${JSON.stringify(wkaId)}); ` +
          'assert w.branch.code == "RYD" and b"80000" not in bytes(w.values_enc) and b"100000" not in bytes(w.targets_enc); ' +
          'assert wka.values_of(w)["rev_total"] == 80000 and wka.targets_of(w)["rev_total"] == 100000 and w.off == ["adm_proj"]; ' +
          'assert set(w.members.values_list("user__username", flat=True)) >= {"archivist"}; ' +
          'assert WkaProof.objects.get(wka=w, section="fin").uploaded_by == w.values_by; ' +
          'assert not any("80000" in str(m) for m in AuditLog.objects.filter(target_id=w.id).values_list("metadata", flat=True)); ' +
          'ok = False\ntry:\n    wka.get_month(User.objects.get(username="ahmed"), wka_id=w.id)\nexcept PermissionDenied:\n    ok = True\nassert ok',
      ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
      if (!proofShown || pcts.rev !== '80%') console.log(`    لقطة: ${await shot(manager, 'wka-manager')}`);
      check('معيار WKA: مدير الفرع يُدخل الأرقام فتظهر النسب بمعادلاتها (المتوقع ÷ الفعلي، المصاريف الأقل أفضل، المعيار بسقف 100%) ويرفق كشف إثبات، والاجتماعات والتوصيات من النظام',
        pcts.rev === '80%' && pcts.exp === '83.3%' && pcts.vis === '100%' && pcts.trn === '80%' && pcts.meet === '100%' && pcts.mins === '50%'
          && proofShown && noTargetInputs && wkaDb,
        `pcts=${JSON.stringify(pcts)} proof=${proofShown} noTargets=${noTargetInputs} db=${wkaDb}`);

      // التنفيذي يشوف الدرجة في المقارنة ومعها «بدون زيارة إشرافية»، ويشوف كشف الإثبات.
      await xp.goto(`${UI}/branch-meetings?tab=wka`);
      const wkaRowText = await xp.locator('[data-testid="wka-row"][data-branch*="الرياض"]').first().innerText({ timeout: 15000 }).catch(() => '');
      await xp.goto(`${UI}/branch-meetings/wka/${wkaId}`);
      const execProof = await xp.locator('[data-testid="wka-proofs"][data-section="fin"] [data-testid="wka-proof"]:has-text("كشف الإيرادات")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const finalText = await xp.getByTestId('wka-final').innerText({ timeout: 10000 }).catch(() => '');
      const deptText = await xp.getByTestId('wka-departments').innerText({ timeout: 10000 }).catch(() => '');
      check('معيار WKA: المقارنة عند التنفيذي فيها درجة الفرع و«بدون زيارة إشرافية»، والنهائي = الأقسام، وكشف الإثبات ظاهر له',
        wkaRowText.includes('بدون زيارة إشرافية') && /\d+%/.test(wkaRowText) && execProof && finalText !== '' && finalText === deptText,
        `row=${wkaRowText.replace(/\s+/g, ' ').slice(0, 80)} proof=${execProof} final=${finalText} depts=${deptText}`);

      // الزيارة الإشرافية: التنفيذي يحددها عن بُعد برابط، ويكتب المحضر والتقييم؛ النهائي = (الأقسام + الزيارة) ÷ 2.
      const now = new Date();
      const visitDay = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      await xp.getByTestId('wka-visit-new').click({ timeout: 10000 }).catch(() => undefined);
      await xp.getByTestId('wka-visit-at').fill(`${visitDay}T00:05`, { timeout: 10000 }).catch(() => undefined);
      await xp.getByTestId('wka-visit-mode').selectOption('remote').catch(() => undefined);
      await xp.getByTestId('wka-visit-link').fill('https://meet.example.test/wka-visit').catch(() => undefined);
      await xp.getByTestId('wka-visit-submit').click({ timeout: 10000 }).catch(() => undefined);
      const visitRow = xp.locator('[data-testid="wka-visit-row"]').first();
      const scheduled = await xp.locator('[data-testid="wka-visit-row"][data-status="scheduled"] [data-testid="wka-visit-open-link"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await visitRow.getByTestId('wka-visit-record').click({ timeout: 10000 }).catch(() => undefined);
      await visitRow.getByTestId('wka-visit-minutes').fill('محضر الزيارة الإشرافية: الفرع ملتزم بالخطة').catch(() => undefined);
      await visitRow.getByTestId('wka-visit-score').fill('٩٠').catch(() => undefined);
      await visitRow.getByTestId('wka-visit-record-save').click({ timeout: 10000 }).catch(() => undefined);
      const recorded = await xp.locator('[data-testid="wka-visit-row"][data-status="recorded"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const visitPct = (await xp.getByTestId('wka-visit-pct').innerText({ timeout: 10000 }).catch(() => '')).trim();
      const finalAfter = parseFloat(await xp.getByTestId('wka-final').innerText().catch(() => ''));
      const deptsAfter = parseFloat(await xp.getByTestId('wka-departments').innerText().catch(() => ''));
      const halfHalf = Math.abs(finalAfter - (deptsAfter + 90) / 2) <= 0.1;
      if (!scheduled || !recorded) console.log(`    لقطة: ${await shot(archivist, 'wka-visit-exec')}`);
      check('معيار WKA: المدير التنفيذي يحدد زيارة إشرافية عن بُعد برابط، ويسجّل محضرها وتقييمها (بأرقام عربية)، والنهائي = (الأقسام + الزيارة) ÷ 2',
        scheduled && recorded && visitPct === '90%' && halfHalf, `scheduled=${scheduled} recorded=${recorded} visit=${visitPct} final=${finalAfter} depts=${deptsAfter}`);

      // «لماذا X؟»: خطوات الحساب، والزيارة (90) نصف النهائي فخصمت 5 نقط، ومجموع الخصومات = 100 − النهائي.
      const pctTextOf = (v) => `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
      const whyCard = xp.getByTestId('wka-why-card');
      const whyTitle = await whyCard.locator('h3').innerText({ timeout: 10000 }).catch(() => '');
      const visitStep = (await whyCard.locator('[data-testid="wka-step"][data-key="visit"]').innerText().catch(() => '')).replace(/\s+/g, ' ');
      const finalStep = (await whyCard.locator('[data-testid="wka-step"][data-key="final"]').innerText().catch(() => '')).replace(/\s+/g, ' ');
      const totalLoss = parseFloat((finalStep.match(/-(\d+\.\d\d)/) || [])[1] ?? 'NaN');
      const sectionWhy = await xp.locator('[data-testid="wka-section"][data-key="fin"] [data-testid="wka-why"]').innerText().catch(() => '');
      const lossNotes = await xp.locator('[data-testid="wka-section"][data-key="fin"] [data-testid="wka-loss"]').count().catch(() => 0);
      check('معيار WKA: «لماذا X؟» فيها خطوات الحساب، والزيارة خصمت 5 نقط من النهائي، ومجموع الخصومات = 100 − النهائي، وكل قسم فيه «لماذا» والخصم تحت كل بند',
        whyTitle.includes(`لماذا ${pctTextOf(finalAfter)}`) && visitStep.includes('-5.00') && Math.abs(totalLoss - (100 - finalAfter)) < 0.02
          && sectionWhy.includes('لماذا') && lossNotes > 0,
        `title=${whyTitle} visit=${visitStep.slice(0, 60)} final=${finalStep.slice(0, 80)} why=${sectionWhy.slice(0, 40)} losses=${lossNotes}`);

      // مدير الفرع يقرأ المحضر ويعلّق عليه؛ بعدها المحضر مقفول، والتنفيذي يوصله إشعار.
      await mp.goto(`${UI}/branch-meetings/wka/${wkaId}`);
      const mgrMinutes = await mp.getByTestId('wka-visit-minutes-text').first().innerText({ timeout: 15000 }).catch(() => '');
      await mp.getByTestId('wka-visit-comment').click({ timeout: 10000 }).catch(() => undefined);
      await mp.getByTestId('wka-visit-comment-text').fill('تم التنفيذ، ومحتاجين دعم في التسويق').catch(() => undefined);
      await mp.getByTestId('wka-visit-comment-save').click({ timeout: 10000 }).catch(() => undefined);
      const commented = await mp.locator('[data-testid="wka-visit-row"][data-response="commented"] [data-testid="wka-visit-response-text"]:has-text("دعم في التسويق")').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const lockedForMgr = (await mp.getByTestId('wka-visit-confirm').count().catch(() => 1)) === 0;
      const visitDb = await runPython(
        'from apps.branch_meetings.models import SupervisoryVisit as V; from apps.notifications.models import Notification as N; from apps.audit.models import AuditLog; ' +
          `v = V.objects.get(wka_id=${JSON.stringify(wkaId)}, status="recorded"); ` +
          'assert v.mode == "remote" and b"meet.example" not in bytes(v.link_enc) and "محضر".encode() not in bytes(v.report_enc); ' +
          'assert v.response == "commented" and "التسويق".encode() not in bytes(v.response_enc); ' +
          'assert N.objects.filter(kind="branch_visit_scheduled", ref_id=v.wka_id, user__username="manager").exists(); ' +
          'assert N.objects.filter(kind="branch_visit_recorded", ref_id=v.wka_id, user__username="manager").exists(); ' +
          'assert N.objects.filter(kind="branch_visit_answered", ref_id=v.wka_id, user__username="archivist").exists(); ' +
          'assert not any("90" in str(m) or "محضر" in str(m) for m in AuditLog.objects.filter(action__startswith="branch_visit_").values_list("metadata", flat=True))',
      ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
      if (!commented) console.log(`    لقطة: ${await shot(manager, 'wka-visit-manager')}`);
      check('معيار WKA: مدير الفرع يقرأ محضر الزيارة ويعلّق عليه مرة واحدة، والرابط والمحضر والتقييم والتعليق مختومين، والإشعارات بعناوين ثابتة',
        mgrMinutes.includes('ملتزم بالخطة') && commented && lockedForMgr && visitDb,
        `minutes=${mgrMinutes.slice(0, 20)} commented=${commented} locked=${lockedForMgr} db=${visitDb}`);

      // «مكتب المدير التنفيذي» اتشال من الشاشة (2026-12-26): خانته مش ظاهرة طول ما مفيش أعضاء.
      await xp.goto(`${UI}/branch-meetings?tab=wka`);
      await xp.getByTestId('wka-config-toggle').click({ timeout: 15000 }).catch(() => undefined);
      await xp.getByTestId('wka-config-trial').waitFor({ timeout: 15000 }).catch(() => undefined);
      const officeHidden = (await xp.getByTestId('wka-config-office').count()) === 0;
      check('معيار WKA: خانة «مكتب المدير التنفيذي» مش ظاهرة في «المعايير والأوزان» طول ما مفيش أعضاء', officeHidden, `hidden=${officeHidden}`);
      // اللي متسجل قبل كده لسه شغال لحد ما يتشال: سارة متسجلة في المكتب وتحدد زيارة وترفع ملف المحضر والتقييم نيابةً عنه.
      await runPython(
        'from apps.branch_meetings import wka; from apps.accounts.models import User; ' +
          'wka.save_config(User.objects.get(username="admin"), office_=[str(User.objects.get(username="sara").id)])',
      ).catch((e) => console.log(`    ${String(e).slice(0, 300)}`));
      const sp = sara.page;
      await sp.goto(`${UI}/branch-meetings/wka/${wkaId}`);
      await sp.getByTestId('wka-visit-new').click({ timeout: 15000 }).catch(() => undefined);
      await sp.getByTestId('wka-visit-at').fill(`${visitDay}T00:10`, { timeout: 10000 }).catch(() => undefined);
      await sp.getByTestId('wka-visit-submit').click({ timeout: 10000 }).catch(() => undefined);
      const officeRow = sp.locator('[data-testid="wka-visit-row"][data-status="scheduled"]').first();
      await officeRow.getByTestId('wka-visit-record').click({ timeout: 15000 }).catch(() => undefined);
      await officeRow.getByTestId('wka-visit-file').setInputFiles(reqPdf).catch(() => undefined);
      await officeRow.getByTestId('wka-visit-score').fill('70').catch(() => undefined);
      await officeRow.getByTestId('wka-visit-record-save').click({ timeout: 10000 }).catch(() => undefined);
      const officeBy = await sp.locator('[data-testid="wka-visit-row"][data-status="recorded"] [data-testid="wka-visit-by"]:has-text("نيابةً عن")').first()
        .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const officeFile = await sp.locator('[data-testid="wka-visit-minutes-file"]:has-text(".pdf")').first().isVisible().catch(() => false);
      const avgPct = (await sp.getByTestId('wka-visit-pct').innerText({ timeout: 10000 }).catch(() => '')).trim();
      const officeDb = await runPython(
        'from apps.branch_meetings.models import SupervisoryVisit as V; from apps.notifications.models import Notification as N; ' +
          `v = V.objects.get(wka_id=${JSON.stringify(wkaId)}, recorded_by__username="sara"); ` +
          'assert v.minutes_file_id and v.created_by.username == "sara"; ' +
          'assert N.objects.filter(kind="branch_visit_logged", ref_id=v.wka_id, user__username="archivist").exists()',
      ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
      if (!officeBy) console.log(`    لقطة: ${await shot(sara, 'wka-office')}`);
      check('معيار WKA: مكتب المدير التنفيذي (سارة) يحدد زيارة ويرفع ملف المحضر والتقييم نيابةً عنه، والدرجة متوسط الزيارتين، والتنفيذي يوصله إشعار',
        officeBy && officeFile && avgPct === '80%' && officeDb, `by=${officeBy} file=${officeFile} visit=${avgPct} db=${officeDb}`);

      // تسليم التقييم: مدير الفرع يفتح الشهر اللي فات، يرسم توقيعه لو مش محفوظ، ويوقّع التعهد بكلمة المرور.
      await mp.goto(`${UI}/branch-meetings?tab=wka`);
      await mp.getByRole('button', { name: 'الشهر السابق' }).click({ timeout: 15000 }).catch(() => undefined);
      await mp.locator('[data-testid="wka-row"][data-branch*="الرياض"]').first().getByTestId('wka-open').click({ timeout: 15000 }).catch(() => undefined);
      await mp.waitForURL(/\/branch-meetings\/wka\/[0-9a-f-]{36}$/, { timeout: 15000 }).catch(() => undefined);
      const prevId = mp.url().split('/').pop() ?? '';
      const pledge = await mp.getByTestId('wka-pledge').innerText({ timeout: 15000 }).catch(() => '');
      const pad = mp.locator('[data-testid="wka-submit"] [data-testid="signature-pad"]');
      if (await pad.waitFor({ timeout: 5000 }).then(() => true).catch(() => false)) {
        const box = await pad.boundingBox();
        await mp.mouse.move(box.x + 30, box.y + 100);
        await mp.mouse.down();
        for (const [dx, dy] of [[90, 40], [160, 110], [260, 50], [340, 90]]) await mp.mouse.move(box.x + dx, box.y + dy, { steps: 6 });
        await mp.mouse.up();
        await mp.getByRole('button', { name: 'حفظ التوقيع' }).click().catch(() => undefined);
        await mp.locator('[data-testid="wka-submit"] [data-testid="my-signature"]').waitFor({ timeout: 10000 }).catch(() => undefined);
      }
      await mp.getByTestId('wka-submit-password').fill('Riyadh#Branch2026', { timeout: 10000 }).catch(() => undefined);
      await mp.getByTestId('wka-submit-go').click({ timeout: 10000 }).catch(() => undefined);
      const submittedOk = await mp.locator('[data-testid="wka-submission"][data-locked="true"]').waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
      const mailLink = await mp.getByTestId('wka-submission-mail').isVisible().catch(() => false);
      const lockedInputs = (await mp.locator('[data-testid^="wka-value-"]').count().catch(() => 1)) === 0;
      const submitDb = await runPython(
        'from apps.branch_meetings.models import WkaSubmission as S; from apps.notifications.models import Notification as N; ' +
          `s = S.objects.get(wka_id=${JSON.stringify(prevId)}); ` +
          'assert s.version == 1 and s.correspondence_id and s.reopened_at is None; ' +
          'assert s.correspondence.participants.filter(user__username="archivist", kind="to").exists(); ' +
          'assert N.objects.filter(kind="branch_wka_submitted", ref_id=s.wka_id, user__username="archivist").exists()',
      ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
      if (!submittedOk) console.log(`    لقطة: ${await shot(manager, 'wka-submit')}`);
      check('معيار WKA: مدير الفرع يوقّع تعهد مسؤول الفرع بكلمة المرور فيتعمل PDF ويتبعت مراسلة للمدير التنفيذي، والتقييم يتقفل',
        pledge.includes('حجب المكافأة الشهرية') && submittedOk && mailLink && lockedInputs && submitDb,
        `pledge=${pledge.length} submitted=${submittedOk} mail=${mailLink} locked=${lockedInputs} db=${submitDb}`);

      // المدير التنفيذي يشوف «مسلَّم» في المقارنة، وينزّل التقرير الموقّع، ويعيد فتحه بسبب يوصل لمدير الفرع.
      await xp.goto(`${UI}/branch-meetings?tab=wka`);
      await xp.getByRole('button', { name: 'الشهر السابق' }).click({ timeout: 15000 }).catch(() => undefined);
      const rowSubmitted = await xp.locator('[data-testid="wka-row"][data-branch*="الرياض"] [data-testid="wka-row-submitted"]').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await xp.goto(`${UI}/branch-meetings/wka/${prevId}`);
      const dl = xp.waitForEvent('download', { timeout: 20000 }).catch(() => null);
      await xp.getByTestId('wka-submission-pdf').click({ timeout: 15000 }).catch(() => undefined);
      const pdfName = (await dl)?.suggestedFilename() ?? '';
      await xp.getByTestId('wka-reopen').click({ timeout: 10000 }).catch(() => undefined);
      await xp.getByTestId('wka-reopen-text').fill('راجع أرقام التسويق قبل التسليم').catch(() => undefined);
      await xp.getByTestId('wka-reopen-save').click({ timeout: 10000 }).catch(() => undefined);
      const reopened = await xp.locator('[data-testid="wka-submission"][data-locked="false"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      await mp.goto(`${UI}/branch-meetings/wka/${prevId}`);
      const reasonSeen = await mp.getByTestId('wka-reopen-reason').innerText({ timeout: 15000 }).catch(() => '');
      const editableAgain = (await mp.locator('[data-testid^="wka-value-"]').count().catch(() => 0)) > 0;
      if (!reopened) console.log(`    لقطة: ${await shot(archivist, 'wka-reopen')}`);
      check('معيار WKA: التنفيذي يشوف «مسلَّم بالتعهد» وينزّل التقرير الموقّع PDF، ويعيد فتحه بسبب فيوصل لمدير الفرع ويرجع يعدّل',
        rowSubmitted && pdfName.endsWith('.pdf') && reopened && reasonSeen.includes('أرقام التسويق') && editableAgain,
        `row=${rowSubmitted} pdf=${pdfName} reopened=${reopened} reason=${reasonSeen.slice(0, 30)} editable=${editableAgain}`);

      // «تحليل الأداء»: للمدير التنفيذي بس — صف لكل فرع بالنسبة والفرق عن الشهر اللي قبله، والذكاء الاصطناعي
      // مش مفعّل في الاختبار (مفيش مفتاح) فبيقول كده بدل الزرار. مدير الفرع ما يشوفش الزرار (والـ403 في اختبار الباك).
      await xp.goto(`${UI}/branch-meetings?tab=wka`);
      await xp.getByRole('button', { name: 'الشهر السابق' }).click({ timeout: 15000 }).catch(() => undefined);
      await xp.getByTestId('wka-analysis-open').click({ timeout: 15000 }).catch(() => undefined);
      const anaRow = xp.locator('[data-testid="wka-analysis-row"][data-branch*="الرياض"]').first();
      const anaDepts = await anaRow.getByTestId('wka-analysis-depts').innerText({ timeout: 15000 }).catch(() => '');
      const anaUrl = xp.url();
      const anaTotals = await xp.getByTestId('wka-analysis-totals').isVisible().catch(() => false);
      const aiOff = await xp.getByTestId('wka-ai-disabled').isVisible().catch(() => false);
      const aiBtn = await xp.getByTestId('wka-ai-start').count().catch(() => 1);
      await mp.goto(`${UI}/branch-meetings?tab=wka`);
      await mp.getByTestId('wka-overview').waitFor({ timeout: 15000 }).catch(() => undefined);
      const mgrBtn = await mp.getByTestId('wka-analysis-open').count().catch(() => 1);
      if (!anaDepts) console.log(`    لقطة: ${await shot(archivist, 'wka-analysis')}`);
      check('تحليل الأداء: المدير التنفيذي يفتحه من معيار WKA ويشوف الفرع بنسبته والإجماليات، والذكاء الاصطناعي «غير مفعّل»؛ مدير الفرع ما يشوفش الزرار',
        anaDepts.includes('%') && /month=\d{4}-\d{2}/.test(anaUrl) && anaTotals && aiOff && aiBtn === 0 && mgrBtn === 0,
        `depts=${anaDepts} url=${anaUrl.slice(-30)} totals=${anaTotals} aiOff=${aiOff} aiBtn=${aiBtn} mgrBtn=${mgrBtn}`);

      // «قارن الفترات والفروع» (2026-12-26): التنفيذي يفتحها من معيار WKA على الشهور، والرسومات من أرقامنا على طول؛
      // يختار فرع الرياض لوحده فيظهر رسم أقسام WKA، ويقلب لأسابيع. الذكاء الاصطناعي «غير مفعّل» في الاختبار.
      {
        await xp.goto(`${UI}/branch-meetings?tab=wka`);
        await xp.getByTestId('cmp-open-wka').click({ timeout: 15000 }).catch(() => undefined);
        await xp.getByTestId('cmp-page').waitFor({ timeout: 15000 }).catch(() => undefined);
        await xp.getByTestId('cmp-chart').first().waitFor({ timeout: 20000 }).catch(() => undefined);
        const cmpUrl = xp.url();
        const monthCharts = await xp.getByTestId('cmp-chart').count();
        const pickedPeriods = await xp.locator('[data-testid="cmp-period"][aria-pressed="true"]').count();
        await xp.locator('[data-testid="cmp-branch"]:has-text("الرياض")').first().click({ timeout: 10000 }).catch(() => undefined);
        const sections = await xp.locator('[data-testid="cmp-chart"][data-kind="sections"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        const cmpAiOff = await xp.getByTestId('cmp-ai-disabled').isVisible().catch(() => false);
        await xp.getByRole('group', { name: 'نوع المقارنة' }).getByRole('button', { name: 'أسابيع' }).click({ timeout: 10000 }).catch(() => undefined);
        await xp.waitForURL(/kind=weeks/, { timeout: 10000 }).catch(() => undefined);
        await xp.locator('[data-testid="cmp-chart"][data-metric="score"]').first().waitFor({ timeout: 20000 }).catch(() => undefined);
        const weekCharts = await xp.getByTestId('cmp-chart').count();
        await mp.goto(`${UI}/branch-meetings?tab=overview`);
        await mp.getByTestId('bm-overview').waitFor({ timeout: 15000 }).catch(() => undefined);
        const mgrCmp = await mp.getByTestId('cmp-open').count().catch(() => 1);
        if (!sections || !weekCharts) console.log(`    لقطة: ${await shot(archivist, 'compare')}`);
        check('قارن الفترات والفروع: التنفيذي يفتحها على الشهور (الشهر ده واللي فات) برسومات من أرقامنا، فرع واحد يطلع أقسام WKA، ويقلب لأسابيع؛ الذكاء الاصطناعي «غير مفعّل»، ومدير الفرع ما يشوفهاش',
          /kind=months/.test(cmpUrl) && monthCharts >= 1 && pickedPeriods === 2 && sections && cmpAiOff && weekCharts >= 1 && mgrCmp === 0,
          `url=${cmpUrl.slice(-40)} months=${monthCharts} periods=${pickedPeriods} sections=${sections} aiOff=${cmpAiOff} weeks=${weekCharts} mgr=${mgrCmp}`);
        // نرجع لـ«تحليل الأداء» اللي الخطوة الجاية شغالة عليه.
        await xp.goto(anaUrl);
        await xp.getByTestId('wka-share-card').waitFor({ timeout: 20000 }).catch(() => undefined);
      }

      // «تحليل الأداء» PDF: التنفيذي ينزّله، ويبعته كمراسلة لخالد (مدير الفرع) فتوصله ومعاها الملف.
      const anaDl = xp.waitForEvent('download', { timeout: 20000 }).catch(() => null);
      await xp.getByTestId('wka-pdf-download').click({ timeout: 10000 }).catch(() => undefined);
      const anaPdf = (await anaDl)?.suggestedFilename() ?? '';
      await xp.getByTestId('wka-share-open').click({ timeout: 10000 }).catch(() => undefined);
      await xp.fill('#wka-share-to', 'خالد').catch(() => undefined);
      await xp.locator('[role="listbox"] [role="option"]:has-text("خالد الدوسري")').first().click({ timeout: 10000 }).catch(() => undefined);
      // قائمة الاقتراحات بتفضل مفتوحة بعد الاختيار: ننقل التركيز للرسالة قبل زرار الإرسال.
      await xp.fill('#wka-share-note', 'للاطلاع على تحليل الشهر').catch(() => undefined);
      await xp.getByTestId('wka-share-send').click({ timeout: 10000 }).catch(() => undefined);
      const shareSent = await xp.getByTestId('wka-share-sent').innerText({ timeout: 15000 }).catch(() => '');
      const shareDb = await runPython(
        'from apps.correspondence.models import Correspondence as C, EncryptedAttachment as A; from apps.accounts.models import User as U; ' +
          'from apps.correspondence.services import can_read; ' +
          `c = C.objects.get(reference_number=${JSON.stringify(shareSent.match(/[A-Z0-9][A-Z0-9/-]+\d/)?.[0] ?? '-')}); ` +
          'assert can_read(U.objects.get(username="manager"), c); assert A.objects.filter(correspondence=c).count() == 1',
      ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
      if (!shareSent) console.log(`    لقطة: ${await shot(archivist, 'wka-share')}`);
      check('تحليل الأداء PDF: التنفيذي ينزّله ملف، ويبعته كمراسلة لمدير الفرع فتوصله بالملف مرفق',
        anaPdf.endsWith('.pdf') && Boolean(shareSent) && shareDb, `pdf=${anaPdf} sent=${shareSent.slice(0, 60)} db=${shareDb}`);

      // «زيارات الفصول»: مدير الفرع يضيف مدربين بالاسم، ويسجّل زيارة للمقترح النهارده (كل البنود 4 من 5 = 80%)،
      // فتطلع 1 من 4 مطلوبة = 25% وتظهر كبند في قسم التدريب في معيار WKA؛ والتنفيذي يقرا من غير نموذج التسجيل.
      await mp.goto(`${UI}/branch-meetings?tab=classes`);
      await mp.getByTestId('cv-trainers').waitFor({ timeout: 15000 }).catch(() => undefined);
      for (const name of ['مدرب الاختبار الأول', 'مدرب الاختبار التاني']) {
        await mp.getByTestId('cv-trainer-name').fill(name).catch(() => undefined);
        await mp.getByTestId('cv-trainer-add').click({ timeout: 10000 }).catch(() => undefined);
        await mp.locator(`[data-testid="cv-trainer-row"][data-name="${name}"]`).waitFor({ timeout: 10000 }).catch(() => undefined);
      }
      const suggested = (await mp.getByTestId('cv-suggestion-name').innerText({ timeout: 10000 }).catch(() => '')).trim();
      await mp.getByTestId('cv-suggestion-visit').click({ timeout: 10000 }).catch(() => undefined);
      const pickedTrainer = await mp.getByTestId('cv-trainer').inputValue().catch(() => '');
      for (const key of ['prep', 'clarity', 'engage', 'time', 'practice']) {
        await mp.getByTestId(`cv-score-${key}`).selectOption('4').catch(() => undefined);
      }
      await mp.getByTestId('cv-course').fill('دبلوم المحاسبة').catch(() => undefined);
      await mp.getByTestId('cv-notes').fill('شرح واضح ومحتاج أمثلة عملية أكتر').catch(() => undefined);
      await mp.getByTestId('cv-save').click({ timeout: 10000 }).catch(() => undefined);
      const cvScore = (await mp.getByTestId('cv-visit-score').first().innerText({ timeout: 15000 }).catch(() => '')).trim();
      const cvProgress = await mp.getByTestId('cv-progress').innerText().catch(() => '');
      await mp.goto(`${UI}/branch-meetings/wka/${wkaId}`);
      const cvLine = await mp.locator('[data-testid="wka-line"][data-key="class_visits"] [data-testid="wka-formula"]').innerText({ timeout: 15000 }).catch(() => '');
      await xp.goto(`${UI}/branch-meetings?tab=classes`);
      await xp.getByTestId('cv-tab').waitFor({ timeout: 15000 }).catch(() => undefined);
      if (await xp.getByTestId('cv-branch').count().catch(() => 0)) {
        const riyadh = await xp.locator('[data-testid="cv-branch"] option', { hasText: 'الرياض' }).first().getAttribute('value').catch(() => null);
        if (riyadh) await xp.getByTestId('cv-branch').selectOption(riyadh).catch(() => undefined);
      }
      const execSees = await xp.locator('[data-testid="cv-visit"]', { hasText: suggested || '—' }).first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
      const execForm = await xp.getByTestId('cv-form').count().catch(() => 1);
      const execConfig = await xp.getByTestId('cv-config-open').isVisible().catch(() => false);
      if (!cvScore) console.log(`    لقطة: ${await shot(manager, 'class-visits')}`);
      check('زيارات الفصول: مدير الفرع يضيف مدربين ويسجّل زيارة للمقترح (80%) فتبقى 25% من المطلوب وبند في قسم التدريب في WKA، والتنفيذي يقرا ويعدّل النموذج بس',
        suggested.startsWith('مدرب الاختبار') && pickedTrainer !== '' && cvScore === '80%' && cvProgress.includes('25%')
          && cvLine.includes('1 زيارة من 4') && execSees && execForm === 0 && execConfig,
        `suggested=${suggested} picked=${Boolean(pickedTrainer)} score=${cvScore} progress=${cvProgress.slice(0, 40)} line=${cvLine} exec=${execSees}/${execForm}/${execConfig}`);

      // «أرقام المسوقين»: مدير الفرع يضيف مسوّق، يحدد مستهدف الشهر (100 مكالمة، 8 مسجلين)، ويدخل أرقام الأسبوع
      // (30 و2 = ربع المستهدف أو أكتر) فالتقييم 100%، ومجموع المسجلين من العروض يظهر جنب بنده في معيار WKA.
      await mp.goto(`${UI}/branch-meetings?tab=marketers`);
      await mp.getByTestId('mk-name').fill('مسوق الاختبار', { timeout: 15000 }).catch(() => undefined);
      await mp.getByTestId('mk-add').click({ timeout: 10000 }).catch(() => undefined);
      const mkRow = mp.locator('[data-testid="mk-row"][data-name="مسوق الاختبار"]');
      await mkRow.waitFor({ timeout: 15000 }).catch(() => undefined);
      await mp.getByTestId('mk-mode-target').click().catch(() => undefined);
      await mkRow.getByTestId('mk-target-calls').fill('100', { timeout: 10000 }).catch(() => undefined);
      await mkRow.getByTestId('mk-target-offers_reg').fill('8').catch(() => undefined);
      const targetSaved = mp.waitForResponse((r) => r.url().includes('/branch-meetings/marketers/') && r.request().method() === 'PUT', { timeout: 10000 }).catch(() => undefined);
      await mkRow.getByTestId('mk-target-save').click().catch(() => undefined);
      await targetSaved;
      await mp.getByTestId('mk-mode-week').click().catch(() => undefined);
      await mkRow.getByTestId('mk-week-calls').fill('30', { timeout: 10000 }).catch(() => undefined);
      await mkRow.getByTestId('mk-week-offers_reg').fill('2').catch(() => undefined);
      await mkRow.getByTestId('mk-week-save').click().catch(() => undefined);
      let mkScore = '';
      for (let i = 0; i < 20 && mkScore !== '100%'; i += 1) {
        mkScore = (await mkRow.getByTestId('mk-week-score').innerText().catch(() => '')).trim();
        if (mkScore !== '100%') await mp.waitForTimeout(250);
      }
      await mp.goto(`${UI}/branch-meetings/wka/${wkaId}`);
      const mkHint = await mp.locator('[data-testid="wka-line"][data-key="offers_reg"] [data-testid="wka-marketers-hint"]').innerText({ timeout: 15000 }).catch(() => '');
      if (mkScore !== '100%') console.log(`    لقطة: ${await shot(manager, 'marketers')}`);
      // The week starts on Saturday; in a month's first days it can start in the previous month, and then its
      // figures count for that month, not for this month's WKA.
      const mkToday = new Date();
      const mkWeekStart = new Date(mkToday);
      mkWeekStart.setDate(mkToday.getDate() - ((mkToday.getDay() + 1) % 7));
      const mkSameMonth = mkWeekStart.getMonth() === mkToday.getMonth();
      check('أرقام المسوقين: مدير الفرع يضيف مسوّق ويحدد المستهدف الشهري ويدخل أرقام الأسبوع فيطلع التقييم 100%، والمجموع جنب بنده في WKA',
        mkScore === '100%' && (mkSameMonth ? mkHint.includes('2') : !mkHint.includes('2')), `score=${mkScore} hint=${mkHint} same=${mkSameMonth}`);

      // «تقييم الموظفين» (2026-12-31): أحمد (رئيس القسم المالي) يقيّم موظف في فرعه (90/80/70/100/85 = 85 «جيد جدًا»)
      // ويبعته للاعتماد؛ مدير الفرع ثم الإقليمي (لو للفرع إقليمي) ثم التنفيذي يعتمد، والتنفيذي يبعته للموظف PDF في مراسلة داخلية.
      {
        const hp = ahmed.page;
        await hp.goto(`${UI}/branch-meetings?tab=evals`);
        const evRow = hp.getByTestId('ev-row').first();
        await evRow.waitFor({ timeout: 15000 }).catch(() => undefined);
        const evName = (await evRow.getAttribute('data-name').catch(() => null)) ?? '';
        await evRow.getByTestId('ev-open').click({ timeout: 10000 }).catch(() => undefined);
        const scores = { attendance: '90', quality: '80', delivery: '70', teamwork: '100', conduct: '85' };
        for (const [key, value] of Object.entries(scores)) {
          await hp.getByTestId(`ev-score-${key}`).fill(value, { timeout: 10000 }).catch(() => undefined);
        }
        await hp.getByTestId('ev-notes').fill('ملتزم ومحتاج يسرّع التسليم').catch(() => undefined);
        const evFinal = (await hp.getByTestId('ev-final').innerText({ timeout: 10000 }).catch(() => '')).trim();
        await hp.getByTestId('ev-submit').click({ timeout: 10000 }).catch(() => undefined);
        const submitted = await hp.locator(`[data-testid="ev-row"][data-name="${evName}"] [data-testid="ev-status"]`)
          .filter({ hasNotText: 'مسودة' }).first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        // الاعتماد: مدير الفرع الأول (لازم)، والإقليمي لو الطلب عنده، وبعدين التنفيذي.
        const approveAs = async (page) => {
          await page.goto(`${UI}/branch-meetings?tab=evals`);
          const row = page.locator(`[data-testid="ev-review-row"][data-name="${evName}"]`).first();
          if (!(await row.waitFor({ timeout: 10000 }).then(() => true).catch(() => false))) return false;
          const btn = row.getByTestId('ev-approve');
          if (!(await btn.isVisible().catch(() => false))) return false;
          await btn.click().catch(() => undefined);
          await btn.waitFor({ state: 'detached', timeout: 10000 }).catch(() => undefined);
          return true;
        };
        const byManager = await approveAs(mp);
        const byRegional = await approveAs(mohamed2.page);
        const byExec = await approveAs(xp);
        const xRow = xp.locator(`[data-testid="ev-review-row"][data-name="${evName}"]`).first();
        await xRow.getByTestId('ev-send').click({ timeout: 10000 }).catch(() => undefined);
        await xRow.getByTestId('ev-send-confirm').click({ timeout: 10000 }).catch(() => undefined);
        const evSent = await xRow.locator('[data-testid="ev-status"]', { hasText: 'أُرسل للموظف' })
          .waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
        const evDb = await runPython(
          'from apps.branch_meetings.models import EmployeeEvaluation as E; from apps.correspondence.services import can_read; ' +
            'from apps.correspondence.models import EncryptedAttachment as A; ' +
            // الاسم المعروض فيه اللقب («د. …»)، والتقييم الوحيد لأحمد في الاختبار.
            'e = E.objects.get(evaluator__username="ahmed"); ' +
            'assert e.status == "approved" and e.sent_at and e.correspondence_id, (e.status, e.sent_at); ' +
            'assert e.manager_by.username == "manager"; ' +
            'assert can_read(e.employee, e.correspondence); assert A.objects.filter(correspondence=e.correspondence).count() == 1',
        ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
        if (!evDb) console.log(`    لقطة: ${await shot(archivist, 'employee-evals')}`);
        check('تقييم الموظفين: رئيس القسم يقيّم موظف في فرعه (85) ويبعته للاعتماد، مدير الفرع ثم الإقليمي ثم التنفيذي يعتمد، والتنفيذي يبعته للموظف PDF في مراسلة',
          Boolean(evName) && evFinal === '85' && submitted && byManager && byExec && evSent && evDb,
          `name=${evName} final=${evFinal} submitted=${submitted} manager=${byManager} regional=${byRegional} exec=${byExec} sent=${evSent} db=${evDb}`);
      }
      // «تدريجيًا للإدارة» (2027-01-02): محمد (الإقليمي) يقيّم مدير الفرع ويبعته، والتنفيذي يعتمده؛
      // والتنفيذي يقيّم محمد نفسه فيبقى نهائي على طول.
      {
        const ladderFile = path.join(ARTIFACTS, 'eval-ladder.txt').replace(/\\/g, '/');
        await runPython(
          'from apps.branch_meetings.models import EmployeeEvaluation as E; from apps.branch_meetings import services as s; ' +
            'from apps.accounts.models import User; from apps.authorization.models import Role, UserRoleAssignment as RA; ' +
            'b = E.objects.get(evaluator__username="ahmed").branch; m = User.objects.get(username="mohamed"); ' +
            'RA.objects.get_or_create(user=m, role=Role.objects.get(code="regional_manager"), institute=b.institute, branch=b, department=None) ' +
            'if str(b.id) not in s.regional_branch_ids(m) else None; ' +
            `open("${ladderFile}", "w").write(str(b.id))`,
        ).catch((e) => console.log(`    ${String(e).slice(0, 300)}`));
        const ladderBranch = existsSync(ladderFile) ? readFileSync(ladderFile, 'utf8').trim() : '';
        const openEvals = async (page) => {
          await page.goto(`${UI}/branch-meetings?tab=evals`);
          await page.getByTestId('ev-tab').waitFor({ timeout: 15000 }).catch(() => undefined);
          const picker = page.getByTestId('ev-branch');
          if (await picker.isVisible({ timeout: 3000 }).catch(() => false)) await picker.selectOption(ladderBranch).catch(() => undefined);
        };
        const evaluate = async (page, row) => {
          await row.waitFor({ timeout: 15000 }).catch(() => undefined);
          const name = (await row.getAttribute('data-name').catch(() => null)) ?? '';
          await row.getByTestId('ev-open').click({ timeout: 10000 }).catch(() => undefined);
          for (const key of ['attendance', 'quality', 'delivery', 'teamwork', 'conduct']) {
            await page.getByTestId(`ev-score-${key}`).fill('90', { timeout: 10000 }).catch(() => undefined);
          }
          await page.getByTestId('ev-notes').fill('إدارة منضبطة للفرع').catch(() => undefined);
          await page.getByTestId('ev-submit').click({ timeout: 10000 }).catch(() => undefined);
          await page.locator(`[data-testid="ev-row"][data-name="${name}"] [data-testid="ev-status"]`)
            .filter({ hasNotText: 'مسودة' }).first().waitFor({ timeout: 15000 }).catch(() => undefined);
          return name;
        };
        const rp = mohamed2.page;
        await openEvals(rp);
        const rmTitle = (await rp.getByTestId('ev-mine').locator('h3').innerText({ timeout: 15000 }).catch(() => '')).trim();
        const mgrName = await evaluate(rp, rp.locator('[data-testid="ev-row"][data-kind="manager"]').first());
        await openEvals(xp);
        const xReview = xp.locator(`[data-testid="ev-review-row"][data-name="${mgrName}"]`).first();
        const xLabel = await xReview.innerText({ timeout: 15000 }).catch(() => '');
        await xReview.getByTestId('ev-approve').click({ timeout: 10000 }).catch(() => undefined);
        await xReview.getByTestId('ev-approve').waitFor({ state: 'detached', timeout: 10000 }).catch(() => undefined);
        const xTitle = (await xp.getByTestId('ev-mine').locator('h3').innerText({ timeout: 15000 }).catch(() => '')).trim();
        const rmName = await evaluate(xp, xp.locator('[data-testid="ev-row"]', { hasText: 'محمد الشهري' }).first());
        const ladderDb = await runPython(
          'from apps.branch_meetings.models import EmployeeEvaluation as E; ' +
            'm = E.objects.get(evaluator__username="mohamed", kind="manager"); ' +
            'assert m.status == "approved" and m.approved_by.username == "archivist", (m.status, m.approved_by_id); ' +
            'r = E.objects.get(employee__username="mohamed", kind="regional"); ' +
            'assert r.status == "approved" and r.evaluator.username == "archivist" and r.approved_by_id == r.evaluator_id, r.status',
        ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
        if (!ladderDb) console.log(`    لقطة: ${await shot(archivist, 'eval-ladder')}`);
        check('تقييم الإدارة: الإقليمي يقيّم مدير الفرع والتنفيذي يعتمده، والتنفيذي يقيّم الإقليمي فيبقى نهائي على طول',
          Boolean(ladderBranch && mgrName && rmName) && (rmTitle.includes('تقييم مدير الفرع') || rmTitle.includes('تقييماتك')) && xLabel.includes('قيّمه المدير الإقليمي')
            && xTitle.includes('المديرين الإقليميين') && ladderDb,
          `branch=${Boolean(ladderBranch)} mgr=${mgrName} rm=${rmName} rmTitle=${rmTitle} xLabel=${xLabel.slice(0, 80)} xTitle=${xTitle} db=${ladderDb}`);
      }
      // «إنذار وخصم التعميم» (2026-12-31): خانة النشر ظاهرة للناشر؛ تعميم بإنذار/خصم عدّت مهلته، فاللي ما أقرّوش
      // اتعلّموا، والمدير التنفيذي يختار واحد منهم ويقرر «خصم يومين».
      {
        await mp.goto(`${UI}/announcements/new`);
        const penaltyBox = await mp.getByTestId('ann-penalty').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        const annFile = path.join(ARTIFACTS, 'penalty-ann-id.txt');
        const made = await runPython(
          'import uuid; from datetime import timedelta; from django.utils import timezone; from apps.accounts.models import User; ' +
            'from apps.org.models import Branch; from apps.announcements import services as S; from apps.announcements.models import Announcement; ' +
            'a, _ = S.publish(publisher=User.objects.get(username="manager"), target_type="branch", target_id=Branch.objects.get(code="RYD").id, ' +
            'user_ids=[], priority="normal", requires_ack=True, ack_due_at=timezone.now() + timedelta(hours=1), ack_penalty=True, ' +
            'membership_id=None, client_ref=uuid.uuid4(), title="تعميم البصمة", body="الالتزام بالبصمة يوميًا"); ' +
            'Announcement.objects.filter(id=a.id).update(ack_due_at=timezone.now() - timedelta(minutes=1)); ' +
            'assert S.mark_overdue() >= 1; ' +
            `open(r"${annFile}", "w").write(str(a.id))`,
        ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
        const { readFileSync } = await import('node:fs');
        const penaltyId = made ? readFileSync(annFile, 'utf8').trim() : '-';
        await xp.goto(`${UI}/announcements/${penaltyId}`);
        const vRow = xp.getByTestId('violation-row').first();
        await vRow.waitFor({ timeout: 15000 }).catch(() => undefined);
        const vName = (await vRow.getAttribute('data-name').catch(() => null)) ?? '';
        await vRow.locator('input[type="checkbox"]').check().catch(() => undefined);
        await xp.getByTestId('violation-choice').selectOption('deduction').catch(() => undefined);
        await xp.getByTestId('violation-days').fill('2').catch(() => undefined);
        await xp.getByTestId('violation-apply').click({ timeout: 10000 }).catch(() => undefined);
        const decided = await xp.locator('[data-testid="violation-row"]', { hasText: 'خصم 2' }).first()
          .waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        const vDb = await runPython(
          'from apps.announcements.models import AnnouncementRecipient as R; from apps.notifications.models import Notification as N; ' +
            `r = R.objects.get(announcement_id=${JSON.stringify(penaltyId)}, decision="deduction"); ` +
            'assert r.decision_days == 2 and r.decided_by.username == "archivist"; ' +
            'assert N.objects.filter(user=r.user, kind="announcement_ack_decision").exists() and N.objects.filter(user=r.user, kind="announcement_ack_overdue").exists()',
        ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
        if (!decided) console.log(`    لقطة: ${await shot(archivist, 'announcement-penalty')}`);
        check('إنذار وخصم التعميم: خانة «يترتب عليه إنذار/خصم» عند النشر، واللي ما أقرّش بعد المهلة يظهر في «المخالفون»، والمدير التنفيذي يقرر «خصم يومين» فيوصله إشعار',
          penaltyBox && made && Boolean(vName) && decided && vDb,
          `box=${penaltyBox} made=${made} name=${vName} decided=${decided} db=${vDb}`);

        // «تقرير مخالفات التعاميم» (2027-01-02): المدير التنفيذي ينزّل Excel الشهر اللي فيه موعد الإقرار،
        // وفيه الموظف اللي اتخصم منه يومين.
        const monthFile = path.join(ARTIFACTS, 'penalty-month.txt').replace(/\\/g, '/');
        await runPython(
          'from django.utils import timezone; from apps.announcements.models import Announcement as A; ' +
            `a = A.objects.get(id=${JSON.stringify(penaltyId)}); ` +
            `open(${JSON.stringify(monthFile)}, "w").write(timezone.localtime(a.ack_due_at).strftime("%Y-%m"))`,
        ).catch(() => undefined);
        const penaltyMonth = existsSync(monthFile) ? readFileSync(monthFile, 'utf8').trim() : '';
        await xp.goto(`${UI}/announcements`);
        await xp.getByRole('tab', { name: 'متابعة التعاميم' }).click({ timeout: 15000 }).catch(() => undefined);
        await xp.locator('#violations-month').fill(penaltyMonth, { timeout: 15000 }).catch(() => undefined);
        const [dl] = await Promise.all([
          xp.waitForEvent('download', { timeout: 20000 }).catch(() => null),
          xp.getByTestId('violations-report-download').click({ timeout: 10000 }).catch(() => undefined),
        ]);
        const xlsx = path.join(ARTIFACTS, 'violations.xlsx').replace(/\\/g, '/');
        if (dl) await dl.saveAs(xlsx).catch(() => undefined);
        const reportOk = Boolean(dl) && await runPython(
          'from openpyxl import load_workbook; from apps.announcements.models import AnnouncementRecipient as R; ' +
            `r = R.objects.get(announcement_id=${JSON.stringify(penaltyId)}, decision="deduction"); ` +
            `wb = load_workbook(${JSON.stringify(xlsx)}); ` +
            'rows = {row[1]: row for row in wb["ملخص الموظفين"].iter_rows(min_row=4, values_only=True)}; ' +
            'row = rows[r.user.username]; assert row[9] == 1 and row[10] == 2, row; ' +
            'd = [x for x in wb["التفاصيل"].iter_rows(min_row=4, values_only=True) if x[5] == r.user.username]; ' +
            'assert d and d[0][9] == "خصم" and d[0][10] == 2, d',
        ).then(() => true).catch((e) => { console.log(`    ${String(e).slice(0, 300)}`); return false; });
        check('تقرير مخالفات التعاميم: المدير التنفيذي ينزّل Excel الشهر، وفيه مين اتخصم منه وكام يوم',
          Boolean(penaltyMonth) && reportOk, `month=${penaltyMonth} file=${Boolean(dl)} ok=${reportOk}`);
      }

      // «الحركات الصغيرة» (2027-01-02): التبويبات بخط منزلق وأسهم، مفتاح التبديل بالنقر وSpace، هيكل التحميل
      // ثم المحتوى (ولو الطلب فشل: «إعادة المحاولة» مش هيكل شغال)، والزرار بيقول «جارٍ …» ومايتدسش مرتين.
      {
        // 1) التبويبات
        await xp.setViewportSize({ width: 1280, height: 900 });
        await xp.goto(`${UI}/announcements`);
        const tabs = xp.getByRole('tablist', { name: 'أقسام التعاميم' });
        await tabs.waitFor({ timeout: 15000 }).catch(() => undefined);
        const selected = async () => (await tabs.locator('[role="tab"][aria-selected="true"]').innerText().catch(() => '')).trim();
        const lineFits = async () => {
          await xp.waitForTimeout(350);
          const t = await tabs.locator('[role="tab"][aria-selected="true"]').boundingBox().catch(() => null);
          const l = await tabs.getByTestId('tab-line').boundingBox().catch(() => null);
          return Boolean(t && l && Math.abs(t.x - l.x) < 2 && Math.abs(t.width - l.width) < 2);
        };
        // «متابعة التعاميم» بيظهر بعد ما صلاحيات التعاميم توصل.
        await tabs.getByRole('tab', { name: 'متابعة التعاميم' }).waitFor({ timeout: 15000 }).catch(() => undefined);
        const first = await selected();
        await tabs.getByRole('tab', { name: 'الواردة إليّ' }).focus().catch(() => undefined);
        await xp.keyboard.press('ArrowLeft');
        const afterArrow = await selected();
        const focusedTab = await xp.evaluate(() => document.activeElement?.getAttribute('aria-selected')).catch(() => null);
        await xp.keyboard.press('End');
        const afterEnd = await selected();
        const fitEnd = await lineFits();
        await xp.keyboard.press('Home');
        const afterHome = await selected();
        await tabs.getByRole('tab', { name: 'التي أصدرتُها' }).click().catch(() => undefined);
        const fitClick = await lineFits();
        await xp.setViewportSize({ width: 390, height: 844 });
        const fitNarrow = await lineFits();
        await xp.setViewportSize({ width: 1280, height: 900 });
        check('التبويبات: الخط بيتزحلق للتبويب المفتوح وعلى مقاسه (حتى لو الشاشة ضاقت)، والأسهم وHome/End بتنقل (← التالي في العربي)',
          first === 'الواردة إليّ' && afterArrow === 'التي أصدرتُها' && focusedTab === 'true' && afterEnd === 'متابعة التعاميم'
            && afterHome === 'الواردة إليّ' && fitEnd && fitClick && fitNarrow,
          `first=${first} arrow=${afterArrow} focus=${focusedTab} end=${afterEnd} home=${afterHome} fit=${fitEnd}/${fitClick}/${fitNarrow}`);

        // 2) مفتاح التبديل
        await mp.goto(`${UI}/announcements/new`);
        const sw = mp.getByRole('switch', { name: 'عدم الإقرار في المهلة يترتب عليه إنذار/خصم' });
        await sw.waitFor({ timeout: 15000 }).catch(() => undefined);
        const v0 = await sw.getAttribute('aria-checked').catch(() => null);
        await sw.click().catch(() => undefined);
        const v1 = await sw.getAttribute('aria-checked').catch(() => null);
        const tick = await sw.locator('svg').count().catch(() => -1);
        await sw.focus().catch(() => undefined);
        await mp.keyboard.press('Space');
        const v2 = await sw.getAttribute('aria-checked').catch(() => null);
        await mp.keyboard.press('Tab');
        const movedOn = await mp.evaluate(() => document.activeElement?.getAttribute('role') !== 'switch').catch(() => false);
        const h = (await sw.boundingBox().catch(() => null))?.height ?? 0;
        check('مفتاح التبديل: role="switch" باسمه، النقر بيقلبه وعليه ✓ (مش لون بس)، وSpace بيرجّعه، وTab بيكمّل، وارتفاعه ≥ 44',
          v0 === 'false' && v1 === 'true' && tick === 1 && v2 === 'false' && movedOn && h >= 44,
          `v=${v0}/${v1}/${v2} tick=${tick} tab=${movedOn} h=${h}`);

        // 3) هيكل التحميل، ثم الفشل و«إعادة المحاولة»
        const isList = (url) => /\/api\/v1\/correspondences\/\?/.test(url) && url.includes('folder=');
        const slow = async (route) => {
          if (route.request().method() === 'GET' && isList(route.request().url())) await new Promise((r) => setTimeout(r, 1500));
          return route.continue();
        };
        await xp.route(/\/api\/v1\/correspondences\//, slow);
        await xp.goto(`${UI}/mail/inbox`);
        const skel = xp.getByRole('status', { name: 'جارٍ تحميل الرسائل' });
        const skelShown = await skel.waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
        await skel.waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
        const skelGone = (await skel.count().catch(() => 1)) === 0;
        await xp.unroute(/\/api\/v1\/correspondences\//, slow);
        const errorsBefore = xp.errors.length;
        const broken = (route) => (route.request().method() === 'GET' && isList(route.request().url())
          ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'عطل مؤقت في الخادم' }) })
          : route.continue());
        await xp.route(/\/api\/v1\/correspondences\//, broken);
        await xp.goto(`${UI}/mail/sent`);
        const failed = await xp.getByTestId('load-error').waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
        const noSkel = (await xp.getByTestId('skeleton').count().catch(() => 1)) === 0;
        await xp.unroute(/\/api\/v1\/correspondences\//, broken);
        await xp.getByTestId('load-retry').click({ timeout: 5000 }).catch(() => undefined);
        const recovered = await xp.getByTestId('load-error').waitFor({ state: 'detached', timeout: 15000 }).then(() => true).catch(() => false);
        // الـ500 ده احنا اللي عاملينه، مش خطأ في الواجهة.
        xp.errors.splice(errorsBefore, xp.errors.length - errorsBefore,
          ...xp.errors.slice(errorsBefore).filter((e) => !e.includes('500 (Internal Server Error)')));
        check('هيكل التحميل: «جارٍ تحميل الرسائل» بشكل الصفوف وبعدين المحتوى؛ ولو الطلب فشل: الرسالة و«إعادة المحاولة» مش هيكل شغال',
          skelShown && skelGone && failed && noSkel && recovered,
          `shown=${skelShown} gone=${skelGone} failed=${failed} noSkel=${noSkel} recovered=${recovered}`);

        // 4) الزرار وهو شغال
        const slowXlsx = async (route) => { await new Promise((r) => setTimeout(r, 1500)); return route.continue(); };
        await xp.route(/\/announcements\/violations-report\//, slowXlsx);
        await xp.goto(`${UI}/announcements`);
        await xp.getByRole('tab', { name: 'متابعة التعاميم' }).click({ timeout: 15000 }).catch(() => undefined);
        await xp.locator('#violations-month').fill(new Date().toISOString().slice(0, 7), { timeout: 15000 }).catch(() => undefined);
        const dlBtn = xp.getByTestId('violations-report-download');
        const w0 = (await dlBtn.boundingBox().catch(() => null))?.width ?? 0;
        let xlsxCalls = 0;
        const countXlsx = (req) => { if (req.url().includes('/violations-report/')) xlsxCalls += 1; };
        xp.on('request', countXlsx);
        const dl2 = xp.waitForEvent('download', { timeout: 20000 }).catch(() => null);
        await dlBtn.click().catch(() => undefined);
        await dlBtn.click({ force: true, timeout: 1000 }).catch(() => undefined); // دوسة تانية وهو شغال
        const busyText = (await dlBtn.innerText().catch(() => '')).trim();
        const busyOff = await dlBtn.isDisabled().catch(() => false);
        const w1 = (await dlBtn.boundingBox().catch(() => null))?.width ?? 0;
        const gotFile = Boolean(await dl2);
        const backText = (await dlBtn.innerText({ timeout: 5000 }).catch(() => '')).trim();
        xp.off('request', countXlsx);
        await xp.unroute(/\/announcements\/violations-report\//, slowXlsx);
        check('الزرار وهو شغال: «جارٍ تجهيز الملف…» ومقفول ومابيصغرش، ودوستين = طلب واحد، وبعدها يرجع زي ما كان',
          busyText.includes('جارٍ تجهيز الملف') && busyOff && w1 >= w0 - 1 && xlsxCalls === 1 && gotFile && backText.includes('تنزيل Excel'),
          `busy=${busyText} off=${busyOff} w=${w0}→${w1} calls=${xlsxCalls} file=${gotFile} back=${backText}`);
      }
    }

    section('9) أخطاء الـConsole');
    for (const dev of [ahmed, mohamed2, manager, archivist, sara]) {
      check(`${dev.username}: لا أخطاء JavaScript`, dev.page.errors.length === 0, dev.page.errors.slice(0, 3).join(' | '));
    }
  } finally {
    await browser.close();
  }
}

try {
  await main();
} catch (err) {
  console.log(`\nتوقف: ${err.message}`);
  results.push({ name: 'اكتمال السيناريو', ok: false });
}
teardown();
const failed = results.filter((r) => !r.ok);
if (failed.length) {
  const tb = serverLog.findIndex((l) => l.includes('Traceback'));
  if (tb >= 0) console.log(`\n--- server traceback ---\n${serverLog.slice(tb, tb + 60).join('\n')}`);
  const errs = serverLog.filter((l) => /" 5\d\d |Internal Server Error|Exception|Error:/.test(l)).slice(-15);
  if (errs.length) console.log(`\n--- server errors ---\n${errs.join('\n')}`);
}
console.log(`\n${failed.length === 0 ? 'PASS' : 'FAIL'} [ui-smoke] — ${results.length - failed.length}/${results.length} (لقطات: ${ARTIFACTS})`);
process.exitCode = failed.length === 0 && results.length > 0 ? 0 : 1;
