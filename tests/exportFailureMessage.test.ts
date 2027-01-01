import { describe, expect, it } from 'vitest';
import { exportFailureMessage, exportNetworkMessage } from '@/app/notebook/notebookHelpers';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('export failure messages', () => {
  it("uses the server's own message when it sent one", async () => {
    expect(await exportFailureMessage(json(429, { error: 'Too many requests. Wait a moment and try again.' }), 'PDF')).toBe('Too many requests. Wait a moment and try again.');
  });

  it('says the server crashed, with the status, when the reply is empty or not JSON', async () => {
    const msg = await exportFailureMessage(new Response('', { status: 500 }), 'Word document');
    expect(msg).toContain('couldn’t make the Word document (error 500)');
    expect(await exportFailureMessage(new Response('<html>Bad gateway</html>', { status: 502 }), 'PDF')).toContain('(error 502)');
  });

  it('gives a next step for a lost session or a missing notebook', async () => {
    expect(await exportFailureMessage(new Response('', { status: 401 }), 'PDF')).toMatch(/Sign in again/);
    expect(await exportFailureMessage(new Response('', { status: 404 }), 'PDF')).toMatch(/Refresh the page/);
  });

  it('tells a dropped connection apart from a failed download', () => {
    expect(exportNetworkMessage('Word document', new TypeError('Failed to fetch'))).toMatch(/couldn’t be reached/);
    expect(exportNetworkMessage('PDF', new Error('quota'))).toMatch(/couldn’t be saved/);
  });
});
