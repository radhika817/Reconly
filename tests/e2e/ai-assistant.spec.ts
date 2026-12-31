/**
 * Needs: Acme org and an exception id for the Exception Workspace (AI SSE responses are mocked via page.route).
 * Provided by: tests/e2e/support/seed-fixtures.ts (via globalSetup -> fixtures.json).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { signIn, signOut } from './support/auth';
import { loadE2eFixtures } from './support/fixtures';

async function assertNoBlockingAxe(page: import('@playwright/test').Page) {
  const axe = await new AxeBuilder({ page }).analyze();
  const blocking = axe.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(blocking, JSON.stringify(blocking, null, 2)).toEqual([]);
}

test.describe('Phase 6 Step 6c: Exception Workspace AI Assistant', () => {
  test('analyst asks suggested question, sees progress and answer with citations, opens prefilled Use as note dialog, passes axe; auditor sees no panel', async ({
    page,
  }) => {
    const fixtures = loadE2eFixtures();
    const acmeId = fixtures.orgId;
    const excId = fixtures.inInvestigationExceptionId;
    await signIn(page, 'analyst@acme.test');

    const sessionId = '30000000-0000-4000-8000-000000000001';
    const msgId = '50000000-0000-4000-8000-000000000001';
    let posted = false;

    const assistantMsg = {
      id: msgId,
      sessionId,
      role: 'assistant',
      status: 'complete',
      content: 'Demo scripted summary: MISSING_IN_BANK.',
      structured: {
        status: 'ok',
        answer: {
          summary: 'Gateway payment has no matching bank credit within the delay window.',
          findings: [
            {
              claim: 'Exception outcome is MISSING_IN_BANK.',
              evidence: [{ tool_call_id: 'tc-1', field: 'data.outcome' }],
            },
          ],
          possible_causes: [
            {
              cause: 'Settlement delayed beyond delay.maxDays.',
              likelihood: 'high',
              supporting_findings: [0],
            },
          ],
          next_steps: ['Verify gateway payout batch against bank statement.'],
          draft_note: 'Investigated MISSING_IN_BANK; awaiting bank settlement confirmation.',
          limitations: ['Generated from synthetic demo records only.'],
        },
        resolved_citations: [
          {
            finding_index: 0,
            tool_call_id: 'tc-1',
            field: 'data.outcome',
            value: 'MISSING_IN_BANK',
          },
        ],
        tool_calls: [
          { tool: 'get_exception_details', status: 'ok', toolCallId: 'tc-1', truncated: false },
        ],
        usage: { input_tokens: 140, output_tokens: 110 },
        model: 'demo-scripted',
        prompt_version: 'v1',
        latency_ms: 45,
      },
      model: 'demo-scripted',
      promptVersion: 'v1',
      inputTokens: 140,
      outputTokens: 110,
      latencyMs: 45,
      failureCode: null,
      createdAt: '2026-03-31T10:00:00.000Z',
      completedAt: '2026-03-31T10:00:01.000Z',
    };

    await page.route(`**/api/v1/orgs/${acmeId}/exceptions/${excId}/ai/messages*`, async (route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        posted = true;
        await new Promise((r) => setTimeout(r, 300));
        const sseBody =
          `event: started\ndata: ${JSON.stringify({ messageId: msgId })}\n\n` +
          `event: working\ndata: ${JSON.stringify({ elapsedSeconds: 1 })}\n\n` +
          `event: answer\ndata: ${JSON.stringify({ assistantMessage: assistantMsg })}\n\n`;
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
          body: sseBody,
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessionId: posted ? sessionId : null,
          items: posted ? [assistantMsg] : [],
          nextCursor: null,
        }),
      });
    });

    await page.goto(`/orgs/${acmeId}/exceptions/${excId}`);
    await expect(page.getByRole('heading', { name: 'AI suggestion' })).toBeVisible();

    await page.getByRole('button', { name: 'Why was this flagged?' }).click();
    await expect(page.getByText('Looking up the records…')).toBeVisible();
    await expect(page.getByText('Generated from synthetic demo records only.')).toBeVisible();
    await expect(page.getByRole('button', { name: /data\.outcome/ })).toBeVisible();

    await assertNoBlockingAxe(page);

    await page.getByRole('button', { name: 'Use as note' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('textarea')).toHaveValue(
      'Investigated MISSING_IN_BANK; awaiting bank settlement confirmation.',
    );
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await signOut(page);

    // Auditor sees no Assistant panel
    await signIn(page, 'auditor@acme.test');
    await page.goto(`/orgs/${acmeId}/exceptions/${excId}`);
    await expect(page.getByText('Expected versus observed')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'AI suggestion' })).toHaveCount(0);
  });
});

