<script lang="ts" module>
  import type { EventKind } from "../sim/protocol";

  /** Marker outlines in a box from -5 to 5, shared by the timeline canvas and the event lists. */
  export const EVENT_SHAPES: Record<EventKind, string> = {
    transition: "M0 -4.5 4.5 0 0 4.5 -4.5 0Z",
    impact: "M0 4.5 -4.5 -3.5 4.5 -3.5Z",
    eruption: "M-4.5 4.5 -1.3 -0.8H1.3L4.5 4.5Z M0 -1.8A1.5 1.5 0 1 1 0.01 -1.8Z",
    massExtinction: "M-4 -2.5 -2.5 -4 0 -1.5 2.5 -4 4 -2.5 1.5 0 4 2.5 2.5 4 0 1.5 -2.5 4 -4 2.5 -1.5 0Z",
    trigger: "M0 -3A3 3 0 1 1 -0.01 -3Z",
    feature: "M-3.5 -3.5H3.5V3.5H-3.5Z",
  };
</script>

<script lang="ts">
  import { EVENT_KINDS } from "./labels";

  let { kind }: { kind: EventKind } = $props();
</script>

<svg viewBox="-5 -5 10 10" width="11" height="11" role="img" aria-label={EVENT_KINDS[kind].name}>
  <path d={EVENT_SHAPES[kind]} fill={EVENT_KINDS[kind].colour} />
</svg>

<style>
  svg {
    flex: none;
  }
</style>
