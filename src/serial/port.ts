import type { SerialIO } from './transfer.js';
import { CTRL } from './blockwise.js';

export type OpenOptions = { baudRate?: number };

export type OpenPort = {
  io: SerialIO;
  close: () => Promise<void>;
  /** Send Ctrl-B (STX) and collect the DRO's measured-value reply for `ms`. */
  probe: (ms?: number) => Promise<Uint8Array>;
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Open the ND960's RS-232 port with its fixed framing (9600 7E2 by default),
 * DTR/RTS asserted (the DRO wants those lines high), no flow control at the
 * driver level (we handle XON/XOFF in the protocol layer). serialport is
 * imported lazily so the pure core and its tests never require the native module.
 */
export async function openSerial(path: string, opts: OpenOptions = {}): Promise<OpenPort> {
  const { SerialPort } = await import('serialport');
  const port = new SerialPort({
    path,
    baudRate: opts.baudRate ?? 9600,
    dataBits: 7,
    parity: 'even',
    stopBits: 2,
    rtscts: false,
    xon: false,
    xoff: false,
    autoOpen: false,
  });
  await new Promise<void>((res, rej) => port.open((e) => (e ? rej(e) : res())));
  await new Promise<void>((res) => port.set({ dtr: true, rts: true }, () => res()));

  const buf: number[] = [];
  port.on('data', (chunk: Buffer) => { for (const b of chunk) buf.push(b); });

  const io: SerialIO = {
    write(bytes) {
      return new Promise<void>((res, rej) =>
        port.write(Buffer.from(bytes), (e) => (e ? rej(e) : port.drain(() => res()))));
    },
    async readByte(timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (buf.length) return buf.shift()!;
        await sleep(2);
      }
      return buf.length ? buf.shift()! : null;
    },
  };

  const close = () => new Promise<void>((res) => port.close(() => res()));

  const probe = async (ms = 1500): Promise<Uint8Array> => {
    buf.length = 0;
    await io.write(Uint8Array.from([CTRL.STX]));
    const out: number[] = [];
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const b = await io.readByte(Math.max(1, deadline - Date.now()));
      if (b != null) out.push(b);
    }
    return Uint8Array.from(out);
  };

  return { io, close, probe };
}
