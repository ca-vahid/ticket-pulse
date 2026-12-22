/**
 * A stand-in for Assetron's returns endpoints, written from its guide of
 * 22 Dec 2026 (not from our code): same rules, same answers. `stage` is
 * off | pilot | on; in the pilot only `testPeople` have returns.
 */
const lc = (v) => String(v || '').toLowerCase();

export function createFakeAssetron({ people = [], laptops = [], locations = ['Toronto HQ', 'Calgary Office'], stage = 'on', testPeople = [] } = {}) {
  const s = { stage, testPeople, people, laptops, locations, returns: [], calls: [], down: false, nextError: null, loseAnswers: 0 };
  let n = 0;
  const ok = (data, status = 200) => ({ status, body: { data, meta: {} } });
  const fail = (status, reason, message, field = null) => ({ status, body: { error: { code: status === 404 ? 'NOT_FOUND' : 'X', message, details: reason ? [{ message: reason, field }] : [] } } });
  const findPerson = (ref) => s.people.find((p) => p.id === ref || lc(p.email) === lc(ref));
  const isOpen = (p) => s.stage === 'on' || s.testPeople.includes(p.email);
  const openReturnOf = (id) => s.returns.find((r) => r.items.some((i) => i.assetId === id && i.status === 'PENDING'));
  const assetView = (a) => {
    const r = openReturnOf(a.id);
    const rest = { ...a };
    delete rest.owner;
    return { assetType: 'LAPTOP', assetTag: null, location: null, ...rest, status: r ? 'PENDING_RETURN' : 'ASSIGNED', openReturn: r ? { returnId: r.returnId, ticketRef: r.ticket.ref } : null };
  };
  const status = (r) => (r.items.some((i) => i.status === 'PENDING') ? 'OPEN' : 'COMPLETED');
  const view = (r) => ({
    returnId: r.returnId, reason: r.reason, status: status(r), ticket: r.ticket, requestedFor: { email: r.person.email, displayName: r.person.name },
    items: r.items.map((i) => { const asset = assetView(s.laptops.find((l) => l.id === i.assetId)); delete asset.openReturn; return { asset, status: i.status, location: i.location || null, note: i.note || null, decidedBy: i.decidedBy || null, decidedVia: i.decidedVia || null, decidedAt: i.decidedAt || null }; }),
  });

  s.finish = (r, assetId, outcome, { location = null, note = null, decidedBy = null, via = 'ASSETRON' } = {}) => {
    const item = r.items.find((i) => i.assetId === assetId);
    Object.assign(item, { status: { SPARE: 'SPARE', RETIRE: 'RETIRED', CANCEL: 'CANCELLED' }[outcome], location, note, decidedBy, decidedVia: via, decidedAt: '2026-12-22T19:00:00Z' });
    if (outcome !== 'CANCEL') s.laptops.find((l) => l.id === assetId).owner = null;
  };

  function handle(method, path, body) {
    if (s.stage === 'off') return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found', details: [] } } };
    let m;
    if (method === 'GET' && path === '/locations') return ok({ locations: s.locations });
    if (method === 'GET' && (m = /^\/users\/([^/]+)\/assets$/.exec(path))) {
      const p = findPerson(decodeURIComponent(m[1]));
      if (!p) return fail(404, 'USER_NOT_FOUND', 'This person is not in Assetron');
      if (!isOpen(p)) return fail(400, 'NOT_AVAILABLE', 'Returns are not open for this person yet');
      return ok({ user: { email: p.email, displayName: p.name, isActive: p.active !== false }, assets: s.laptops.filter((a) => a.owner === p.email).map(assetView) });
    }
    if (method === 'POST' && path === '/returns') {
      const ref = body.requestedFor?.entraObjectId || body.requestedFor?.email;
      // Its openapi.json: requestedBy is a Person, e-mail and name both required.
      if (!body.requestedBy?.email || !body.requestedBy.displayName) return fail(400, 'REQUIRED', 'requestedBy.email is required', 'requestedBy.email');
      if (body.reason === 'UPGRADE' && !body.assetIds?.length) return fail(400, 'REQUIRED', 'assetIds is required', 'assetIds');
      if (body.reason === 'OFFBOARDING' && body.assetIds) return fail(400, 'INVALID', 'assetIds is not allowed', 'assetIds');
      const p = findPerson(ref);
      if (!p) return fail(404, 'USER_NOT_FOUND', 'This person is not in Assetron');
      if (!isOpen(p)) return fail(400, 'NOT_AVAILABLE', 'Returns are not open for this person yet');
      const onTicket = s.returns.filter((r) => r.ticket.ref === body.ticket.ref);
      const other = onTicket.find((r) => r.person.email !== p.email && status(r) === 'OPEN');
      if (other) return fail(409, 'RETURN_FOR_ANOTHER_USER', `This ticket is collecting laptops from ${other.person.name}`);
      let r = onTicket.find((x) => x.person.email === p.email && !(x.items.length && x.items.every((i) => i.status === 'CANCELLED')));
      if (r && r.reason !== body.reason) return fail(409, 'RETURN_FOR_ANOTHER_REASON', 'Another reason');
      const isNew = !r;
      if (isNew) { n += 1; r = { returnId: `ret-${n}`, reason: body.reason, ticket: body.ticket, person: p, items: [], requestedBy: body.requestedBy }; s.returns.push(r); }
      const wanted = s.laptops.filter((a) => a.owner === p.email && (!body.assetIds || body.assetIds.includes(a.id)));
      for (const a of wanted) if (!openReturnOf(a.id) && !r.items.some((i) => i.assetId === a.id)) r.items.push({ assetId: a.id, status: 'PENDING' });
      return ok(view(r), isNew ? 201 : 200);
    }
    if ((m = /^\/returns\/([^/]+)(\/decisions)?$/.exec(path))) {
      const r = s.returns.find((x) => x.returnId === m[1]);
      if (!r) return fail(404, 'RETURN_NOT_FOUND', 'Unknown return');
      if (method === 'GET') return ok(view(r));
      const to = { SPARE: 'SPARE', RETIRE: 'RETIRED', CANCEL: 'CANCELLED' };
      for (const d of body.items) {
        const item = r.items.find((i) => i.assetId === d.assetId);
        if (!item) return fail(400, 'ASSET_NOT_IN_RETURN', 'That laptop is not in this return');
        if (item.status !== 'PENDING' && item.status !== to[d.outcome]) return fail(409, 'RETURN_ITEM_CLOSED', `Already ${item.status.toLowerCase()} by an Assetron admin`);
        if (d.outcome !== 'CANCEL' && !d.location) return fail(400, 'REQUIRED', 'location is required', 'location');
        if (d.outcome !== 'CANCEL' && !s.locations.includes(d.location)) return fail(400, 'LOCATION_NOT_FOUND', 'Not an Assetron location');
        if (d.outcome === 'RETIRE' && !d.note) return fail(400, 'REQUIRED', 'note is required', 'note');
      }
      for (const d of body.items) if (r.items.find((i) => i.assetId === d.assetId).status === 'PENDING') s.finish(r, d.assetId, d.outcome, { ...d, decidedBy: body.decidedBy, via: 'TICKETPULSE' });
      return ok(view(r));
    }
    return fail(404, null, 'Not found');
  }

  s.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/api\/v1/, '');
    const body = init.body ? JSON.parse(init.body) : null;
    s.calls.push({ method: init.method, path, body });
    if (s.down) throw new Error('connect ECONNREFUSED');
    let out;
    if (s.nextError && (!s.nextError.path || path.endsWith(s.nextError.path))) { out = fail(s.nextError.status, s.nextError.reason, s.nextError.message); s.nextError = null; }
    else out = handle(init.method || 'GET', path, body);
    // The work is done, the answer never arrives.
    if (s.loseAnswers && path === '/returns') { s.loseAnswers -= 1; throw new Error('socket hang up'); }
    return { ok: out.status < 400, status: out.status, json: async () => out.body };
  };
  return s;
}