-- ============================================================
-- Migration 071: shared rides skip GPS jumps when drawing a track
-- ============================================================
-- Deploy order: none (independent of the Worker version). After applying,
-- the queued refresh_views jobs drain the stuck dates on their own.
--
-- WHY
-- Production, 2026-12-20 (read-only diagnosis, see the PR): every
-- refresh_views job since 2026-12-17 20:40 UTC failed with "canceling
-- statement due to statement timeout". A Strava history import marked 295
-- dates from 2012 to 2015 dirty; each process_ride_pairs step takes the
-- newest 60 of them, and that batch always included 2014-07-14. One bayway
-- ride that day has a summary polyline that jumps 1,090 km to eastern
-- Washington and back. sf2g_polyline_cells densified both legs every 25 m
-- (87,000 points, 13,244 cells on a straight diagonal), and
-- sf2g_cells_near then spent ~50-70 s deduplicating the 331,000 neighbour
-- cells: cells on a long diagonal hash to few buckets (int8 hashing XORs the
-- two halves of the key, which move together on a diagonal), so the hash
-- aggregate spilled into ~41,000 batches. The step rolled back each time,
-- so no date ever cleared and shared rides stopped updating everywhere.
--
-- WHAT
-- A track segment longer than 10 km between two summary points is treated
-- as a jump: the far point keeps its own cell, but no line is drawn to it.
-- Summary polylines on SF2G routes have segments of at most a few km (the
-- fixtures max out at 4.5 km), so every other track keeps exactly the same
-- cells; existing pairs keep their cached shares (tracks_md5 is unchanged).

CREATE OR REPLACE FUNCTION sf2g_polyline_cells(encoded text)
RETURNS bigint[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE STRICT
SET search_path = public
AS $$
DECLARE
  buf bytea := convert_to(encoded, 'UTF8');
  len int := length(buf);
  pos int := 0;
  part int;
  b int;
  shift int;
  result bigint;
  ilat bigint := 0;
  ilng bigint := 0;
  x double precision;
  y double precision;
  px double precision;
  py double precision;
  is_first boolean := true;
  dist double precision;
  steps int;
  j int;
  k int := 0;
  cells bigint[] := '{}';
BEGIN
  WHILE pos < len LOOP
    FOR part IN 1..2 LOOP
      shift := 0;
      result := 0;
      LOOP
        EXIT WHEN pos >= len;
        b := get_byte(buf, pos) - 63;
        pos := pos + 1;
        result := result | ((b & 31)::bigint << shift);
        shift := shift + 5;
        EXIT WHEN b < 32;
      END LOOP;
      IF (result & 1) = 1 THEN
        result := ~(result >> 1);
      ELSE
        result := result >> 1;
      END IF;
      IF part = 1 THEN ilat := ilat + result; ELSE ilng := ilng + result; END IF;
    END LOOP;

    -- metres: 1e-5° of longitude ≈ 0.8821 m at 37.6° N, of latitude ≈ 1.10574 m
    x := ilng * 0.8821::double precision;
    y := ilat * 1.10574::double precision;
    IF is_first THEN
      k := k + 1;
      cells[k] := (floor(x / 100)::bigint << 32) + (floor(y / 100)::bigint + 2147483648);
      is_first := false;
    ELSE
      dist := sqrt((x - px) ^ 2 + (y - py) ^ 2);
      IF dist > 10000 THEN
        -- A jump, not a road: a GPS glitch (one 2014 ride jumps 1,090 km to
        -- Washington and back) or a recording gap. Keep the point's own cell
        -- and draw no line to it.
        k := k + 1;
        cells[k] := (floor(x / 100)::bigint << 32) + (floor(y / 100)::bigint + 2147483648);
      ELSE
        steps := greatest(1, ceil(dist / 25)::int);
        FOR j IN 1..steps LOOP
          k := k + 1;
          cells[k] := (floor((px + (x - px) * j / steps) / 100)::bigint << 32)
                      + (floor((py + (y - py) * j / steps) / 100)::bigint + 2147483648);
        END LOOP;
      END IF;
    END IF;
    px := x;
    py := y;
  END LOOP;

  RETURN ARRAY(SELECT DISTINCT c FROM unnest(cells) c ORDER BY c);
END;
$$;

-- (Grants unchanged: CREATE OR REPLACE keeps the function's privileges.)
