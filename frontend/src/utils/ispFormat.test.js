import { describe, expect, test } from 'vitest';
import {
  findPhones, groupSites, isSecretName, parseSupport, quickLook, splitProvider, telHref, valueSegments,
} from './ispFormat';

// Emergency ISP information (QA 12-15 item 3). Synthetic values only.

describe('telHref / findPhones', () => {
  test.each([
    ['1-800-555-0199', 'tel:+18005550199'],
    ['1 (800) 555-0142', 'tel:+18005550142'],
    ['604-555-0101', 'tel:+16045550101'],
    ['+1 6045550101', 'tel:+16045550101'],
    ['1 866 310-BELL', 'tel:+18663102355'],
    ['1-800-xfinity', 'tel:+18009346489'],
    ['+61 7 5550 1234', 'tel:+61755501234'],
  ])('%s', (written, href) => {
    expect(findPhones(`Call ${written} any time`).map((p) => p.text)).toEqual([written]);
    expect(telHref(written)).toBe(href);
  });

  test('ids, serials, IPs and words are not phone numbers', () => {
    expect(findPhones('000-0000000000-0')).toEqual([]);
    expect(findPhones('192.0.2.10 - 192.0.2.38')).toEqual([]);
    expect(findPhones('00:00:5E:00:53:01')).toEqual([]);
    expect(findPhones('Suite 630 Example Road')).toEqual([]);
    expect(findPhones('2026-01-15')).toEqual([]);
  });
});

describe('valueSegments', () => {
  test('markdown links, bare URLs, e-mails and (when asked) phones', () => {
    const segs = valueSegments('📞 1-800-555-0199 · https://support.example.com/help · [desk@example.com](mailto:desk@example.com) · ops@example.com', { phones: true });
    expect(segs.filter((s) => s.type !== 'text')).toEqual([
      { type: 'tel', text: '1-800-555-0199', href: 'tel:+18005550199' },
      { type: 'link', text: 'https://support.example.com/help', href: 'https://support.example.com/help' },
      { type: 'link', text: 'desk@example.com', href: 'mailto:desk@example.com' },
      { type: 'link', text: 'ops@example.com', href: 'mailto:ops@example.com' },
    ]);
    expect(segs.map((s) => s.text).join('')).toBe('📞 1-800-555-0199 · https://support.example.com/help · desk@example.com · ops@example.com');
  });
  test('phones stay text unless asked', () => {
    expect(valueSegments('1-800-555-0199').every((s) => s.type === 'text')).toBe(true);
  });
});

describe('quick look', () => {
  const site = {
    sections: [
      {
        id: 's2', kind: 'quicklook', title: 'Outage Quick Look', blocks: [{
          id: 'b1', type: 'fields', fields: [
            { key: 'Primary ISP (Provider + circuit name)', value: 'Northwind Fibre + NWF-0001' },
            { key: 'Primary ISP support', value: '📞 1-800-555-0199 · https://support.example.com · 🔐 Vault: Northwind portal' },
            { key: 'Secondary ISP (Provider + circuit name)', value: 'Contoso Cable' },
            { key: 'Secondary ISP support', value: '📞 1 (800) 555-0142 · 🔐 Vault: <entry name>' },
            { key: 'Failover Internet (SD-WAN)', value: 'Active- Failover' },
            { key: 'Failover STS', value: 'NOT CONFIGURED' },
            { key: 'Known issues / historical flakiness', value: '' },
            { key: 'Demarc location', value: '4th floor server room' },
            { key: 'Escalation desk', value: '604-555-0110' },
          ],
        }],
      },
      { id: 's4', kind: 'isp', title: 'ISP A', blocks: [{ id: 'b2', type: 'fields', fields: [{ key: 'Provider', value: 'Northwind Fibre' }] }] },
      { id: 's5', kind: 'isp', title: 'ISP B', blocks: [{ id: 'b3', type: 'fields', fields: [{ key: 'Provider', value: 'Contoso Cable' }, { key: 'Circuit ID', value: 'CC-77' }] }] },
    ],
  };

  test('reads both providers, failover, STS, demarc; keeps the other rows', () => {
    const q = quickLook(site);
    expect(q.primary).toMatchObject({ provider: 'Northwind Fibre', circuit: 'NWF-0001', phone: '1-800-555-0199', phoneHref: 'tel:+18005550199', portal: 'https://support.example.com', vault: 'Northwind portal', sectionId: 's4' });
    expect(q.secondary).toMatchObject({ provider: 'Contoso Cable', circuit: 'CC-77', phone: '1 (800) 555-0142', vault: null, sectionId: 's5' });
    expect(q).toMatchObject({ sdwan: 'Active- Failover', sts: 'NOT CONFIGURED', knownIssues: '', demarc: '4th floor server room', hasSecondary: true });
    expect(q.extra.map((f) => f.key)).toEqual(['Escalation desk']);
  });

  test('splitProvider and parseSupport', () => {
    expect(splitProvider('Northwind Fibre +')).toEqual({ provider: 'Northwind Fibre', circuit: '' });
    expect(parseSupport('📞 24/7 | Ph: 1-800-555-0177, option 2 | 🔐 Vault: <entry name>')).toMatchObject({ phone: '1-800-555-0177', vault: null, vaultMentioned: true });
  });
});

describe('lists and the secret rule', () => {
  const sites = [
    { slug: 'a', name: 'Riverton', region: 'BC', group: 'canada', sections: [] },
    { slug: 'b', name: 'Port Example', region: 'AUS', group: 'international', sections: [] },
    { slug: 'c', name: 'Lakeside', region: 'AB', group: 'canada', sections: [] },
  ];
  test('grouped Canada first, then International; search by name', () => {
    expect(groupSites(sites).map((g) => [g.label, g.sites.map((s) => s.slug)])).toEqual([['Canada', ['a', 'c']], ['International', ['b']]]);
    expect(groupSites(sites, 'port').map((g) => g.label)).toEqual(['International']);
  });
  test('isSecretName mirrors the server rule', () => {
    expect(isSecretName('PPPoE password (only if PPPoE)')).toBe(true);
    expect(isSecretName('Support PIN / verification info')).toBe(true);
    expect(isSecretName('Key holder')).toBe(false);
    expect(isSecretName('UniFi CloudKey+')).toBe(false);
    // Review 15 Dec: the wider rule, kept in step with the server.
    for (const s of ['Key holder PIN', 'Alarm code', 'VPN key', 'Community string', 'PUK', 'Router pwd', 'Mot de passe', 'NIP', 'Clé WPA', 'Pass phrase']) expect(isSecretName(s)).toBe(true);
    for (const s of ['Key holders', 'Pass-through mode', 'Login URL (IP Address)', 'Clean room']) expect(isSecretName(s)).toBe(false);
    // Round 2.
    for (const s of ['Pin-out', 'RJ45 pin 1', 'Hall pass', 'Parking pass', 'Token ring']) expect(isSecretName(s)).toBe(false);
    for (const s of ['Clés', 'Lockbox code']) expect(isSecretName(s)).toBe(true);
  });
});
