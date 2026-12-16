// Runs Fastify to check what Savant said about its documents. Put this file in Fastify's folder, at the commit named
// in README.md, then run: npm install --omit=dev --ignore-scripts && node proof.cjs
const { Readable } = require('node:stream');
const net = require('node:net');
const Fastify = require('./fastify.js');

const JSON_TYPE = { 'content-type': 'application/json' };
const checks = [];
/** The number is the point in Savant's answer, the text is what the document says, and the function shows what happens. */
const check = (number, documented, run) => checks.push({ number, documented, run });

/** Sends plain text over a connection, for requests that a normal client refuses to make. */
const raw = (port, text) => new Promise((resolve) => {
  const socket = net.connect(port, '127.0.0.1');
  let answer = '';
  socket.on('data', (data) => { answer += data; });
  socket.on('error', () => {});
  socket.on('close', () => resolve(answer));
  socket.write(text);
});

check(1, 'OPTIONS and DELETE never use the catch-all parser', async () => {
  const app = Fastify();
  app.addContentTypeParser('*', (request, payload, done) => { payload.resume(); payload.on('end', () => done(null, 'catch-all ran')); });
  app.delete('/', async (request) => request.body ?? 'not parsed');
  await app.listen({ port: 0, host: '127.0.0.1' });
  const answer = await raw(app.server.address().port, 'DELETE / HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi');
  await app.close();
  return answer.split('\r\n\r\n').pop();
});
check(2, 'a badly formed address goes to the default route', async () => {
  const app = Fastify();
  app.setNotFoundHandler(async () => 'default route');
  app.get('/:name', async () => 'ok');
  const answer = await app.inject('/%world');
  return `${answer.statusCode} ${answer.json().code}`;
});
check(3, 'a parameter over the limit goes to the not found route', async () => {
  const app = Fastify();
  app.get('/:name', async () => 'ok');
  return (await app.inject(`/${'a'.repeat(101)}`)).statusCode;
});
check(4, '{ asString: true } works with the default JSON parser', async () => {
  const app = Fastify();
  app.addContentTypeParser('text/json', { asString: true }, app.getDefaultJsonParser('ignore', 'ignore'));
  app.post('/', async (request) => request.body);
  return (await app.inject({ method: 'POST', url: '/', headers: { 'content-type': 'text/json' }, payload: '{"a":1}' })).json().code;
});
check(5, 'a stream gets the type application/octet-stream', async () => {
  const app = Fastify();
  app.get('/', (request, reply) => reply.send(Readable.from(['x'])));
  return (await app.inject('/')).headers['content-type'];
});
check(6, 'FST_ERR_CTP_EMPTY_JSON_BODY means "not valid JSON"', async () => {
  const app = Fastify();
  app.post('/', async () => 1);
  return (await app.inject({ method: 'POST', url: '/', headers: JSON_TYPE, payload: '' })).json().message;
});
check(7, 'the message says "should have required property"', async () => {
  const app = Fastify();
  app.post('/', { schema: { body: { type: 'object', required: ['name'] } } }, async () => 1);
  return (await app.inject({ method: 'POST', url: '/', payload: {} })).json().message;
});
check(8, 'a version strategy is written with deriveVersion', async () => {
  const strategy = { name: 'version', validate: () => true, storage: () => ({ get: () => null, set() {} }), deriveVersion: () => '' };
  try { Fastify({ routerOptions: { constraints: { version: strategy } } }); return 'accepted'; } catch (error) { return error.message; }
});
check(9, 'the reply serializer runs only for status 2xx', async () => {
  const app = Fastify();
  app.setReplySerializer((payload, status) => `serializer ran for ${status}`);
  app.get('/', (request, reply) => reply.code(404).send({}));
  return (await app.inject('/')).body;
});
check(10, 'Content-Length is not set when the payload becomes null', async () => {
  const app = Fastify();
  app.addHook('onSend', (request, reply, payload, done) => done(null, null));
  app.get('/', async () => 'hello');
  return (await app.inject('/')).headers['content-length'];
});
check(11, 'validatorCompiler is null before the start', async () => Fastify().validatorCompiler);
check(12, 'a TRACE route can validate its body', async () => {
  try { Fastify().route({ method: 'TRACE', url: '/', schema: { body: { type: 'object' } }, handler: async () => 1 }); return 'accepted'; } catch (error) { return error.code; }
});
check(13, 'a client error is answered with 400', async () => {
  const app = Fastify();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const answer = await raw(app.server.address().port, `GET / HTTP/1.1\r\nHost: x\r\nX-Long: ${'a'.repeat(20_000)}\r\n\r\n`);
  await app.close();
  return answer.split('\r\n')[0];
});
check(15, 'undefined cannot be returned', async () => {
  const app = Fastify();
  app.get('/', async () => undefined);
  const answer = await app.inject('/');
  return `${answer.statusCode} with an empty body: ${answer.body === ''}`;
});
check(16, 'preSerialization is not called for null', async () => {
  const app = Fastify();
  let called = false;
  app.addHook('preSerialization', async (request, reply, payload) => { called = true; return payload; });
  app.get('/', (request, reply) => reply.send(null));
  await app.inject('/');
  return `called: ${called}`;
});
check(17, "decorateRequest adds to the request's prototype", async () => {
  const app = Fastify();
  app.decorateRequest('isHappy', false);
  app.get('/', async (request) => `on the prototype: ${'isHappy' in Object.getPrototypeOf(request)}`);
  return (await app.inject('/')).body;
});
check(18, "routeOptions.version is the route's own version (1.2.0 here)", async () => {
  const app = Fastify();
  app.route({ method: 'GET', url: '/', constraints: { version: '1.2.0' }, handler: async (request) => request.routeOptions.version });
  return (await app.inject({ url: '/', headers: { 'accept-version': '1.x' } })).body;
});
check(19, 'reply.routeOptions and request.routeOptions are the same object', async () => {
  const app = Fastify();
  app.get('/', async (request, reply) => `same: ${request.routeOptions === reply.routeOptions}`);
  return (await app.inject('/')).body;
});

(async () => {
  for (const { number, documented, run } of checks) console.log(`${String(number).padStart(2)}  Documented: ${documented}\n    Happens:    ${await run()}`);
})();
