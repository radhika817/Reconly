import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { signIn } from './support/auth';
import { loadE2eFixtures } from './support/fixtures';

test.describe('UI Accessibility, Reflow & Focus Ring Sweep', () => {
  test('every main route passes axe (zero serious/critical), 320/375/768 reflow, and visible first-tab focus', async ({
    page,
  }) => {
    const fixtures = loadE2eFixtures();
    const orgId = fixtures.orgId;

    // Public & design-system routes
    const publicRoutes = ['/sign-in', '/design'];
    for (const route of publicRoutes) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(route, { waitUntil: 'networkidle' });

      const axe = await new AxeBuilder({ page }).analyze();
      const severe = axe.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      expect(severe, `Axe serious/critical on ${route}`).toEqual([]);

      await page.keyboard.press('Tab');
      const hasFocusRing = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return false;
        const style = window.getComputedStyle(el);
        const hasOutline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
        const hasShadow = style.boxShadow !== 'none';
        return hasOutline || hasShadow;
      });
      expect(hasFocusRing, `Visible focus ring on first tab stop of ${route}`).toBe(true);

      for (const width of [320, 375, 768]) {
        await page.setViewportSize({ width, height: 812 });
        const overflowInfo = await page.evaluate((w) => {
          const sw = document.documentElement.scrollWidth;
          const cw = document.documentElement.clientWidth;
          if (sw <= cw) return null;
          const offenders = Array.from(document.querySelectorAll('*'))
            .filter((el) => {
              if (el.closest('[role="region"]') && el.getAttribute('role') !== 'region') return false;
              const r = el.getBoundingClientRect();
              return r.right > w + 1;
            })
            .slice(0, 5)
            .map((el) => `${el.tagName}.${el.className.toString().slice(0, 60)} (right=${Math.round(el.getBoundingClientRect().right)})`);
          return { sw, cw, offenders };
        }, width);
        expect(overflowInfo, `Horizontal overflow at ${width}px on ${route}`).toBeNull();
      }
    }

    // Authenticated analyst routes
    await page.setViewportSize({ width: 1280, height: 800 });
    await signIn(page, 'analyst@acme.test');

    const analystRoutes = [
      `/orgs/${orgId}/overview`,
      `/orgs/${orgId}/imports`,
      `/orgs/${orgId}/imports/${fixtures.previewedBatchId}`,
      `/orgs/${orgId}/transactions`,
      `/orgs/${orgId}/reconciliation`,
      `/orgs/${orgId}/reconciliation/${fixtures.runId}`,
      `/orgs/${orgId}/exceptions`,
      `/orgs/${orgId}/exceptions/${fixtures.inInvestigationExceptionId}`,
      `/orgs/${orgId}/reports`,
      `/orgs/${orgId}/rules`,
    ];

    for (const route of analystRoutes) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(route, { waitUntil: 'networkidle' });

      const axe = await new AxeBuilder({ page }).analyze();
      const severe = axe.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      expect(severe, `Axe serious/critical on ${route}`).toEqual([]);

      await page.keyboard.press('Tab');
      const hasFocusRing = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return false;
        const style = window.getComputedStyle(el);
        const hasOutline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
        const hasShadow = style.boxShadow !== 'none';
        return hasOutline || hasShadow;
      });
      expect(hasFocusRing, `Visible focus ring on first tab stop of ${route}`).toBe(true);

      for (const width of [320, 375, 768]) {
        await page.setViewportSize({ width, height: 812 });
        const overflowInfo = await page.evaluate((w) => {
          const sw = document.documentElement.scrollWidth;
          const cw = document.documentElement.clientWidth;
          if (sw <= cw) return null;
          const offenders = Array.from(document.querySelectorAll('*'))
            .filter((el) => {
              if (el.closest('[role="region"]') && el.getAttribute('role') !== 'region') return false;
              const r = el.getBoundingClientRect();
              return r.right > w + 1;
            })
            .slice(0, 5)
            .map((el) => `${el.tagName}.${el.className.toString().slice(0, 60)} (right=${Math.round(el.getBoundingClientRect().right)})`);
          return { sw, cw, offenders };
        }, width);
        expect(overflowInfo, `Horizontal overflow at ${width}px on ${route}`).toBeNull();
      }
    }
  });
});

