// Runs inside a rerun's closed box, which has no network. Claude Code expects a web address, so this offers one
// inside the box and passes everything on to the one file that leads out: the relay's socket.
// node bridge.js <socket> <port> <program> [arguments]
import { spawn } from 'node:child_process';
import { connect, createServer } from 'node:net';

const [socket, port, program, ...args] = process.argv.slice(2);
const server = createServer((inside) => {
  const outside = connect(socket);
  for (const [from, to] of [[inside, outside], [outside, inside]]) {
    from.on('error', () => to.destroy());
    from.pipe(to);
  }
});
server.listen(Number(port), '127.0.0.1', () => {
  const child = spawn(program, args, { stdio: 'inherit' });
  child.on('error', (error) => { console.error(error.message); process.exit(127); });
  child.on('exit', (code) => process.exit(code ?? 1));
});
