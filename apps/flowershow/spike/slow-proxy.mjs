// Adds a delay to every trip to the local database, to estimate a distant one.
// Usage: node spike/slow-proxy.mjs <listenPort> <targetPort> <roundTripMs>
import net from 'node:net';

const [listen, target, ms] = process.argv.slice(2).map(Number);
const later = (to) => (chunk) => setTimeout(() => to.writable && to.write(chunk), ms / 2);
net.createServer((a) => {
  const b = net.connect(target, '127.0.0.1');
  for (const [from, to] of [[a, b], [b, a]]) {
    from.setNoDelay(true);
    from.on('data', later(to)).on('error', () => to.destroy()).on('close', () => setTimeout(() => to.destroy(), ms));
  }
}).listen(listen, '127.0.0.1', () => console.log(`127.0.0.1:${listen} -> ${target}, ${ms} ms a round trip`));
