-- For an isolated staging database, not the production POR mirror.
BEGIN;
CREATE SCHEMA quote_desk_stage;
REVOKE ALL ON SCHEMA quote_desk_stage FROM PUBLIC;

CREATE TABLE quote_desk_stage.stock (
  sku text PRIMARY KEY,
  label text NOT NULL,
  capacity integer NOT NULL CHECK (capacity BETWEEN 0 AND 100000),
  substitute_group text
);
CREATE TABLE quote_desk_stage.reservation_request (
  quote_id text PRIMARY KEY CHECK (length(quote_id) BETWEEN 1 AND 100),
  sku text NOT NULL REFERENCES quote_desk_stage.stock,
  first_day date NOT NULL,
  pickup_day date NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  state text NOT NULL CHECK (state IN ('needs_resolution', 'reserved', 'cancelled')),
  shortage_when_checked integer NOT NULL CHECK (shortage_when_checked >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (pickup_day - first_day BETWEEN 0 AND 365)
);
CREATE INDEX staged_reserved_stock_days ON quote_desk_stage.reservation_request
  (sku, first_day, pickup_day) WHERE state = 'reserved';

CREATE FUNCTION quote_desk_stage.availability(p_sku text, p_first date, p_pickup date)
RETURNS integer LANGUAGE plpgsql STABLE SET search_path = pg_catalog AS $f$
DECLARE total integer; peak integer;
BEGIN
  IF p_first IS NULL OR p_pickup IS NULL OR NOT isfinite(p_first) OR NOT isfinite(p_pickup) OR
     p_pickup - p_first NOT BETWEEN 0 AND 365 THEN
    RAISE EXCEPTION 'Invalid rental dates' USING ERRCODE = '22023';
  END IF;
  SELECT capacity INTO STRICT total FROM quote_desk_stage.stock WHERE sku = p_sku;
  SELECT COALESCE(max(booked),0)::integer INTO peak
  FROM (
    SELECT COALESCE(sum(r.quantity),0) AS booked
    FROM generate_series(0,p_pickup-p_first) d(day_offset)
    LEFT JOIN quote_desk_stage.reservation_request r
      ON r.sku=p_sku AND r.state='reserved' AND r.first_day<=p_first+d.day_offset
      AND r.pickup_day>=p_first+d.day_offset
    GROUP BY d.day_offset
  ) slots;
  RETURN total - peak;
END
$f$;

CREATE FUNCTION quote_desk_stage.alternatives(p_sku text, p_first date, p_pickup date)
RETURNS TABLE (sku text, label text, available integer)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $f$
  SELECT a.sku, a.label, quote_desk_stage.availability(a.sku, p_first, p_pickup)
  FROM quote_desk_stage.stock src
  JOIN quote_desk_stage.stock a ON a.substitute_group = src.substitute_group AND a.sku <> src.sku
  WHERE src.sku = p_sku AND quote_desk_stage.availability(a.sku,p_first,p_pickup) > 0
  ORDER BY 3 DESC, 1
$f$;

CREATE FUNCTION quote_desk_stage.reserve_or_flag(
  p_quote text, p_sku text, p_first date, p_pickup date, p_quantity integer
) RETURNS quote_desk_stage.reservation_request
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog AS $f$
DECLARE current_row quote_desk_stage.reservation_request; shortage integer;
BEGIN
  IF p_quote IS NULL OR length(p_quote) NOT BETWEEN 1 AND 100 OR
      p_quantity IS NULL OR p_quantity NOT BETWEEN 1 AND 100000 THEN
    RAISE EXCEPTION 'Invalid quote or quantity' USING ERRCODE = '22023';
  END IF;
  -- One order for all writes: quote lock, then stock row lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('quote_desk_stage:' || p_quote, 0));
  SELECT * INTO current_row FROM quote_desk_stage.reservation_request WHERE quote_id = p_quote;
  IF FOUND AND (current_row.sku, current_row.first_day, current_row.pickup_day, current_row.quantity)
      IS DISTINCT FROM (p_sku, p_first, p_pickup, p_quantity) THEN
    RAISE EXCEPTION 'Quote request differs from the saved request; use an explicit revision'
      USING ERRCODE = '22023';
  END IF;
  IF current_row.state IN ('reserved','cancelled') THEN RETURN current_row; END IF;
  -- Staging writes use READ COMMITTED so availability reads see the last writer after the lock.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Reservation writes require read committed' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM quote_desk_stage.stock WHERE sku=p_sku FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown staging SKU' USING ERRCODE = '22023'; END IF;
  shortage := greatest(0, p_quantity - quote_desk_stage.availability(p_sku,p_first,p_pickup));
  INSERT INTO quote_desk_stage.reservation_request
    (quote_id, sku, first_day, pickup_day, quantity, state, shortage_when_checked)
  VALUES (p_quote, p_sku, p_first,p_pickup,p_quantity,
    CASE WHEN shortage>0 THEN 'needs_resolution' ELSE 'reserved' END, shortage)
  ON CONFLICT (quote_id) DO UPDATE SET state=EXCLUDED.state,
    shortage_when_checked=EXCLUDED.shortage_when_checked, checked_at=clock_timestamp()
  RETURNING * INTO current_row;
  RETURN current_row;
END
$f$;

CREATE FUNCTION quote_desk_stage.cancel_request(p_quote text)
RETURNS quote_desk_stage.reservation_request
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog AS $f$
DECLARE current_row quote_desk_stage.reservation_request;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('quote_desk_stage:' || p_quote, 0));
  SELECT * INTO STRICT current_row FROM quote_desk_stage.reservation_request WHERE quote_id=p_quote;
  IF current_row.state='cancelled' THEN RETURN current_row; END IF;
  PERFORM 1 FROM quote_desk_stage.stock WHERE sku=current_row.sku FOR UPDATE;
  UPDATE quote_desk_stage.reservation_request SET state='cancelled', checked_at=clock_timestamp()
    WHERE quote_id=p_quote RETURNING * INTO current_row;
  RETURN current_row;
END
$f$;

-- Stable read model for the staff panel; Mike should use a narrow server-side
-- read endpoint backed by availability() or this same read model.
CREATE FUNCTION quote_desk_stage.resolution_snapshot(p_quote text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog AS $f$
  SELECT jsonb_build_object(
    'quote_id', r.quote_id,
    'state', r.state,
    'sku', r.sku,
    'requested', r.quantity,
    'first_day', r.first_day,
    'pickup_day', r.pickup_day,
    'available_to_new_requests', numbers.free,
    'shortage_now', CASE WHEN r.state='needs_resolution' THEN greatest(0,r.quantity-numbers.free) END,
    'days_until_first_day', r.first_day - (statement_timestamp() AT TIME ZONE 'America/Chicago')::date,
    'alternatives', CASE WHEN r.state='needs_resolution' THEN COALESCE((
      SELECT jsonb_agg(to_jsonb(a) ORDER BY a.available DESC,a.sku)
      FROM quote_desk_stage.alternatives(r.sku,r.first_day,r.pickup_day) a
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'source', 'Quote Desk staging inventory'
  )
  FROM quote_desk_stage.reservation_request r
  CROSS JOIN LATERAL (
    SELECT quote_desk_stage.availability(r.sku,r.first_day,r.pickup_day) AS free
  ) numbers
  WHERE r.quote_id=p_quote
$f$;

REVOKE ALL ON ALL TABLES IN SCHEMA quote_desk_stage FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA quote_desk_stage FROM PUBLIC;
COMMIT;
