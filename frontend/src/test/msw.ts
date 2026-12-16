import { setupServer } from "msw/node";

/**
 * The mock network for unit and component tests. It starts with no handlers:
 * each test adds the ones it needs with `server.use(...)`, and they're reset
 * after every test. A request no handler answers fails the test.
 */
export const server = setupServer();
