import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** Fails when axe finds a violation; `include` scopes the scan, `disableRules` must be listed in the PR with a reason. */
export async function expectNoAxeViolations(
  page: Page,
  options: { include?: readonly string[]; disableRules?: readonly string[] } = {},
): Promise<void> {
  let builder = new AxeBuilder({ page });
  for (const selector of options.include ?? []) builder = builder.include(selector);
  if (options.disableRules) builder = builder.disableRules([...options.disableRules]);
  const { violations } = await builder.analyze();
  expect(violations).toEqual([]);
}
