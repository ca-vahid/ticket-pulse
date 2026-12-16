import { parseIspExport, droppedFieldNames, parseLooseDate, slugify, cleanText } from '../src/services/ispInfo/ispImportParser.js';
import {
  isSecretName, findInlineSecret, vaultEntryName, findSecretsInSection, redactSections, scrubField, REMOVED_LABEL,
} from '../src/services/ispInfo/ispSecrets.js';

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

describe('review 15 Dec: a wider secret rule', () => {
  test.each([
    'Key holder PIN', 'Key holder / alarm password', 'Alarm code', 'Door code', 'Gate code', 'Access code', 'Unlock code',
    'WEP key', 'VPN key', 'IKE key', 'Tunnel key', 'SNMP community string', 'Community string', 'PUK', 'PUK2', 'PPPoE pw', 'Router pwd',
    'Admin pass', 'Pass phrase', 'Mot de passe', 'NIP', 'Clé WPA', 'Clé', 'Login credentials', 'API token',
  ])('%s is a secret', (name) => expect(isSecretName(name)).toBe(true));
  test.each([
    'Key holder', 'Key holders', 'Pass-through mode', 'Passthrough', 'Bypass', 'Login URL (IP Address)', 'Passport office', 'Clean room', 'Community centre', 'Spinning disk',
  ])('%s is not a secret', (name) => expect(isSecretName(name)).toBe(false));

  test.each([
    ['Gate code: 4321', 'gate code'], ['Alarm code is 9911', 'alarm code'], ['pwd=abc', 'pwd'], ['PW: x1', 'pw'], ['Pass phrase: correct horse', 'pass phrase'],
    ['Mot de passe : soleil', 'mot de passe'], ['NIP: 1234', 'nip'], ['Clé : abc', 'clé'], ['VPN key = k1', 'vpn key'], ['SNMP community: pub1', 'snmp community'],
    ['PUK: 12345678', 'puk'], ['Login: admin/abc123', 'login'], ['Password: Never$ay1', 'password'], ['PIN: (abc)x', 'pin'], ['Contact Pat, PIN - 7788', 'pin'],
  ])('the value shape catches %s', (text, label) => expect(findInlineSecret(text)).toBe(label));

  test.each([
    'Password: <in the vault>', 'PIN: never stored on this page', 'Password: see the vault entry', 'PIN: n/a', 'Password: (in the vault)', 'PIN -', 'Login URL: https://portal.example.com/login',
    'Login: https://portal.example.com/a/b', 'Request access with reception; obtain the alarm password through the approved channel.',
  ])('placeholders and sentences are not values: %s', (text) => expect(findInlineSecret(text)).toBeNull());

  test('vault names are cut before a secret tail and must not read as a credential', () => {
    expect(vaultEntryName('🔐 Vault: Contoso PPPoE, password hunter2-SYNTH')).toBe('Contoso PPPoE');
    expect(vaultEntryName('🔐 Vault: Contoso PPPoE; PIN 1234')).toBe('Contoso PPPoE');
    expect(vaultEntryName('🔐 Vault: Router password')).toBeNull();
    expect(vaultEntryName('🔐 Vault: Password: abc')).toBeNull();
  });
});

const FIXTURE_2 = `## Contents

- [Riverton, BC](#riverton-bc)

## Riverton, BC

> **Page info**
> *Owner:* J_Doe_Example · *Last verified:* 2026-02-11 · *Next review:* YYYY-MM-DD
> Moved floors in 2025; see the floor plan.
> Router password: pi-SYNTH-1

#### 1) Site Summary

| Field | Value |
| --- | --- |
| Circuit | NWF_0001_A |
| Card on file | ****1234 |
| Empty bold | **** |
| Note | _keep_ these *stars* and **bold** |
| Building &amp; landlord | Smith &amp; Sons &lt;front desk&gt; &#8212; ok |
| Wi-Fi password: SYNTH-label | x |
| Key holder PIN | 9999-SYNTH |

> A note with NWF_0001_A and _underscores_ kept.

##### WAN mapping

| Interface | Gate code: 1111-SYNTH |
| --- | --- |
| Port 1 | a |

##### Rows

| Name | Value | Notes |
| --- | --- | --- |
| Wi-Fi password | 🔐 Vault: Guest Wi-Fi | rotated monthly |
| Wi-Fi password | plain-SYNTH | keep me |

- Parent item
  - Child item
    - Grandchild
- Second parent

## Riverton Annex

> **Page info**
> *Owner:* <Name> · *Last verified:* 2026-01-01 · *Next review:* YYYY-MM-DD

#### 1) Site Summary

| Field | Value |
| --- | --- |
| Site / Office name | Annex |
`;

describe('review 15 Dec: verbatim values, labels, page info, lists, warnings, extra secrets', () => {
  const out = parseIspExport(`${String.fromCharCode(0xfeff)}${FIXTURE_2}`, { extraSecrets: [{ siteSlug: 'riverton-bc', section: 'Site Summary', field: 'Circuit' }, { field: 'Nothing like this' }] });
  const site = out.sites[0];
  const summary = site.sections[0];
  const fields = summary.blocks.find((b) => b.type === 'fields').fields;
  const field = (key) => fields.find((f) => f.key === key);

  test('a byte-order mark does not hide the Contents list', () => {
    expect(out.counts.contents).toBe(1);
    expect(out.sites).toHaveLength(1);
  });

  test('underscores, masked numbers, single markers stay; ** unwraps only around text; entities decode', () => {
    expect(field('Card on file').value).toBe('****1234');
    expect(field('Empty bold').value).toBe('****');
    expect(field('Note').value).toBe('_keep_ these *stars* and bold');
    expect(field('Building & landlord').value).toBe('Smith & Sons <front desk> — ok');
    const note = summary.blocks.find((b) => b.type === 'note');
    expect(note.text).toBe('A note with NWF_0001_A and _underscores_ kept.');
  });

  test('page info keeps underscores and its other lines; a line with a secret is dropped', () => {
    expect(site.owner).toBe('J_Doe_Example');
    expect(site.lastVerifiedAt).toBe('2026-02-11');
    expect(site.pageInfo.notes).toEqual(['Moved floors in 2025; see the floor plan.']);
    expect(out.dropped).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'a page info line' })]));
  });

  test('a label that spells out a secret is replaced and reported by kind only', () => {
    expect(fields.some((f) => /SYNTH-label/.test(f.key))).toBe(false);
    expect(field(REMOVED_LABEL)).toBeDefined();
    const table = summary.blocks.find((b) => b.type === 'table' && b.title?.startsWith('WAN'));
    expect(table.columns).toEqual(['Interface']);
    expect(table.redactedColumns).toEqual(['a column']);
    expect(out.dropped.map((d) => d.field)).toEqual(expect.arrayContaining(['a row label', 'a column label']));
  });

  test('"Key holder PIN" is a secret: the key-holder exemption does not short-circuit', () => {
    expect(field('Key holder PIN')).toEqual({ key: 'Key holder PIN', redacted: true, vault: null });
  });

  test('a secret row in a table blanks only its value cell; a vault name and other cells stay', () => {
    const rows = summary.blocks.find((b) => b.title === 'Rows').rows;
    expect(rows[0]).toEqual(['Wi-Fi password', '🔐 Vault: Guest Wi-Fi', 'rotated monthly']);
    expect(rows[1]).toEqual(['Wi-Fi password', '', 'keep me']);
  });

  test('nested lists keep their levels', () => {
    const list = summary.blocks.find((b) => b.type === 'list');
    expect(list.items).toEqual(['Parent item', 'Child item', 'Grandchild', 'Second parent']);
    expect(list.levels).toEqual([0, 1, 2, 0]);
  });

  test('a page-like heading missing from Contents is merged and warned about', () => {
    expect(out.counts.headingWarnings).toEqual([{ heading: 'Riverton Annex', mergedInto: 'Riverton, BC' }]);
  });

  test('extra secrets are applied before anything is returned and reported', () => {
    expect(field('Circuit')).toEqual({ key: 'Circuit', redacted: true, vault: null });
    expect(out.extraSecrets).toEqual([
      { siteSlug: 'riverton-bc', section: 'site summary', field: 'circuit', matched: 1 },
      { siteSlug: null, section: null, field: 'nothing like this', matched: 0 },
    ]);
    expect(out.dropped).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'Circuit', reason: 'marked secret at import' })]));
  });

  test('the checklist names the sheet’s fields by site and section', () => {
    expect(out.fieldsBySite[0].slug).toBe('riverton-bc');
    expect(out.fieldsBySite[0].sections[0].title).toBe('Site Summary');
    expect(out.fieldsBySite[0].sections[0].fields).toEqual(expect.arrayContaining(['Card on file', 'Interface', 'Name']));
  });

  test('no secret value or secret label appears anywhere', () => {
    expect(JSON.stringify(out)).not.toMatch(/SYNTH/);
  });
});

describe('scrubField', () => {
  test('removes a field from fields, tables (column and row) and nested history snapshots', () => {
    const sections = [{ id: 's1', title: 'ISP A', blocks: [
      { id: 'b1', type: 'fields', fields: [{ key: 'Service ID', value: 'X-SYNTH' }, { key: 'Provider', value: 'Northwind' }] },
      { id: 'b2', type: 'table', columns: ['Port', 'Service ID'], rows: [['1', 'Y-SYNTH']] },
      { id: 'b3', type: 'table', columns: ['Name', 'Value'], rows: [['Service ID', 'Z-SYNTH']] },
    ] }];
    const { value, count } = scrubField({ before: { sections }, after: sections[0] }, 'service id');
    expect(count).toBe(6);
    expect(JSON.stringify(value)).not.toContain('SYNTH');
    expect(JSON.stringify(value)).toContain('Northwind');
    expect(scrubField(sections, 'Service ID', 'Other section').count).toBe(0);
  });
});

describe('review round 2: a placeholder can not hide a value', () => {
  test.each([
    'Password: <vault entry> Hunter2', 'Password: (in vault) Hunter2', 'PIN: n/a Hunter2', 'PIN: TBD Hunter2', 'Password: — Hunter2',
    'Password: 🔐 Hunter2', 'Password: vault: x Hunter2', 'Password: use Hunter2', 'Password: check Summer2026', 'PIN: N/A | 4455',
    'Login: admin / Hunter 2',
  ])('%s is a secret', (text) => expect(findInlineSecret(text)).not.toBeNull());

  test.each([
    'Password: In the vault', 'Password: See vault entry ISP-Calgary', 'PIN: N/A', 'PIN: Not used', 'Password: 🔐 Vault: <entry name>',
    'PIN: <entry name> — never store it on this page.', 'Password: Vault: Northwind portal', 'PIN: n/a · see the vault',
    'Login: 192.0.2.1/admin', 'Login: portal.example.com/admin', 'Username: admin / see vault',
  ])('%s is a placeholder', (text) => expect(findInlineSecret(text)).toBeNull());

  test.each(['Pin-out', 'RJ45 pin 1', 'Hall pass', 'Parking pass', 'Token ring'])('%s is not a secret', (name) => {
    expect(isSecretName(name)).toBe(false);
    expect(findInlineSecret(`${name}: 1-2`)).toBeNull();
  });
  test.each(['Clés', 'Lockbox code', 'Padlock combination'])('%s is a secret', (name) => expect(isSecretName(name)).toBe(true));
});

describe('review round 2: parser details', () => {
  test('masked runs survive next to bold', () => {
    expect(cleanText('Card ****1234 exp **12/27**')).toBe('Card ****1234 exp 12/27');
  });

  test('four-space nested lists nest by the first nested item', () => {
    const out = parseIspExport('## Contents\n\n- [Riverton, BC](#r)\n\n## Riverton, BC\n\n#### 1) Notes\n\n- One\n    - Two\n        - Three\n- Four\n');
    const list = out.sites[0].sections[0].blocks[0];
    expect(list.levels).toEqual([0, 1, 2, 0]);
  });

  test('extras on a table column are reported as marked at import, and each site lists what it matched', () => {
    const md = '## Contents\n\n- [Riverton, BC](#r)\n\n## Riverton, BC\n\n#### 1) Firewall\n\n| Port | Service ID |\n| --- | --- |\n| 1 | SVC-SYNTH |\n';
    const out = parseIspExport(md, { extraSecrets: [{ field: 'Service ID' }] });
    expect(out.dropped).toEqual([expect.objectContaining({ field: 'Service ID', reason: 'marked secret at import' })]);
    expect(out.sites[0].extraSecrets).toEqual([{ section: 'Firewall', field: 'Service ID', matched: 1 }]);
    expect(JSON.stringify(out)).not.toContain('SVC-SYNTH');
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
