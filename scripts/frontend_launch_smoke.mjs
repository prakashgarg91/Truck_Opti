import fs from 'node:fs/promises';
import path from 'node:path';
import dns from 'node:dns/promises';
import { chromium } from 'playwright';
import { isPlaceholder, shouldRunEmailOtpFallback, shouldRunSupabaseHealthCheck } from './production_config_policy.mjs';

const BASE_URL = process.env.PUBLIC_APP_URL || 'https://www.truckopti.in';
const SUPABASE_URL = process.env.SUPABASE_PUBLIC_URL || '';
const OUTPUT_PATH = path.join('logs', 'frontend_launch_smoke_report.json');

const PUBLIC_ROUTES = [
  { path: '/', expectedTitle: 'TruckOpti: Load Planning and Dispatch' },
  { path: '/pricing', expectedTitle: 'Pricing' },
  { path: '/terms', expectedTitle: 'Terms of Service' },
  { path: '/privacy', expectedTitle: 'Privacy Policy' },
  { path: '/contact', expectedTitle: 'Contact Us' },
  { path: '/login', expectedTitle: 'Welcome Back' },
  { path: '/signup', expectedTitle: 'Sign Up' },
  { path: '/forgot-password', expectedTitle: 'Forgot Password' },
  { path: '/reset-password', expectedTitle: 'Set New Password' },
  { path: '/payment/callback', expectedTitle: 'Payment Status', forbiddenBodyTexts: ['Invalid payment callback', 'Payment Failed'] },
  // Deliberate redirect (App.tsx): /payment/success forwards to /subscription,
  // which bounces a signed-out visitor to the login card; the real provider
  // callback target above stays public.
  { path: '/payment/success', expectedTitle: 'Welcome Back', expectedFinalUrlIncludes: '/login' },
  { path: '/subscription', expectedTitle: 'Welcome Back', expectedFinalUrlIncludes: '/login' },
];

// TO-123: every login surface must render its own honest state. The method
// combination matrix itself is covered by unit tests (env flags are baked at
// build time); the browser sweep proves each surface at both required
// viewports on the actually-built configuration.
const LOGIN_SURFACES = [
  { path: '/login', label: 'default', expectedTitle: 'Welcome Back' },
  { path: '/login?mode=driver', label: 'driver', expectedTitle: 'Driver Login' },
  { path: '/login?mode=agency', label: 'agency', expectedTitle: 'Agency Login' },
  { path: '/login?mode=office', label: 'office', expectedTitle: 'Office Login' },
  { path: '/login?mode=partner', label: 'partner', expectedTitle: 'Partner Login' },
];

const SURFACE_VIEWPORTS = [
  { label: 'mobile-390x844', width: 390, height: 844 },
  { label: 'desktop-1280x900', width: 1280, height: 900 },
];

// No login surface may suggest an unavailable method or leak developer copy.
const LOGIN_FORBIDDEN_TEXTS = ['VITE_', 'needs setup', 'in this environment', 'Application Error'];

const PROTECTED_ROUTES = [
  '/dashboard',
  '/packing',
  '/routes',
  '/tracking',
  '/booking/new',
  '/profile',
  '/management',
  '/management/trucks',
  '/management/cartons',
  '/management/customers',
  '/sale-orders',
  '/invoice/test-shipment',
  '/settings/company',
  '/history',
  '/checkout',
  '/driver/dashboard',
  '/driver/trip/test-job',
  '/driver/earnings',
  '/driver/history',
  '/driver/profile',
  '/agency/dashboard',
  '/agency/fleet',
  '/agency/jobs',
  '/agency/billing',
  '/agency/drivers',
  '/agency/rates',
  '/agency/profile',
  '/admin',
  '/admin/drivers',
  '/admin/drivers/test-driver',
  '/admin/agencies',
  '/admin/payouts',
  '/admin/contact',
  '/admin/users',
  '/admin/subscriptions',
];

function getSupabaseHostname() {
  try {
    return new URL(SUPABASE_URL).hostname;
  } catch {
    return null;
  }
}

function attachSignals(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const failedResponses = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  page.on('pageerror', (error) => {
    pageErrors.push(String(error));
  });

  page.on('response', (response) => {
    if (response.status() >= 400) {
      failedResponses.push({
        url: response.url(),
        status: response.status(),
        method: response.request().method(),
      });
    }
  });

  return { consoleErrors, pageErrors, failedResponses };
}

async function closeContextSafely(context) {
  try {
    await context.close();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/Failed to find context|Target closed|Browser has been closed/i.test(message)) {
      throw error;
    }
  }
}

async function closeBrowserSafely(browser) {
  try {
    await browser.close();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/Target closed|Browser has been closed|Connection closed/i.test(message)) {
      throw error;
    }
  }
}

async function waitForBodyText(page, texts, timeout = 10000) {
  await page.waitForFunction(
    (candidateTexts) => candidateTexts.some((text) => document.body?.innerText.includes(text)),
    texts,
    { timeout }
  );

  const bodyText = await page.locator('body').innerText();
  return texts.find((text) => bodyText.includes(text)) ?? null;
}

async function resetSession(page, context) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.evaluate(async () => {
    localStorage.clear();
    sessionStorage.clear();
    const registrations = await navigator.serviceWorker.getRegistrations();
    for (const registration of registrations) {
      await registration.unregister();
    }
  });
  await context.clearCookies();
}

async function collectPublicRouteResult(browser, route) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const signals = attachSignals(page);

  try {
    await resetSession(page, context);
    await page.goto(`${BASE_URL}${route.path}${route.path.includes('?') ? '&' : '?'}fresh=${Date.now()}`, {
      waitUntil: 'networkidle',
      timeout: 45000,
    });

    const title = await page.title();
    const appErrorCount = await page.getByText('Application Error').count();
    const bodyText = await page.locator('body').innerText().catch(() => '');
    const containsForbiddenText = (route.forbiddenBodyTexts || []).some((text) => bodyText.includes(text));

    return {
      kind: 'public-route',
      ...route,
      finalUrl: page.url(),
      title,
      containsForbiddenText,
      passed:
        title.includes(route.expectedTitle) &&
        (!route.expectedFinalUrlIncludes || page.url().includes(route.expectedFinalUrlIncludes)) &&
        appErrorCount === 0 &&
        !containsForbiddenText &&
        signals.consoleErrors.length === 0 &&
        signals.pageErrors.length === 0 &&
        signals.failedResponses.length === 0,
      appErrorCount,
      consoleErrors: signals.consoleErrors,
      pageErrors: signals.pageErrors,
      failedResponses: signals.failedResponses,
    };
  } finally {
    await closeContextSafely(context);
  }
}

async function collectLoginSurfaceResult(browser, surface, viewport) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: viewport.width, height: viewport.height },
  });
  const page = await context.newPage();
  const signals = attachSignals(page);

  try {
    await resetSession(page, context);
    await page.goto(`${BASE_URL}${surface.path}${surface.path.includes('?') ? '&' : '?'}fresh=${Date.now()}`, {
      waitUntil: 'networkidle',
      timeout: 45000,
    });

    const title = await page.title();
    const bodyText = await page.locator('body').innerText().catch(() => '');
    const forbiddenText = LOGIN_FORBIDDEN_TEXTS.find((text) => bodyText.includes(text)) ?? null;

    const screenshotPath = path.join('logs', 'auth-surface-smoke', `login-${surface.label}-${viewport.label}.png`);
    await fs.mkdir(path.dirname(screenshotPath), { recursive: true });
    await page.screenshot({ path: screenshotPath, fullPage: true });

    return {
      kind: 'login-surface',
      path: surface.path,
      viewport: viewport.label,
      screenshot: screenshotPath,
      finalUrl: page.url(),
      title,
      forbiddenText,
      passed:
        title.includes(surface.expectedTitle) &&
        forbiddenText === null &&
        signals.consoleErrors.length === 0 &&
        signals.pageErrors.length === 0 &&
        signals.failedResponses.length === 0,
      consoleErrors: signals.consoleErrors,
      pageErrors: signals.pageErrors,
      failedResponses: signals.failedResponses,
    };
  } finally {
    await closeContextSafely(context);
  }
}

async function collectLocalWorkspaceEntryResult(browser, viewport) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: viewport.width, height: viewport.height },
  });
  const page = await context.newPage();
  const signals = attachSignals(page);

  try {
    await resetSession(page, context);
    await page.goto(`${BASE_URL}/login?fresh=${Date.now()}`, { waitUntil: 'networkidle', timeout: 45000 });

    const workspaceButton = page.getByRole('button', { name: 'Start using TruckOpti on this device' });
    const buttonCount = await workspaceButton.count();

    if (buttonCount === 0) {
      return {
        kind: 'login-local-workspace',
        path: '/login',
        viewport: viewport.label,
        skipped: true,
        skipReason: 'No local-workspace entry rendered (a cloud sign-in method is offered).',
        passed: signals.pageErrors.length === 0,
        consoleErrors: signals.consoleErrors,
        pageErrors: signals.pageErrors,
        failedResponses: signals.failedResponses,
      };
    }

    // Keyboard flow: Tab to the workspace entry and activate it with Enter.
    let focusedViaKeyboard = false;
    for (let tab = 0; tab < 25; tab += 1) {
      await page.keyboard.press('Tab');
      const activeText = await page.evaluate(() => document.activeElement?.textContent ?? '');
      if (activeText.includes('Start using TruckOpti on this device')) {
        focusedViaKeyboard = true;
        break;
      }
    }

    await page.keyboard.press('Enter');
    await page.waitForURL(/\/local-start/, { timeout: 15000 });

    return {
      kind: 'login-local-workspace',
      path: '/login',
      viewport: viewport.label,
      finalUrl: page.url(),
      focusedViaKeyboard,
      passed:
        focusedViaKeyboard &&
        page.url().includes('/local-start') &&
        signals.pageErrors.length === 0,
      consoleErrors: signals.consoleErrors,
      pageErrors: signals.pageErrors,
      failedResponses: signals.failedResponses,
    };
  } finally {
    await closeContextSafely(context);
  }
}

async function collectProtectedRouteResult(browser, routePath) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const signals = attachSignals(page);

  try {
    await resetSession(page, context);
    await page.goto(`${BASE_URL}${routePath}?fresh=${Date.now()}`, { waitUntil: 'networkidle', timeout: 45000 });

    const finalUrl = page.url();
    return {
      kind: 'protected-route',
      path: routePath,
      finalUrl,
      title: await page.title(),
      passed:
        finalUrl.includes('/login') &&
        signals.pageErrors.length === 0 &&
        signals.failedResponses.length === 0,
      consoleErrors: signals.consoleErrors,
      pageErrors: signals.pageErrors,
      failedResponses: signals.failedResponses,
    };
  } finally {
    await closeContextSafely(context);
  }
}

async function collectContactFallbackResult(browser) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await context.route('**/rest/v1/contact_inquiries*', (route) => route.abort('internetdisconnected'));

  const page = await context.newPage();
  const signals = attachSignals(page);

  try {
    await resetSession(page, context);
    await page.goto(`${BASE_URL}/contact?fresh=${Date.now()}`, { waitUntil: 'networkidle', timeout: 45000 });

    await page.getByPlaceholder('Your full name').fill('Launch Smoke');
    await page.getByPlaceholder('you@example.com').fill('launch-smoke@example.com');
    await page.locator('input[type="tel"]').first().fill('9876543210');
    await page.getByPlaceholder('How can we help you?').fill('Smoke test: verify graceful contact fallback.');
    await page.getByRole('button', { name: 'Send Message' }).click();

    const fallbackTexts = [
      'Contact service is currently unavailable.',
      'Unable to send your message right now. It has been saved here for retry.',
    ];

    const matchedFallbackText = await waitForBodyText(page, fallbackTexts);
    const hasCopySupportEmail = (await page.getByRole('button', { name: 'Copy support email' }).count()) > 0;
    const showsSupportEmail = (await page.getByText('Support email:').count()) > 0;

    return {
      kind: 'contact-fallback',
      path: '/contact',
      finalUrl: page.url(),
      title: await page.title(),
      matchedFallbackText,
      hasCopySupportEmail,
      showsSupportEmail,
      passed:
        (await page.getByText('Support is temporarily unreachable.').count()) > 0 &&
        matchedFallbackText !== null &&
        (await page.getByRole('button', { name: 'Retry send' }).count()) > 0 &&
        hasCopySupportEmail &&
        showsSupportEmail &&
        signals.pageErrors.length === 0,
      consoleErrors: signals.consoleErrors,
      pageErrors: signals.pageErrors,
      failedResponses: signals.failedResponses,
    };
  } finally {
    await closeContextSafely(context);
  }
}

async function collectAuthFallbackResult(browser) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await context.route('**/auth/v1/otp*', (route) => route.abort('internetdisconnected'));

  const page = await context.newPage();
  const signals = attachSignals(page);

  try {
    await resetSession(page, context);
    await page.goto(`${BASE_URL}/login?fresh=${Date.now()}`, { waitUntil: 'networkidle', timeout: 45000 });

    const emailTab = page.getByRole('button', { name: /^Email/ }).first();
    const emailChannelCount = await emailTab.count();

    if (!shouldRunEmailOtpFallback({ emailChannelCount })) {
      return {
        kind: 'auth-fallback',
        path: '/login',
        finalUrl: page.url(),
        title: await page.title(),
        skipped: true,
        skipReason: 'Email OTP is disabled in this environment.',
        passed: signals.pageErrors.length === 0,
        consoleErrors: signals.consoleErrors,
        pageErrors: signals.pageErrors,
        failedResponses: signals.failedResponses,
      };
    }

    await emailTab.click();
    await page.getByPlaceholder('your@email.com').fill('launch-smoke@example.com');
    const submitButton = page.getByRole('button', { name: /Send Email OTP|Get OTP/ });
    await submitButton.click();

    const fallbackTexts = [
      'Authentication service is currently unreachable. Please try again shortly or use Google sign-in if available.',
      'Unable to send email OTP right now. Please try again later or use Google sign-in.',
    ];

    const matchedFallbackText = await waitForBodyText(page, fallbackTexts);

    return {
      kind: 'auth-fallback',
      path: '/login',
      finalUrl: page.url(),
      title: await page.title(),
      matchedFallbackText,
      passed:
        matchedFallbackText !== null &&
        signals.pageErrors.length === 0,
      consoleErrors: signals.consoleErrors,
      pageErrors: signals.pageErrors,
      failedResponses: signals.failedResponses,
    };
  } finally {
    await closeContextSafely(context);
  }
}

async function collectDriverRegisterWizardResult(browser) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const signals = attachSignals(page);

  try {
    await resetSession(page, context);
    await page.goto(`${BASE_URL}/driver/register?fresh=${Date.now()}`, { waitUntil: 'networkidle', timeout: 45000 });

    const gateHeading = page.getByText('Log In To Start Driver Registration');
    const gateCta = page.getByRole('button', { name: 'Continue To Driver Login' });

    await gateHeading.waitFor({ timeout: 10000 });
    const sawGateHeading = (await gateHeading.count()) > 0;
    const sawGateCta = (await gateCta.count()) > 0;
    await gateCta.click();
    await page.waitForURL(/\/login\?mode=driver/, { timeout: 10000 });

    return {
      kind: 'driver-register-gate',
      path: '/driver/register',
      finalUrl: page.url(),
      title: await page.title(),
      passed:
        sawGateHeading &&
        sawGateCta &&
        page.url().includes('/login?mode=driver') &&
        signals.consoleErrors.length === 0 &&
        signals.pageErrors.length === 0 &&
        signals.failedResponses.length === 0,
      consoleErrors: signals.consoleErrors,
      pageErrors: signals.pageErrors,
      failedResponses: signals.failedResponses,
    };
  } finally {
    await closeContextSafely(context);
  }
}

async function collectAgencyRegisterWizardResult(browser) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const signals = attachSignals(page);

  try {
    await resetSession(page, context);
    await page.goto(`${BASE_URL}/agency/register?fresh=${Date.now()}`, { waitUntil: 'networkidle', timeout: 45000 });

    // Agency sign-up wave (2026-11-18): the gate now routes new owners through
    // signup first and keeps /login?mode=agency for existing logins.
    const gateHeading = page.getByText('Create A Login To Register Your Agency');
    const gateCta = page.getByRole('button', { name: 'Create Login To Continue' });

    await gateHeading.waitFor({ timeout: 10000 });
    const sawGateHeading = (await gateHeading.count()) > 0;
    const sawGateCta = (await gateCta.count()) > 0;
    await gateCta.click();
    await page.waitForURL(/\/signup/, { timeout: 10000 });

    return {
      kind: 'agency-register-gate',
      path: '/agency/register',
      finalUrl: page.url(),
      title: await page.title(),
      passed:
        sawGateHeading &&
        sawGateCta &&
        page.url().includes('/signup') &&
        signals.consoleErrors.length === 0 &&
        signals.pageErrors.length === 0 &&
        signals.failedResponses.length === 0,
      consoleErrors: signals.consoleErrors,
      pageErrors: signals.pageErrors,
      failedResponses: signals.failedResponses,
    };
  } finally {
    await closeContextSafely(context);
  }
}

async function collectAuthServiceHealth() {
  if (!shouldRunSupabaseHealthCheck(SUPABASE_URL)) {
    return {
      kind: 'auth-service',
      supabaseUrl: null,
      hostname: null,
      skipped: true,
      skipReason: !SUPABASE_URL
        ? 'SUPABASE_PUBLIC_URL is not configured for this local-first smoke run.'
        : isPlaceholder(SUPABASE_URL)
          ? 'SUPABASE_PUBLIC_URL is a placeholder value; treated as local-first (no backend configured).'
          : 'SUPABASE_PUBLIC_URL is not a valid https backend URL; treated as local-first.',
      passed: true,
    };
  }

  const hostname = getSupabaseHostname();
  const result = {
    kind: 'auth-service',
    supabaseUrl: SUPABASE_URL,
    hostname,
    passed: false,
  };

  if (!hostname) {
    return { ...result, error: 'Invalid SUPABASE_PUBLIC_URL' };
  }

  try {
    const addresses = await dns.lookup(hostname, { all: true });
    result.addresses = addresses.map((entry) => entry.address);
  } catch (error) {
    return {
      ...result,
      error: `DNS lookup failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  try {
    // The health response body is never logged; only its shape as a boolean.
    const response = await fetch(`${SUPABASE_URL}/auth/v1/health`, { method: 'GET', redirect: 'follow' });
    const body = await response.text();
    const reachableWithoutApiKey =
      (response.status === 401 || response.status === 403) &&
      /no api key|apikey/i.test(body);

    return {
      ...result,
      status: response.status,
      bodyIndicatesMissingApiKey: reachableWithoutApiKey,
      passed: response.ok || reachableWithoutApiKey,
    };
  } catch (error) {
    return {
      ...result,
      error: `Health request failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function main() {
  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  const browser = await chromium.launch({ headless: true });

  try {
    const results = [];

    for (const route of PUBLIC_ROUTES) {
      results.push(await collectPublicRouteResult(browser, route));
    }

    for (const viewport of SURFACE_VIEWPORTS) {
      for (const surface of LOGIN_SURFACES) {
        results.push(await collectLoginSurfaceResult(browser, surface, viewport));
      }
    }

    for (const routePath of PROTECTED_ROUTES) {
      results.push(await collectProtectedRouteResult(browser, routePath));
    }

    results.push(await collectContactFallbackResult(browser));
    results.push(await collectAuthFallbackResult(browser));
    results.push(await collectLocalWorkspaceEntryResult(browser, SURFACE_VIEWPORTS[0]));
    results.push(await collectDriverRegisterWizardResult(browser));
    results.push(await collectAgencyRegisterWizardResult(browser));
    results.push(await collectAuthServiceHealth());

    const passedChecks = results.filter((result) => result.passed).length;
    const failed = results.filter((result) => !result.passed);
    // Capability framing (TO-124): a smoke run without a configured backend is
    // a LOCAL-FIRST run. Its passing result is never a cloud-ready or
    // production-ready verdict; a configured backend whose health check fails
    // stays a failure so genuine cloud outages are never suppressed.
    const backendMode = shouldRunSupabaseHealthCheck(SUPABASE_URL) ? 'cloud' : 'local_first';
    const allPassed = failed.length === 0;
    const verdict = backendMode === 'local_first'
      ? 'local_first_smoke'
      : allPassed
        ? 'cloud_config_smoke_ok_pending_live_proof'
        : 'failed';
    const report = {
      baseUrl: BASE_URL,
      supabaseUrl: SUPABASE_URL || null,
      backendMode,
      verdict,
      note:
        backendMode === 'local_first'
          ? 'local-first smoke: a passing run is NOT a cloud-ready or production-ready verdict'
          : 'cloud smoke: passing proves browser + configured backend health only; live sign-in/payment proof is still required',
      timestamp: new Date().toISOString(),
      summary: {
        checks: results.length,
        passedChecks,
        failedChecks: results.length - passedChecks,
      },
      results,
    };

    await fs.writeFile(OUTPUT_PATH, JSON.stringify(report, null, 2), 'utf8');

    console.log(`Frontend launch smoke complete: ${OUTPUT_PATH}`);
    console.log(`Backend mode: ${backendMode} (verdict: ${verdict})`);
    console.log(`Checks run: ${results.length}`);
    console.log(`Passed checks: ${passedChecks}`);

    if (failed.length > 0) {
      for (const check of failed) {
        console.error(`[FAIL] ${check.kind} ${check.path || check.hostname || ''}`.trim());
      }
      process.exitCode = 1;
    }
  } finally {
    await closeBrowserSafely(browser);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
