-- Versioned non-monetary growth. Only finished scoped human-v-human matches.
CREATE TABLE IF NOT EXISTS bg_rating_event(
 match_id text NOT NULL REFERENCES bg_result(match_id),player_id text NOT NULL REFERENCES bg_player(id),
 environment text NOT NULL,app_id text NOT NULL,settled_ms bigint NOT NULL,
 outcome text NOT NULL CHECK(outcome IN('win','draw','loss')),
 delta integer NOT NULL CHECK(delta>=0),policy text NOT NULL,
 PRIMARY KEY(match_id,player_id)
);
CREATE INDEX IF NOT EXISTS bg_rating_scope_period ON bg_rating_event(environment,app_id,settled_ms,player_id);
CREATE TABLE IF NOT EXISTS bg_public_share(
 token text PRIMARY KEY, environment text NOT NULL, app_id text NOT NULL,
 owner_id text NOT NULL REFERENCES bg_player(id),match_id text NOT NULL REFERENCES bg_result(match_id),
 summary jsonb NOT NULL,expires_ms bigint NOT NULL,
 UNIQUE(environment,app_id,owner_id,match_id)
);
CREATE TABLE IF NOT EXISTS bg_friend_sync(
 environment text NOT NULL,app_id text NOT NULL,player_id text NOT NULL REFERENCES bg_player(id),
 revision bigint NOT NULL CHECK(revision>=0),points bigint NOT NULL CHECK(points>=0),
 state text NOT NULL CHECK(state IN('unavailable','pending','synced','failed')),
 confirmed_ms bigint,PRIMARY KEY(environment,app_id,player_id)
);
