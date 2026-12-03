import { jest } from '@jest/globals';

/**
 * 4.4.41 — an e-mail attached to an e-mail (Graph itemAttachment) is saved as a
 * .eml file from its MIME instead of being dropped (TP-14871, 2 Dec 2026).
 */

const MIME = 'From: a@example.com\r\nSubject: FW: Consulting Agreement\r\n\r\nHello';
let failItem = false;
const calls = [];

function fakeRequest(path) {
  const req = {
    responseType: (t) => { req._type = t; return req; },
    get: async () => {
      calls.push({ path, type: req._type });
      if (/\/attachments$/.test(path)) {
        return {
          value: [
            { '@odata.type': '#microsoft.graph.fileAttachment', name: 'image001.jpg', contentType: 'image/jpeg', size: 4, contentBytes: Buffer.from('jpeg').toString('base64'), isInline: true, contentId: '<img1>' },
            { '@odata.type': '#microsoft.graph.itemAttachment', id: 'ITEM1', name: 'FW: [EXT] Consulting Agreement (BGC / Eldorado)', size: 133168, isInline: false },
            { '@odata.type': '#microsoft.graph.referenceAttachment', name: 'Shared link', size: 10 },
          ],
        };
      }
      if (/\/attachments\/ITEM1\/\$value$/.test(path)) {
        if (failItem) throw new Error('ErrorItemNotFound');
        return new TextEncoder().encode(MIME).buffer;
      }
      return {};
    },
  };
  return req;
}

jest.unstable_mockModule('@azure/identity', () => ({ ClientSecretCredential: class {} }));
jest.unstable_mockModule('@microsoft/microsoft-graph-client', () => ({
  Client: { initWithMiddleware: () => ({ api: (p) => fakeRequest(p) }) },
}));
jest.unstable_mockModule('@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials/index.js', () => ({
  TokenCredentialAuthenticationProvider: class {},
}));
jest.unstable_mockModule('../src/config/index.js', () => ({
  default: { graph: { tenantId: 't', clientId: 'c', clientSecret: 's' } },
}));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { default: graphMailClient, attachedEmailFileName } = await import('../src/integrations/graphMailClient.js');

describe('attached e-mails', () => {
  beforeEach(() => { failItem = false; calls.length = 0; });

  it('saves an attached e-mail as a .eml file and still skips cloud links', async () => {
    const { files, skipped } = await graphMailClient.getMessageAttachments('patickets@x.ca', 'MSG1');
    const eml = files.find((f) => f.contentType === 'message/rfc822');
    expect(eml).toBeTruthy();
    expect(eml.name).toBe('FW_ [EXT] Consulting Agreement (BGC _ Eldorado).eml');
    expect(eml.buffer.toString('utf8')).toBe(MIME);
    expect(eml.isInline).toBe(false);
    expect(files.map((f) => f.name)).toContain('image001.jpg');
    expect(skipped).toEqual([{ name: 'Shared link', reason: 'not_a_file' }]);
    expect(calls.find((c) => c.path.endsWith('/attachments/ITEM1/$value')).type).toBe('arraybuffer');
  });

  it('reports an attached e-mail it cannot read instead of failing the rest', async () => {
    failItem = true;
    const { files, skipped } = await graphMailClient.getMessageAttachments('patickets@x.ca', 'MSG1');
    expect(files.map((f) => f.name)).toEqual(['image001.jpg']);
    expect(skipped).toContainEqual({ name: 'FW: [EXT] Consulting Agreement (BGC / Eldorado)', reason: 'item_unreadable' });
  });

  it('names the file after the subject', () => {
    expect(attachedEmailFileName('RE: Invoice 4/12 "final"')).toBe('RE_ Invoice 4_12 _final_.eml');
    expect(attachedEmailFileName('')).toBe('Attached e-mail.eml');
  });
});
