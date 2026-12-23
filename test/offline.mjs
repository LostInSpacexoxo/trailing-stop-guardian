import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
net.Socket.prototype.connect = function () {
  throw new Error('TCP disabled in offline tests');
};
globalThis.fetch = async () => {
  throw new Error('Fetch disabled in offline tests');
};
syncBuiltinESMExports();
