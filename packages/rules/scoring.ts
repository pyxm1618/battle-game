// Adapted from English PK MIT server/scoring.js (bc67d1a1).
// Keep the authoritative server-receive cutoff; M0 fixture uses a configurable fixed point value,
// not the upstream speed bonus or final-three multiplier. Production scoring is not decided.
export function points(receivedAt:number, openedAt:number, deadline:number, correct:boolean, correctPoints:number):number {
 return correct && receivedAt>=openedAt && receivedAt<deadline ? correctPoints : 0;
}
