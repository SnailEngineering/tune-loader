import { open } from 'node:fs/promises';

/**
 * Unit tests skip waiting for the disk itself: on a Mac that takes milliseconds per call, and
 * hundreds of card saves at once queue up until tests time out. What a power cut leaves can't be
 * seen from here anyway. Integration and app tests do the real thing.
 */
const handle = await open(import.meta.filename);
const proto = Object.getPrototypeOf(handle) as { sync: () => Promise<void> };
await handle.close();
proto.sync = async () => undefined;
