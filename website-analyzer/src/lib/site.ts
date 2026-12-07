/** The public origin of the Growth Intelligence app, without a trailing slash. */
export const BASE_URL = (process.env.PUBLIC_BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
