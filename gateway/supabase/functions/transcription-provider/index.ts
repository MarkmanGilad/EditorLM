import { createProviderHandler } from "./handler.mjs";

Deno.serve(createProviderHandler((name: string) => Deno.env.get(name)));
