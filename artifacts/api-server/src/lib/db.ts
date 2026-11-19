// Compatibility import for existing modules. All application consumers MUST
// share the pool whose backend, role and TLS are verified at startup.
export { pool as default } from "@workspace/db";
