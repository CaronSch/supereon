// Plain tsc cannot look inside components; svelte-check can. Must stay a script: with a top-level
// import, the wildcard would no longer declare anything.
declare module "*.svelte" {
  import type { Component } from "svelte";
  const component: Component;
  export default component;
}
