import type { SerialIO } from './transfer.js';

/** True when the browser exposes the Web Serial API (Chrome/Edge, not Safari/Firefox). */
export function webSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

export type WebSerialConn = { io: SerialIO; close: () => Promise<void> };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Prompt the user to pick a serial port and open it with the ND960's fixed
 * framing (9600 7E2, DTR/RTS asserted, no OS flow control — the protocol layer
 * handles XON/XOFF). Returns a `SerialIO` that the transfer functions consume.
 */
export async function connectWebSerial(baudRate = 9600): Promise<WebSerialConn> {
  const port = await navigator.serial.requestPort();
  await port.open({ baudRate, dataBits: 7, parity: 'even', stopBits: 2, flowControl: 'none' });
  try { await port.setSignals({ dataTerminalReady: true, requestToSend: true }); } catch { /* not fatal */ }

  const buf: number[] = [];
  const reader = port.readable!.getReader();
  let reading = true;
  const loop = (async () => {
    try {
      while (reading) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) for (const b of value) buf.push(b);
      }
    } catch { /* cancelled on close */ }
  })();

  const writer = port.writable!.getWriter();

  const io: SerialIO = {
    async write(bytes) { await writer.write(bytes); },
    async readByte(timeoutMs) {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        if (buf.length) return buf.shift()!;
        await sleep(2);
      }
      return buf.length ? buf.shift()! : null;
    },
  };

  const close = async () => {
    reading = false;
    try { await reader.cancel(); } catch { /* ignore */ }
    try { reader.releaseLock(); } catch { /* ignore */ }
    await loop.catch(() => {});
    try { await writer.close(); } catch { /* ignore */ }
    try { writer.releaseLock(); } catch { /* ignore */ }
    try { await port.close(); } catch { /* ignore */ }
  };

  return { io, close };
}
