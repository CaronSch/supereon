/** Gives sim.spec.ts the bare client, without panels or renderers. */
import { createSimClient } from "../src/sim/client";
import type { SimEvent, SimStatus } from "../src/sim/protocol";

const client = createSimClient();
const seen = {
  status: null as SimStatus | null,
  year: 0,
  frames: 0,
  events: [] as SimEvent[],
  errors: [] as string[],
};
client.onStatus((status) => {
  seen.status = status;
});
client.onFrame((frame) => {
  seen.year = frame.metrics.year;
  seen.frames++;
});
client.onEvent((event) => seen.events.push(event));
client.onError((message) => seen.errors.push(message));

const page = { client, seen };
declare global {
  interface Window {
    sim: typeof page;
  }
}
window.sim = page;
