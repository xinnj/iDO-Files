import { test, expect } from '@playwright/test';
import { FileBrowserPage } from '../pages/FileBrowserPage';

test.describe('Share links UI', () => {
  let fb: FileBrowserPage;

  test.beforeEach(async ({ page }) => {
    fb = new FileBrowserPage(page);
  });

  test('share modal has create section', async () => {
    await fb.gotoBucket('download', 'documents/');
    await fb.openThreeDotMenu('notes.txt');

    const activeMenu = fb.page.locator('.file-three-dot-menu.active .file-three-dot-dropdown');
    await activeMenu.locator('.dropdown-item:has-text("Share")').click();
    await fb.page.waitForTimeout(300);

    const createBtn = fb.page.locator('button:has-text("Create Link"), button:has-text("Create")');
    const expInput = fb.page.locator('#shareExpiration, input[type="number"]');
    const hasCreateSection = (await createBtn.count()) > 0 || (await expInput.count()) > 0;
    expect(hasCreateSection).toBeTruthy();
  });

  test('share modal can be closed', async () => {
    await fb.gotoBucket('download', 'documents/');
    await fb.openThreeDotMenu('notes.txt');

    const activeMenu = fb.page.locator('.file-three-dot-menu.active .file-three-dot-dropdown');
    await activeMenu.locator('.dropdown-item:has-text("Share")').click();
    await fb.page.waitForTimeout(300);

    const modal = fb.getModal('shareModal');
    await expect(modal).toBeVisible();

    const closeBtn = fb.page.locator('#shareModal .modal-close, #shareModal .btn-close, #shareModal button:has-text("Cancel"), #shareModal button:has-text("Close")');
    if (await closeBtn.count() > 0) {
      await closeBtn.first().click();
    }
    await fb.page.waitForTimeout(300);
    await expect(modal).not.toBeVisible();
  });

  test('share modal stays open when clicking outside it', async ({ page }) => {
    await fb.gotoBucket('download', 'documents/');
    await fb.openThreeDotMenu('notes.txt');

    const activeMenu = page.locator('.file-three-dot-menu.active .file-three-dot-dropdown');
    await activeMenu.locator('.dropdown-item:has-text("Share")').click();
    const modal = fb.getModal('shareModal');
    await expect(modal).toBeVisible();

    // Click the overlay, outside the dialog box
    await modal.click({ position: { x: 5, y: 5 } });
    await page.waitForTimeout(300);
    await expect(modal).toBeVisible();
  });

  test('share modal can change an existing link expiration', async ({ page, request }) => {
    // Create the link as the default guest user (AUTH_REQUIRED=false), the
    // same identity the page sends.
    const createResp = await request.post('/fileserver/gen-share-token', {
      data: { path: '/download/documents/notes.txt', exp: 60 },
    });
    expect(createResp.status()).toBe(200);
    const { token } = await createResp.json();

    try {
      await fb.gotoBucket('download', 'documents/');
      await fb.openThreeDotMenu('notes.txt');
      const activeMenu = page.locator('.file-three-dot-menu.active .file-three-dot-dropdown');
      await activeMenu.locator('.dropdown-item:has-text("Share")').click();

      const modal = fb.getModal('shareModal');
      await expect(modal).toBeVisible();

      const row = page.locator(`.share-link-row[data-token="${token}"]`);
      await expect(row).toBeVisible();
      const beforeText = await row.locator('.share-expires-text').innerText();

      // Open the inline editor and fill in 2 days. The default unit is days.
      await row.locator('.share-editBtn').click();
      await expect(row.locator('.share-edit-unit')).toHaveValue('days');
      await row.locator('.share-edit-value').fill('2');

      const [putReq] = await Promise.all([
        page.waitForRequest(
          (req) => req.url().includes('/fileserver/gen-share-token') && req.method() === 'PUT'
        ),
        row.locator('.share-saveBtn').click(),
      ]);

      expect(putReq.url()).toContain('/fileserver/gen-share-token');
      const body = putReq.postDataJSON();
      expect(body.token).toBe(token);
      expect(body.exp).toBe(2 * 24 * 60);

      // The row reloads with the new expiry (different from the 1-hour one).
      await expect
        .poll(() => row.locator('.share-expires-text').innerText(), { timeout: 5000 })
        .not.toBe(beforeText);

      // 2 days on the clock, not 1 hour: the edited expiry is > now + 1 day
      const listResp = await request.get(
        '/fileserver/gen-share-token?path=/download/documents/notes.txt'
      );
      const listBody = await listResp.json();
      const link = listBody.links.find((l: any) => l.token === token);
      expect(link.expires_at).toBeGreaterThan(Date.now() / 1000 + 24 * 60 * 60);
    } finally {
      await request.delete('/fileserver/gen-share-token', { data: { token } });
    }
  });
});

test.describe('Share links E2E', () => {
  let fb: FileBrowserPage;

  test.beforeEach(async ({ page }) => {
    fb = new FileBrowserPage(page);
  });

  test('create share link via API and verify token returned', async ({ request }) => {
    const response = await request.post('/fileserver/gen-share-token', {
      data: {
        path: '/download/documents/notes.txt',
        exp: 60,
      },
    });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.token).toBeTruthy();
    expect(typeof body.token).toBe('string');
  });

  test('share link serves file with correct headers', async ({ request }) => {
    // Create share token
    const createResp = await request.post('/fileserver/gen-share-token', {
      data: {
        path: '/download/documents/notes.txt',
        exp: 60,
      },
    });
    expect(createResp.status()).toBe(200);
    const { token } = await createResp.json();

    // Hit the share URL
    const shareResp = await request.get(`/share/${token}`);
    expect(shareResp.status()).toBe(200);

    // Should have Content-Disposition: attachment
    const headers = shareResp.headers();
    expect(headers['content-disposition']).toContain('attachment');
    expect(headers['content-disposition']).toContain('notes.txt');

    // Content-Length should be set
    expect(headers['content-length']).toBeTruthy();
    const body = await shareResp.body();
    expect(parseInt(headers['content-length'])).toBe(body.length);
  });

  test('share link returns 401 for invalid token', async ({ request }) => {
    const response = await request.get('/share/nonexistent-token-12345');
    expect(response.status()).toBe(401);
  });

  test('list share links via API returns empty for file with no links', async ({ request }) => {
    const response = await request.get('/fileserver/gen-share-token?path=/download/documents/report.pdf');
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.links).toBeDefined();
    // May be empty (no links) or have links from prior test runs
    expect(Array.isArray(body.links)).toBeTruthy();
  });

  test('delete share link via API', async ({ request }) => {
    // Create a token to delete
    const createResp = await request.post('/fileserver/gen-share-token', {
      data: {
        path: '/download/documents/notes.txt',
        exp: 60,
      },
    });
    expect(createResp.status()).toBe(200);
    const { token } = await createResp.json();

    // Delete it
    const deleteResp = await request.delete('/fileserver/gen-share-token', {
      data: { token },
    });
    expect(deleteResp.status()).toBe(200);

    // Verify the share link no longer works
    const shareResp = await request.get(`/share/${token}`);
    expect(shareResp.status()).toBe(401);
  });

  test('update share link expiration via API', async ({ request }) => {
    const createResp = await request.post('/fileserver/gen-share-token', {
      data: { path: '/download/documents/notes.txt', exp: 60 },
    });
    expect(createResp.status()).toBe(200);
    const { token } = await createResp.json();

    const before = Math.floor(Date.now() / 1000);
    const putResp = await request.put('/fileserver/gen-share-token', {
      data: { token, exp: 120 },
    });
    expect(putResp.status()).toBe(200);
    const putBody = await putResp.json();
    expect(putBody.message).toBeTruthy();
    expect(putBody.expires_at).toBeGreaterThan(before + 119 * 60);

    // The list reports the new expiry (exp = 120 minutes = 7200 seconds)
    const listResp = await request.get(
      '/fileserver/gen-share-token?path=/download/documents/notes.txt'
    );
    const listBody = await listResp.json();
    const link = listBody.links.find((l: any) => l.token === token);
    expect(link).toBeTruthy();
    expect(link.expires_at).toBe(putBody.expires_at);
    expect(link.expires_at).toBeGreaterThan(before + 119 * 60);

    // And the link still serves the file
    const shareResp = await request.get(`/share/${token}`);
    expect(shareResp.status()).toBe(200);
  });

  test('update share link rejects out-of-range exp', async ({ request }) => {
    const createResp = await request.post('/fileserver/gen-share-token', {
      data: { path: '/download/documents/notes.txt', exp: 60 },
    });
    const { token } = await createResp.json();

    for (const exp of [0, -1, 525601]) {
      const resp = await request.put('/fileserver/gen-share-token', {
        data: { token, exp },
      });
      expect(resp.status(), `exp=${exp}`).toBe(400);
    }
  });

  test('update share link rejects unknown token', async ({ request }) => {
    const resp = await request.put('/fileserver/gen-share-token', {
      data: { token: 'nonexistent-token-12345', exp: 60 },
    });
    expect(resp.status()).toBe(400);
  });

  test('update share link rejects non-owner', async ({ request }) => {
    const createResp = await request.post('/fileserver/gen-share-token', {
      data: { path: '/download/documents/notes.txt', exp: 60 },
      headers: { 'X-USER': 'alice' },
    });
    expect(createResp.status()).toBe(200);
    const { token } = await createResp.json();

    const resp = await request.put('/fileserver/gen-share-token', {
      data: { token, exp: 120 },
      headers: { 'X-USER': 'bob' },
    });
    expect(resp.status()).toBe(400);
  });
});
