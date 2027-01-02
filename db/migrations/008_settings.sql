CREATE TABLE IF NOT EXISTS bg_player_settings(
 player_id text PRIMARY KEY REFERENCES bg_player(id),environment text NOT NULL,app_id text NOT NULL,
 music boolean NOT NULL DEFAULT true,effects boolean NOT NULL DEFAULT true,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>=1)
);
