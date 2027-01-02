CREATE TABLE IF NOT EXISTS bg_ad_policy(
 environment text NOT NULL,app_id text NOT NULL,revision integer NOT NULL CHECK(revision>=1),
 unit text NOT NULL DEFAULT '',enabled boolean NOT NULL DEFAULT false,min_interval_ms integer NOT NULL DEFAULT 120000,
 authorization_ref text NOT NULL DEFAULT '',PRIMARY KEY(environment,app_id)
);
CREATE TABLE IF NOT EXISTS bg_ad_proposal(
 id text PRIMARY KEY,environment text NOT NULL,app_id text NOT NULL,actor text NOT NULL,client_ref text NOT NULL,
 expected_rev integer NOT NULL,policy jsonb NOT NULL,reason text NOT NULL,evidence text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected','stale')),
 decision_by text,decision_note text,created_ms bigint NOT NULL,
 UNIQUE(environment,app_id,actor,client_ref)
);
CREATE TABLE IF NOT EXISTS bg_ad_opportunity(
 id text PRIMARY KEY,environment text NOT NULL,app_id text NOT NULL,player_id text NOT NULL REFERENCES bg_player(id),
 match_id text NOT NULL REFERENCES bg_result(match_id),revision integer NOT NULL,unit text NOT NULL,
 simulation boolean NOT NULL,issued_ms bigint NOT NULL,expires_ms bigint NOT NULL,
 state text NOT NULL CHECK(state IN('issued','validated','closed','failed','cancelled')),
 UNIQUE(environment,app_id,player_id,match_id)
);
CREATE INDEX IF NOT EXISTS bg_ad_opp_player ON bg_ad_opportunity(environment,app_id,player_id,issued_ms DESC);
CREATE TABLE IF NOT EXISTS bg_ad_event(
 opportunity_id text NOT NULL REFERENCES bg_ad_opportunity(id),event text NOT NULL CHECK(event IN('load','show','close','error','cancel')),
 at_ms bigint NOT NULL,PRIMARY KEY(opportunity_id,event)
);
CREATE TABLE IF NOT EXISTS bg_ad_income(
 environment text NOT NULL,app_id text NOT NULL,reference text NOT NULL,kind text NOT NULL CHECK(kind IN('synthetic','official')),
 period_start text NOT NULL,period_end text NOT NULL,timezone text NOT NULL,currency text NOT NULL,metric text NOT NULL,
 amount_minor bigint NOT NULL CHECK(amount_minor>=0),created_ms bigint NOT NULL,actor text NOT NULL,
 PRIMARY KEY(environment,app_id,reference)
);
