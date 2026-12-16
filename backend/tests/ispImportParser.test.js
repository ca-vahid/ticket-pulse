import { parseIspExport, droppedFieldNames, parseLooseDate, slugify } from '../src/services/ispInfo/ispImportParser.js';
import { isSecretName, findInlineSecret, vaultEntryName, findSecretsInSection, redactSections } from '../src/services/ispInfo/ispSecrets.js';

/**
 * Emergency ISP information (QA 12-15 item 3): the Confluence export parser.
 * SYNTHETIC fixture only — invented providers, 555 numbers, documentation IPs
 * (192.0.2.x / 198.51.100.x) and example.com. The shapes copy the real export:
 * headings at different levels and numberings, "Field | Value" tables, a
 * two-column table whose header row is data, multi-column mapping tables, a
 * three-column "Field | Value | " table, lists, block quotes.
 */

const SECRET_PPPOE = 'hunter2-pppoe-SYNTH';
const SECRET_PIN = 'PIN-4242-SYNTH';
const SECRET_WIFI = 'wifi-psk-SYNTH-9876';
const SECRET_INLINE = 'inline-pass-SYNTH-77';

const FIXTURE = `# ISP UPDATED — Site ISP & Network Information

_Exported from Confluence on 2026-12-15. 3 site pages._

## Contents

- [Riverton, BC](#riverton-bc)
- [Lakeside Depot](#lakeside-depot)
- [Port Example, AUS](#port-example-aus)

---

## Riverton, BC

---

> **Page info**
> *Owner:*  <Name> · *Last verified:*  15 Jan 2026 · *Next review:*  YYYY-MM-DD

> **No secrets on this page**
>
> Do not store passwords, PINs, or secrets here. Reference the vault entry instead.

#### 1) Site Summary

| Field | Value |
| --- | --- |
| Site / Office name | Riverton |
| Address | 100-200 Example St. Riverton BC, V0V 0V0 |
| Local contact (office manager / admin / tech) | Pat Example · 604-555-0101 · pat@example.com<br>Sam Example · 604-555-0102 |
| Key holder | Facilities desk |
| After-hours building access | Ask the concierge; obtain the alarm password through the approved channel. |
| Notes / special considerations |   |

---

#### 2) Outage Quick Look (the “don’t make me scroll” section)

| Field | Value |
| --- | --- |
| Primary ISP (Provider + circuit name) | Northwind Fibre + NWF-0001 |
| Primary ISP support | 📞 1-800-555-0199 · https://support.example.com/northwind · 🔐 Vault: Northwind portal |
| Secondary ISP (Provider + circuit name) | Contoso Cable + CC-77 |
| Secondary ISP support | 📞 1 (800) 555-0142 · https://contoso.example.com/help · 🔐 Vault: <entry name> |
| Failover Internet (SD-WAN) | Active- Failover |
| Failover STS | NOT CONFIGURED |
| Known issues / historical flakiness | Drops when it rains \\| twice a year |
| Demarc location | 4th floor server room |

---

#### 3) Firewall & Edge Equipment

##### Firewall

| Field | Value |
| --- | --- |
| Vendor / Model | **Edgeworks EG-1** |
| Serial number | 00:00:5E:00:53:01 |
| Notes | Admin Password: ${SECRET_INLINE} |

##### WAN interface mapping

| Interface | Connected to | IP / mode | Wi-Fi key | Notes |
| --- | --- | --- | --- | --- |
| Port #6 | Northwind | 192.0.2.10 | ${SECRET_WIFI} |   |
| Port #5 | Contoso | 198.51.100.20 |   |   |
|   |   |   |   |   |

---

### 4) ISP A (Primary)

#### Provider & Circuit Info

| Field | Value |
| --- | --- |
| Provider | Northwind Fibre |
| Circuit ID | NWF-0001 |
| Account number | 000-0000000000-0 |
| Support phone | 📞 1-800-555-0199 |
| Support PIN / verification info | ${SECRET_PIN} |

#### Technical Details

| Field | Value |   |
| --- | --- | --- |
| Public IP(s) | 192.0.2.32 - 192.0.2.38 |   |
| DNS | Auto DNS | LAN uses 192.0.2.53 |

##### Optional / conditional circuit fields

| PPPoE username (only if PPPoE) | 🔐 Vault: <entry name / username field> |
| --- | --- |
| PPPoE password (only if PPPoE) | ${SECRET_PPPOE} |

---

### 5) ISP B (Secondary / Backup)

#### Provider & Circuit Info

| Field | Value |
| --- | --- |
| Provider | Contoso Cable |
| PPPoE password (only if PPPoE) | 🔐 Vault: Contoso PPPoE — never store the password on this page. |

---

#### 6) Attachments & References

- ISP PDF / LOA / circuit docs
-
- Network diagram

---

## Lakeside Depot

> **Page info**
>
> *Owner: <* Jordan Example*> · Last verified:* 2025*· Next review: 2027-01-31*

## 1) Site Summary

| Field | Value |
| --- | --- |
| Site / Office name | Lakeside Depot |
| Address | Unit 5, 1 Example Way, Calgary, Alberta |

## 2) Outage Quick Look (Don’t Make Me Scroll)

| Field | Value |
| --- | --- |
| Primary ISP (Provider + circuit name) | Northwind Fibre + |

## 3) Firewall & Edge Equipment

| Field | Value |
| --- | --- |
| Vendor / Model | Edgeworks EG-2 |

## Interface Mapping

**WAN Interface Mapping**

| Interface | Connected to | Public IP |
| --- | --- | --- |
| port#9 | Northwind | 198.51.100.110 |

### 4) ISP A – Northwind (Primary Fibre)

#### Provider & Circuit Info

| Field | Value |
| --- | --- |
| Provider | Northwind |

## Routing Summary

- Default route via WAN1
- NAT enabled

#### Routing Behaviour

### 6) Attachments & References

- Network diagram

## Port Example, AUS

> #### Page info
> *Owner:*  <Name> · *Last verified:*  2026-02-11 · *Next review:*  YYYY-MM-DD

#### 1) Site Summary

| Field | Value |
| --- | --- |
| Site / Office name | Port Example |
| UniFi CloudKey+ | 192.0.2.3 |

Free text paragraph about the site.
Second line of it.

> A note kept from the page.
`;

describe('ISP export parser (synthetic fixture)', () => {
  const out = parseIspExport(FIXTURE);
  const site = (slug) => out.sites.find((s) => s.slug === slug);
  const section = (s, kind, n = 0) => s.sections.filter((x) => x.kind === kind)[n];
  const fields = (sec) => sec.blocks.filter((b) => b.type === 'fields').flatMap((b) => b.fields);
  const field = (sec, key) => fields(sec).find((f) => f.key === key);

  test('finds every site page named in Contents, in order', () => {
    expect(out.counts.contents).toBe(3);
    expect(out.counts.sites).toBe(3);
    expect(out.counts.missingFromContents).toEqual([]);
    expect(out.sites.map((s) => s.slug)).toEqual(['riverton-bc', 'lakeside-depot', 'port-example-aus']);
    expect(out.sites.map((s) => s.sortOrder)).toEqual([1, 2, 3]);
  });

  test('names, regions and groups (region from the address when the heading has none)', () => {
    expect(site('riverton-bc')).toMatchObject({ name: 'Riverton', region: 'BC', group: 'canada', country: 'Canada' });
    expect(site('lakeside-depot')).toMatchObject({ name: 'Lakeside Depot', region: 'AB', group: 'canada' });
    expect(site('port-example-aus')).toMatchObject({ name: 'Port Example', region: 'AUS', group: 'international', country: 'AUS' });
  });

  test('page info: owner placeholder is no owner; full dates parse, partial dates stay as text', () => {
    const a = site('riverton-bc');
    expect(a.owner).toBeNull();
    expect(a.lastVerifiedAt).toBe('2026-01-15');
    expect(a.nextReviewAt).toBeNull();
    expect(a.pageInfo.nextReview).toBe('YYYY-MM-DD');
    const b = site('lakeside-depot');
    expect(b.owner).toBe('Jordan Example');
    expect(b.lastVerifiedAt).toBeNull();
    expect(b.pageInfo.lastVerified).toBe('2025');
    expect(b.nextReviewAt).toBe('2027-01-31');
    expect(site('port-example-aus').lastVerifiedAt).toBe('2026-02-11');
  });

  test('sections at any heading level and numbering, with their kinds', () => {
    expect(site('riverton-bc').sections.map((s) => [s.kind, s.title])).toEqual([
      ['summary', 'Site Summary'],
      ['quicklook', 'Outage Quick Look (the “don’t make me scroll” section)'],
      ['firewall', 'Firewall & Edge Equipment'],
      ['isp', 'ISP A (Primary)'],
      ['isp', 'ISP B (Secondary / Backup)'],
      ['attachments', 'Attachments & References'],
    ]);
    // "## Interface Mapping" stays inside the firewall section; "## Routing Summary" is its own section.
    expect(site('lakeside-depot').sections.map((s) => s.title)).toEqual([
      'Site Summary', 'Outage Quick Look (Don’t Make Me Scroll)', 'Firewall & Edge Equipment', 'ISP A – Northwind (Primary Fibre)', 'Routing Summary', 'Attachments & References',
    ]);
    const fw = section(site('lakeside-depot'), 'firewall');
    expect(fw.blocks.map((b) => [b.type, b.title])).toEqual([['fields', null], ['text', 'Interface Mapping'], ['table', 'WAN Interface Mapping']]);
    // An empty sub-heading is kept as an empty titled block.
    const routing = site('lakeside-depot').sections.find((s) => s.title === 'Routing Summary');
    expect(routing.blocks.map((b) => [b.type, b.title])).toEqual([['list', null], ['text', 'Routing Behaviour']]);
  });

  test('values are verbatim: phones, ids, addresses, IPs, links, line breaks, escaped bars', () => {
    const summary = section(site('riverton-bc'), 'summary');
    expect(field(summary, 'Address').value).toBe('100-200 Example St. Riverton BC, V0V 0V0');
    expect(field(summary, 'Local contact (office manager / admin / tech)').value).toBe('Pat Example · 604-555-0101 · pat@example.com\nSam Example · 604-555-0102');
    expect(field(summary, 'Notes / special considerations').value).toBe('');
    const ql = section(site('riverton-bc'), 'quicklook');
    expect(field(ql, 'Primary ISP support').value).toBe('📞 1-800-555-0199 · https://support.example.com/northwind · 🔐 Vault: Northwind portal');
    expect(field(ql, 'Known issues / historical flakiness').value).toBe('Drops when it rains | twice a year');
    const ispA = section(site('riverton-bc'), 'isp', 0);
    expect(field(ispA, 'Account number').value).toBe('000-0000000000-0');
    expect(field(ispA, 'Circuit ID').value).toBe('NWF-0001');
    const fw = section(site('riverton-bc'), 'firewall');
    expect(field(fw, 'Vendor / Model').value).toBe('Edgeworks EG-1');
  });

  test('non-secrets that look a bit like secrets stay', () => {
    const summary = section(site('riverton-bc'), 'summary');
    expect(field(summary, 'Key holder')).toEqual({ key: 'Key holder', value: 'Facilities desk' });
    expect(field(summary, 'After-hours building access').value).toContain('alarm password through the approved channel');
    expect(field(section(site('port-example-aus'), 'summary'), 'UniFi CloudKey+').value).toBe('192.0.2.3');
    const opt = section(site('riverton-bc'), 'isp', 0).blocks.find((b) => /optional/i.test(b.title || ''));
    expect(opt.fields[0]).toEqual({ key: 'PPPoE username (only if PPPoE)', value: '🔐 Vault: <entry name / username field>' });
  });

  test('tables: columns and rows kept, blank rows skipped, three-column Field|Value tables stay tables', () => {
    const wan = section(site('riverton-bc'), 'firewall').blocks.find((b) => b.title === 'WAN interface mapping');
    expect(wan.columns).toEqual(['Interface', 'Connected to', 'IP / mode', 'Notes']);
    expect(wan.rows).toEqual([['Port #6', 'Northwind', '192.0.2.10', ''], ['Port #5', 'Contoso', '198.51.100.20', '']]);
    expect(wan.redactedColumns).toEqual(['Wi-Fi key']);
    expect(out.counts.blankRowsSkipped).toBe(2); // the blank table row and the blank list item
    const tech = section(site('riverton-bc'), 'isp', 0).blocks.find((b) => b.title === 'Technical Details');
    expect(tech.type).toBe('table');
    expect(tech.rows[1]).toEqual(['DNS', 'Auto DNS', 'LAN uses 192.0.2.53']);
  });

  test('lists, paragraphs and notes are kept', () => {
    const att = section(site('riverton-bc'), 'attachments');
    expect(att.blocks[0]).toMatchObject({ type: 'list', items: ['ISP PDF / LOA / circuit docs', 'Network diagram'] });
    const summary = section(site('port-example-aus'), 'summary');
    expect(summary.blocks.find((b) => b.type === 'text').text).toBe('Free text paragraph about the site.\nSecond line of it.');
    expect(summary.blocks.find((b) => b.type === 'note').text).toBe('A note kept from the page.');
  });

  test('secrets: the PPPoE password and the support PIN are dropped, with the vault entry name kept where given', () => {
    const ispA = section(site('riverton-bc'), 'isp', 0);
    expect(field(ispA, 'Support PIN / verification info')).toEqual({ key: 'Support PIN / verification info', redacted: true, vault: null });
    expect(field(ispA, 'PPPoE password (only if PPPoE)')).toEqual({ key: 'PPPoE password (only if PPPoE)', redacted: true, vault: null });
    const ispB = section(site('riverton-bc'), 'isp', 1);
    expect(field(ispB, 'PPPoE password (only if PPPoE)')).toEqual({ key: 'PPPoE password (only if PPPoE)', redacted: true, vault: 'Contoso PPPoE' });
    // An innocent field whose value spells out a password is dropped too.
    expect(field(section(site('riverton-bc'), 'firewall'), 'Notes')).toMatchObject({ redacted: true });
    expect(droppedFieldNames(out.dropped)).toEqual(['Notes', 'PPPoE password (only if PPPoE)', 'Support PIN / verification info', 'Wi-Fi key']);
    for (const d of out.dropped) expect(Object.keys(d).sort()).toEqual(['field', 'reason', 'section', 'site']);
  });

  test('no secret value appears anywhere in the output', () => {
    const json = JSON.stringify(out);
    for (const secret of [SECRET_PPPOE, SECRET_PIN, SECRET_WIFI, SECRET_INLINE]) expect(json).not.toContain(secret);
  });

  test('counts', () => {
    expect(out.counts.sections).toBe(6 + 6 + 1);
    expect(out.counts.perSite.map((s) => s.sections)).toEqual([6, 6, 1]);
    expect(out.counts.dropped).toBe(out.dropped.length);
    expect(out.sourceHash).toMatch(/^[0-9a-f]{64}$/);
  });

  test('without a Contents list, a level-2 heading followed by Page info starts a site', () => {
    const noContents = FIXTURE.replace(/## Contents[\s\S]*?---\n/, '');
    const again = parseIspExport(noContents);
    expect(again.counts.contents).toBe(0);
    expect(again.sites.map((s) => s.slug)).toEqual(['riverton-bc', 'lakeside-depot', 'port-example-aus']);
  });
});

describe('the secret rule', () => {
  test.each([
    'PPPoE password (only if PPPoE)', 'Support PIN / verification info', 'Admin passcode', 'Wi-Fi key', 'Pre-shared key', 'PSK', 'API key', 'Secret', 'Security code', 'Access token', 'VPN credentials',
  ])('%s is a secret', (name) => expect(isSecretName(name)).toBe(true));
  test.each([
    'Key holder', 'Key holders', 'UniFi CloudKey+', 'PPPoE username (only if PPPoE)', 'Pass-through mode', 'Spinning disk', 'Circuit ID', 'Account number', 'Keyboard', 'Monkey bars',
  ])('%s is not a secret', (name) => expect(isSecretName(name)).toBe(false));

  test('inline secrets are found by shape; placeholders and sentences are not', () => {
    expect(findInlineSecret('Admin Password: abc123')).toBe('password');
    expect(findInlineSecret('Security Code: 1458')).toBe('security code');
    expect(findInlineSecret('🔐 Vault: <entry name / password field> — never store the password on this page.')).toBeNull();
    expect(findInlineSecret('obtain the alarm password through the approved channel')).toBeNull();
    expect(findInlineSecret('Password: <in the vault>')).toBeNull();
  });

  test('vault entry names', () => {
    expect(vaultEntryName('🔐 Vault: Contoso PPPoE — never store the password on this page.')).toBe('Contoso PPPoE');
    expect(vaultEntryName('🔐 Vault: <entry name / password field>')).toBeNull();
    expect(vaultEntryName('🔐 Vault: never store the password on this page.')).toBeNull();
    expect(vaultEntryName('no vault here')).toBeNull();
  });

  test('the edit guard names the fields (never the values) that would hold a secret', () => {
    const problems = findSecretsInSection({
      blocks: [
        { type: 'fields', fields: [{ key: 'PPPoE password', value: 'x-SYNTH' }, { key: 'Key holder', value: 'Front desk' }, { key: 'Notes', value: 'PIN: 9999' }] },
        { type: 'table', columns: ['Interface', 'Wi-Fi key'], rows: [['Port 1', 'abc-SYNTH']] },
      ],
    });
    expect(problems.map((p) => p.field)).toEqual(['PPPoE password', 'Notes', 'Wi-Fi key']);
    expect(JSON.stringify(problems)).not.toContain('SYNTH');
    expect(findSecretsInSection({ blocks: [{ type: 'fields', fields: [{ key: 'PPPoE password', redacted: true, vault: 'Contoso PPPoE' }] }] })).toEqual([]);
  });

  test('the serializer strips a secret that is already stored', () => {
    const [sec] = redactSections([{ id: 's1', title: 'X', blocks: [{ id: 'b1', type: 'fields', fields: [{ key: 'Support PIN', value: 'stored-SYNTH' }] }] }]);
    expect(JSON.stringify(sec)).not.toContain('stored-SYNTH');
    expect(sec.blocks[0].fields[0]).toEqual({ key: 'Support PIN', redacted: true, vault: null });
  });
});

describe('helpers', () => {
  test('parseLooseDate', () => {
    expect(parseLooseDate('09 Mar 2026')).toBe('2026-03-09');
    expect(parseLooseDate('2026-01-21')).toBe('2026-01-21');
    expect(parseLooseDate('2025-12 (based on an invoice)')).toBeNull();
    expect(parseLooseDate('YYYY-MM-DD')).toBeNull();
  });
  test('slugify', () => {
    expect(slugify('Fredericton LAB, NB')).toBe('fredericton-lab-nb');
  });
});
