-- Add only; preserved M0 data retains explicit legacy scope, never counted as product ranking.
ALTER TABLE bg_player ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'human' CHECK (kind IN ('human','bot'));
ALTER TABLE bg_player ADD COLUMN IF NOT EXISTS display_name text NOT NULL DEFAULT '玩家';
ALTER TABLE bg_player ADD COLUMN IF NOT EXISTS avatar text DEFAULT 'blue';
ALTER TABLE bg_player ADD COLUMN IF NOT EXISTS disabled boolean NOT NULL DEFAULT false;
ALTER TABLE bg_player ADD COLUMN IF NOT EXISTS profile_revision integer NOT NULL DEFAULT 1 CHECK (profile_revision>=1);
ALTER TABLE bg_match ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'random' CHECK (mode IN ('random','friend','bot'));
ALTER TABLE bg_match ADD COLUMN IF NOT EXISTS topic text NOT NULL DEFAULT 'm0';
ALTER TABLE bg_match ADD COLUMN IF NOT EXISTS environment text NOT NULL DEFAULT 'legacy';
ALTER TABLE bg_match ADD COLUMN IF NOT EXISTS app_id text NOT NULL DEFAULT 'legacy';
CREATE INDEX IF NOT EXISTS bg_match_scope_phase_idx ON bg_match(environment,app_id,phase);
