/**
 * The demo as a Worker entry of its own (`wrangler.demo.jsonc` points here).
 *
 * A separate entry on purpose: the real Worker's module builds the OAuth provider at import time, and the demo has no
 * sign-in to offer. This file loads the demo and nothing else, so deploying the demo cannot involve the OAuth path.
 */
import { demoWorker } from "./worker";

export default {
	fetch: (request: Request): Promise<Response> => demoWorker(request),
};
