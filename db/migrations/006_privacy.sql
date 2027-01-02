CREATE TABLE IF NOT EXISTS bg_privacy_request(
 id text PRIMARY KEY,environment text NOT NULL,app_id text NOT NULL,player_id text NOT NULL REFERENCES bg_player(id),
 kind text NOT NULL CHECK(kind IN('access','delete')),reason text NOT NULL,client_ref text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','completed','rejected')),
 result jsonb,revision int NOT NULL DEFAULT 1,created_ms bigint NOT NULL,completed_ms bigint,
 UNIQUE(environment,app_id,player_id,client_ref)
);
CREATE INDEX IF NOT EXISTS bg_privacy_scope ON bg_privacy_request(environment,app_id,status,created_ms);
