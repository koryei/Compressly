// Runs Fastify to check points from the full read. The numbers are the ones in full-read.md. Put this file in Fastify's
// folder, at the commit named in README.md, then run: npm install --omit=dev --ignore-scripts && node full-read.cjs
const assert = require('node:assert');
const channels = require('node:diagnostics_channel');
const http = require('node:http');
const Fastify = require('./fastify.js');

const checks = [];
/** The number is the point, the text is what the document says, and the function shows what happens. */
const check = (number, documented, run) => checks.push({ number, documented, run });
const codeOf = (work) => { try { work(); return 'accepted'; } catch (error) { return error.code; } };
const object = { type: 'object' };

check(9, 'TRACE was removed, so add it back with addHttpMethod', () => codeOf(() => Fastify().addHttpMethod('TRACE')));
check(12, 'a reply without a matching schema is sent with JSON.stringify', async () => {
  const app = Fastify();
  app.get('/', { schema: { response: { 200: { content: { 'application/json': { schema: object } } } } } }, (request, reply) => reply.type('application/vnd.x+json').send({ a: 1 }));
  const answer = await app.inject('/');
  return `${answer.statusCode} ${answer.json().code}`;
});
check(26, 'a validator that throws crashes the app when used with async hooks', async () => {
  const app = Fastify();
  app.setValidatorCompiler(() => () => { throw new Error('no'); });
  app.addHook('preValidation', async () => {});
  app.post('/', { schema: { body: object } }, async () => 1);
  return `answered with ${(await app.inject({ method: 'POST', url: '/', payload: {} })).statusCode}, still running`;
});
check(31, 'a body is validated only for POST, PUT and PATCH', async () => {
  const app = Fastify();
  app.delete('/', { schema: { body: { ...object, required: ['name'] } } }, async () => 1);
  return `DELETE without the required name: ${(await app.inject({ method: 'DELETE', url: '/', payload: {} })).statusCode}`;
});
check(32, 'a querystring schema can be only its properties', async () => {
  const app = Fastify();
  app.get('/', { schema: { querystring: { name: { type: 'string' } } } }, async () => 1);
  return app.ready().then(() => 'accepted', (error) => error.code);
});
check(33, 'an invalid logLevel throws', () => codeOf(() => Fastify().get('/', { logLevel: 'nonsense' }, async () => 1)));
check(46, 'addresses() is empty before listen()', async () => {
  let server;
  const app = Fastify({ serverFactory: (handler) => { server = http.createServer(handler); return server; } });
  await app.ready();
  await new Promise((resolve) => server.listen(0, resolve));
  const found = app.addresses().length;
  server.close();
  return `${found} address, and Fastify never listened`;
});
check(50, 'of two overlapping parsers, the second is called', async () => {
  const app = Fastify();
  const parser = (name) => (request, payload, done) => { payload.resume(); done(null, name); };
  app.addContentTypeParser('application/vnd.custom+xml', parser('the first'));
  app.addContentTypeParser('application/vnd.custom', parser('the second'));
  app.post('/', async (request) => request.body);
  return (await app.inject({ method: 'POST', url: '/', headers: { 'content-type': 'application/vnd.custom+xml' }, payload: 'x' })).body;
});
check(54, 'a status below 400 is set to 500 before your error handler runs', async () => {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => reply.send(`the handler sees ${reply.statusCode}, and the error says ${error.statusCode}`));
  app.get('/', async () => { throw Object.assign(new Error('moved'), { statusCode: 302 }); });
  return (await app.inject('/')).body;
});
check(57, 'routeOptions.url is the path that matched (/p/ here)', async () => {
  const app = Fastify();
  app.register(async (inner) => inner.get('/', async (request) => request.routeOptions.url), { prefix: '/p' });
  return (await app.inject('/p/')).body;
});
check(61, 'onRoute is called for every route', async () => {
  const app = Fastify();
  const seen = [];
  app.addHook('onRoute', ({ method, url }) => seen.push(`${method} ${url}`));
  app.register(async (inner) => inner.get('/', async () => 1), { prefix: '/p' });
  await app.ready();
  return `GET /p/ answers ${(await app.inject('/p/')).statusCode}, but the hook was told only of ${seen.join(', ')}`;
});
check(62, 'getSchema returns undefined for an id that was never added', () => `getSchema('toString') is a ${typeof Fastify().getSchema('toString')}`);
check(64, 'the :start event always fires', async () => {
  let started = 0;
  channels.subscribe('tracing:fastify.request.handler:start', () => { started++; });
  const app = Fastify();
  app.get('/', async () => 1);
  await app.inject('/missing');
  const missing = started;
  await app.inject('/');
  return `${missing} times for a missing page, ${started - missing} for a real one`;
});
check(70, 'app.propfind exists (TypeScript says so)', () => typeof Fastify().propfind);
check(75, 'getSerializationFunction takes a number (TypeScript says only text)', async () => {
  const app = Fastify();
  app.get('/', { schema: { response: { 200: { ...object, properties: { found: { type: 'string' } } } } } }, (request, reply) => reply.send({ found: typeof reply.getSerializationFunction(200) }));
  return `with the number 200 it returns a ${(await app.inject('/')).json().found}`;
});
check(80, 'an undeclared media type only skips validation', async () => {
  const app = Fastify();
  app.addContentTypeParser(/^text\//, { parseAs: 'string' }, (request, body, done) => done(null, body));
  app.post('/', { schema: { body: { content: { 'text/a': { schema: { type: 'string' } } } } } }, async () => 1);
  return (await app.inject({ method: 'POST', url: '/', headers: { 'content-type': 'text/b' }, payload: 'x' })).statusCode;
});
check(93, "the testing guide's ifError('Hello World') passes", () => codeOf(() => assert.ifError('Hello World')));

(async () => {
  for (const { number, documented, run } of checks) console.log(`${String(number).padStart(2)}  Documented: ${documented}\n    Happens:    ${await run()}`);
})();
