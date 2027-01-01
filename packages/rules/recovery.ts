// M0 server-held seat is authoritative; client policy covers that whole
// grace window with finite SDK retries, not a second reservation timer.
export const MATCH_SEAT_GRACE_MS=8000;
export const MATCH_RETRY_INTERVAL_MS=250;
// A silent native SocketTask must not consume the remaining grace window.
export const MATCH_RETRY_CONNECT_TIMEOUT_MS=1500;
// Allow for detection skew and final transport/SDK response, not extra seat time.
export const MATCH_CLIENT_RECOVERY_MS=MATCH_SEAT_GRACE_MS+1500;
