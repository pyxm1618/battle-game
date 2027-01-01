CREATE TABLE IF NOT EXISTS bg_player (
 id text PRIMARY KEY, environment text NOT NULL, app_id text NOT NULL, subject text NOT NULL,
 UNIQUE(environment,app_id,subject)
);
CREATE TABLE IF NOT EXISTS bg_session (
 digest text PRIMARY KEY, player_id text NOT NULL REFERENCES bg_player(id),
 environment text NOT NULL, app_id text NOT NULL, expires_ms bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS bg_release (
 id text PRIMARY KEY, topic text NOT NULL, questions jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS bg_bank (
 topic text PRIMARY KEY, active_release_id text REFERENCES bg_release(id)
);
CREATE TABLE IF NOT EXISTS bg_match (
 id text PRIMARY KEY, room_id text UNIQUE NOT NULL, release_id text NOT NULL REFERENCES bg_release(id),
 pack_id text UNIQUE NOT NULL, participants jsonb NOT NULL, rule jsonb NOT NULL, pack jsonb NOT NULL,
 phase text NOT NULL CHECK (phase IN ('open','reveal','finished','aborted')), round_no integer NOT NULL,
 opened_ms bigint NOT NULL, deadline_ms bigint NOT NULL, reveal_until_ms bigint,
 revision integer NOT NULL CHECK(revision>=1)
);
CREATE TABLE IF NOT EXISTS bg_answer (
 match_id text NOT NULL REFERENCES bg_match(id), round_no integer NOT NULL, player_id text NOT NULL REFERENCES bg_player(id),
 option_id text NOT NULL, received_ms bigint NOT NULL, score integer NOT NULL CHECK(score>=0),
 PRIMARY KEY(match_id,round_no,player_id)
);
CREATE TABLE IF NOT EXISTS bg_result (
 match_id text PRIMARY KEY REFERENCES bg_match(id), scores jsonb NOT NULL, settled_ms bigint NOT NULL
);
