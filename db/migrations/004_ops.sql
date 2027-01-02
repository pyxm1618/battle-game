-- Additive only: no seed, no auto-release, no implicit staff credentials.
CREATE TABLE IF NOT EXISTS bg_ops_taxon (
 environment text NOT NULL, app_id text NOT NULL, kind text NOT NULL CHECK(kind IN('category','topic')),
 id text NOT NULL, label text NOT NULL, rev integer NOT NULL DEFAULT 1, draft_id text,
 PRIMARY KEY(environment,app_id,kind,id)
);
CREATE TABLE IF NOT EXISTS bg_ops_draft (
 id text PRIMARY KEY,environment text NOT NULL,app_id text NOT NULL,topic text NOT NULL,
 rows jsonb NOT NULL,created_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bg_ops_question (
 environment text NOT NULL, app_id text NOT NULL, topic text NOT NULL, id text NOT NULL,
 version text NOT NULL, contents jsonb NOT NULL, PRIMARY KEY(environment,app_id,topic,id,version)
);
CREATE TABLE IF NOT EXISTS bg_ops_ticket (
 id text PRIMARY KEY,environment text NOT NULL,app_id text NOT NULL,player_id text NOT NULL REFERENCES bg_player(id),
 kind text NOT NULL CHECK(kind IN('feedback','report','correction')),text text NOT NULL,
 match_id text,subject_id text,round_no integer,revision integer NOT NULL DEFAULT 1,
 status text NOT NULL DEFAULT 'open' CHECK(status IN('open','resolved','dismissed')),
 reply text,client_ref text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(player_id,client_ref)
);
CREATE TABLE IF NOT EXISTS bg_ops_request (
 id text PRIMARY KEY,environment text NOT NULL,app_id text NOT NULL,actor text NOT NULL,
 client_ref text NOT NULL,kind text NOT NULL,target text NOT NULL,expected_rev integer NOT NULL,
 facts jsonb NOT NULL,version_ref text,reason text NOT NULL,evidence text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected','stale')),
 decision_by text,decision_note text,created_at timestamptz NOT NULL DEFAULT now(),decided_at timestamptz,
 UNIQUE(environment,app_id,actor,client_ref)
);
CREATE TABLE IF NOT EXISTS bg_ops_audit (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, environment text NOT NULL,app_id text NOT NULL,
 actor text NOT NULL, action text NOT NULL,target text, outcome text NOT NULL, reason text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bg_ops_audit ADD COLUMN IF NOT EXISTS request_id text;
CREATE INDEX IF NOT EXISTS bg_ops_audit_scope ON bg_ops_audit(environment,app_id,seq DESC);
CREATE INDEX IF NOT EXISTS bg_ops_ticket_scope ON bg_ops_ticket(environment,app_id,created_at DESC);
CREATE INDEX IF NOT EXISTS bg_ops_request_scope ON bg_ops_request(environment,app_id,created_at DESC);
CREATE TABLE IF NOT EXISTS bg_ops_session (
 digest text PRIMARY KEY, environment text NOT NULL,app_id text NOT NULL, staff text NOT NULL,
 credential_fingerprint text NOT NULL,expires_ms bigint NOT NULL
);
