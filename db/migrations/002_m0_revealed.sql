-- Keep a monotonic committed reveal boundary even when a match is later aborted.
-- Legacy isolated M0 rows preserve reveal_until_ms through abort; use that marker only
-- for migration, then use the persisted count for all projections.
ALTER TABLE bg_match ADD COLUMN IF NOT EXISTS revealed_count integer;
UPDATE bg_match SET revealed_count=round_no+
 CASE WHEN phase IN ('reveal','finished') OR (phase='aborted' AND reveal_until_ms IS NOT NULL)
      THEN 1 ELSE 0 END
 WHERE revealed_count IS NULL;
ALTER TABLE bg_match ALTER COLUMN revealed_count SET DEFAULT 0;
ALTER TABLE bg_match ALTER COLUMN revealed_count SET NOT NULL;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='bg_match'::regclass AND conname='bg_match_revealed_count_valid') THEN
  ALTER TABLE bg_match ADD CONSTRAINT bg_match_revealed_count_valid CHECK (
   revealed_count>=0 AND revealed_count<=jsonb_array_length(pack) AND (
    (phase='open' AND revealed_count=round_no) OR
    (phase IN ('reveal','finished') AND revealed_count=round_no+1) OR
    (phase='aborted' AND revealed_count IN (round_no,round_no+1))
   )
  );
 END IF;
END $$;
