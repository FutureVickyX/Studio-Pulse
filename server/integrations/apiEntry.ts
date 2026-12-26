import { createIntegrationApi } from './api';
import { connectServices } from './runtime';

declare const Deno: { serve(handler: (request: Request) => Promise<Response>): void };

Deno.serve(createIntegrationApi(connectServices));
