-- ==============================================================================
-- Migration 001: Extensions & Mathematical Functions
-- ==============================================================================
-- Enables required PostgreSQL extensions and defines fallback cosine distance calculation.

-- 1. Enable pgvector extension if available
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    CREATE EXTENSION IF NOT EXISTS vector;
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pgvector extension not installed on this system; using fallback array representation';
END $$;

-- 2. Enable UUID and cryptographic hashing extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 3. Hardened Cosine Distance Function for FLOAT8[] array fallback
-- Computes cosine distance = 1.0 - (dot_product / (|a| * |b|))
-- Strictly safe against NULL, empty vectors, mismatched dimensions, division by zero,
-- and float anomalies (NaN, Infinity). Clamped to [0.0, 2.0].
CREATE OR REPLACE FUNCTION public.cosine_distance(a float8[], b float8[])
RETURNS float8 AS $$
DECLARE
  dot_product float8 := 0;
  norm_a float8 := 0;
  norm_b float8 := 0;
  i int;
  dim int;
  raw_dist float8;
BEGIN
  IF a IS NULL OR b IS NULL THEN
    RETURN 2.0;
  END IF;

  dim := cardinality(a);
  IF dim IS NULL OR dim = 0 OR dim != cardinality(b) THEN
    RETURN 2.0;
  END IF;

  FOR i IN 1..dim LOOP
    IF a[i] IS NULL OR b[i] IS NULL OR 
       a[i] = 'NaN'::float8 OR b[i] = 'NaN'::float8 OR 
       a[i] = 'Infinity'::float8 OR a[i] = '-Infinity'::float8 OR
       b[i] = 'Infinity'::float8 OR b[i] = '-Infinity'::float8 THEN
      RETURN 2.0;
    END IF;
    dot_product := dot_product + (a[i] * b[i]);
    norm_a := norm_a + (a[i] * a[i]);
    norm_b := norm_b + (b[i] * b[i]);
  END LOOP;

  IF norm_a = 0 OR norm_b = 0 THEN
    RETURN 2.0;
  END IF;

  raw_dist := 1.0 - (dot_product / (sqrt(norm_a) * sqrt(norm_b)));
  IF raw_dist = 'NaN'::float8 OR raw_dist = 'Infinity'::float8 OR raw_dist = '-Infinity'::float8 THEN
    RETURN 2.0;
  END IF;

  RETURN GREATEST(0.0, LEAST(2.0, raw_dist));
EXCEPTION
  WHEN OTHERS THEN
    RETURN 2.0;
END;
$$ LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE;
