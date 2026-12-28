// Preloaded in dsh: writes each connection, name lookup and listener that JavaScript opens, and lets out only loopback.
import { appendFileSync } from 'node:fs'
import net from 'node:net'; import dns from 'node:dns'; import dgram from 'node:dgram'; import { syncBuiltinESMExports } from 'node:module'
const log = (ev, what) => appendFileSync(process.env.A0_NET, JSON.stringify({ pid: process.pid, ev, what }) + '\n')
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...a) {
  const o = Array.isArray(a[0]) ? a[0][0] : a[0]; const opt = typeof o === 'object' ? o : { port: o, host: a[1] }
  if (opt.path) { log('connect', opt.path); return connect.apply(this, a) }
  const host = opt.host ?? 'localhost'; log('connect', `${host}:${opt.port}`)
  if (!/^(127\.|localhost$|::1$)/.test(host)) { this.destroy(new Error(`a0: blocked ${host}`)); return this }
  return connect.apply(this, a)
}
const listen = net.Server.prototype.listen
net.Server.prototype.listen = function (...a) { log('listen', JSON.stringify(a.filter(x => typeof x !== 'function'))); return listen.apply(this, a) }
const lookup = dns.lookup
dns.lookup = function (host, ...a) { log('lookup', host); return lookup.call(this, host, ...a) }
const udp = dgram.createSocket
dgram.createSocket = function (...a) { log('udp', JSON.stringify(a[0])); return udp.apply(this, a) }
syncBuiltinESMExports()
