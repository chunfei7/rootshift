// HTTP routes for validation. Framework-free table, mounted on Express by mountValidationRoutes()
// or served standalone by server.mjs.

import { RuleError } from './service.mjs';

export const routes = [
  ['GET', '/status', s => s.status()],
  ['POST', '/reset', s => s.reset()],
  ['GET', '/dataset/validate', s => s.validateDataset()],
  ['GET', '/rules', s => s.registry.list()],
  ['GET', '/rules/events', s => s.registry.events],
  ['GET', '/rules/challenge-story', s => s.challengeStory()],
  ['POST', '/rules/propose', (s, { body }) => s.propose(body.rule, body.actor ?? 'ROOTSHIFT-AGENT', body.evidence)],
  ['GET', '/rules/:id/counterexamples', (s, { params }) => s.counterexamples(params.id)],
  ['GET', '/rules/:id/replay', (s, { params }) => s.compare(params.id)],
  ['POST', '/rules/:id/test', (s, { params }) => s.testRule(params.id)],
  ['POST', '/rules/:id/approve', (s, { params, body }) => s.approve(params.id, body)],
  ['POST', '/rules/:id/reject', (s, { params, body }) => s.reject(params.id, body)],
  ['POST', '/rules/:id/withdraw', (s, { params, body }) => s.withdraw(params.id, body)],
  ['POST', '/rules/:id/revoke', (s, { params, body }) => s.revoke(params.id, body)],
  ['GET', '/replay/current', s => s.currentReplay()],
  ['GET', '/simulation/injection-types', s => s.injectionTypes()],
  ['POST', '/simulation/inject', (s, { body }) => s.inject(body.type)],
  ['POST', '/simulation/advance', (s, { body }) => s.advance(body.to)],
  ['GET', '/metrics', (s, { query }) => s.metrics(query?.rule)],
];

export function matchRoute(method, path) {
  for (const [m, pattern, handler] of routes) {
    if (m !== method) continue;
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '/?$');
    const hit = path.match(re);
    if (hit) return { handler, params: Object.fromEntries(keys.map((k, i) => [k, decodeURIComponent(hit[i + 1])])) };
  }
  return null;
}

export function handle(service, { method, path, body = {}, query = {} }) {
  const route = matchRoute(method, path);
  if (!route) return { status: 404, body: { error: 'Endpoint not found' } };
  try {
    return { status: 200, body: route.handler(service, { params: route.params, body: body ?? {}, query }) };
  } catch (e) {
    return { status: e instanceof RuleError ? 400 : 500, body: { error: e.message } };
  }
}

// For the backend's Express app: mountValidationRoutes(app, service) -> /api/validation/...
export function mountValidationRoutes(app, service, prefix = '/api/validation') {
  app.use(prefix, (req, res, next) => {
    const out = handle(service, { method: req.method, path: req.path, body: req.body, query: req.query });
    if (out.status === 404) return next();
    res.status(out.status).json(out.body);
  });
}
