import { createEmbeddingHandler } from "./handler.ts";

declare const EdgeRuntime: { waitUntil(task: Promise<void>): void };
Deno.serve(createEmbeddingHandler({ env: name => Deno.env.get(name),
  background: task => EdgeRuntime.waitUntil(task) }));
