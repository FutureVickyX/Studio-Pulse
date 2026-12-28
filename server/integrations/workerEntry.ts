import { connectServices } from './runtime';
import { createIntegrationWorker } from './worker';

declare const Deno: { serve(handler: (request: Request) => Promise<Response>): void };

Deno.serve(createIntegrationWorker(connectServices));
