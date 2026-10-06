import { describe, it, expect } from "vitest";
import { query } from "@/lib/db/client";

describe("Database Cosine Distance Function Correctness", () => {
  async function computeDistance(a: number[] | null, b: number[] | null): Promise<number> {
    const res = await query<{ dist: number }>(
      `SELECT public.cosine_distance($1::float8[], $2::float8[]) as dist`,
      [a, b]
    );
    return Number(res.rows[0].dist);
  }

  it("should return 0.0 for identical unit vectors", async () => {
    const dist = await computeDistance([1.0, 0.0, 0.0], [1.0, 0.0, 0.0]);
    expect(dist).toBe(0.0);
  });

  it("should return 1.0 for orthogonal vectors", async () => {
    const dist = await computeDistance([1.0, 0.0, 0.0], [0.0, 1.0, 0.0]);
    expect(dist).toBe(1.0);
  });

  it("should return 2.0 for opposite vectors", async () => {
    const dist = await computeDistance([1.0, 0.0, 0.0], [-1.0, 0.0, 0.0]);
    expect(dist).toBe(2.0);
  });

  it("should return 2.0 when either vector is NULL", async () => {
    const dist1 = await computeDistance(null, [1.0, 0.0]);
    const dist2 = await computeDistance([1.0, 0.0], null);
    const dist3 = await computeDistance(null, null);
    expect(dist1).toBe(2.0);
    expect(dist2).toBe(2.0);
    expect(dist3).toBe(2.0);
  });

  it("should return 2.0 for empty arrays", async () => {
    const dist1 = await computeDistance([], [1.0, 0.0]);
    const dist2 = await computeDistance([1.0, 0.0], []);
    const dist3 = await computeDistance([], []);
    expect(dist1).toBe(2.0);
    expect(dist2).toBe(2.0);
    expect(dist3).toBe(2.0);
  });

  it("should return 2.0 for dimension mismatches", async () => {
    const dist = await computeDistance([1.0, 0.0], [1.0, 0.0, 0.0]);
    expect(dist).toBe(2.0);
  });

  it("should return 2.0 for zero vectors", async () => {
    const dist1 = await computeDistance([0.0, 0.0, 0.0], [1.0, 2.0, 3.0]);
    const dist2 = await computeDistance([1.0, 2.0, 3.0], [0.0, 0.0, 0.0]);
    const dist3 = await computeDistance([0.0, 0.0, 0.0], [0.0, 0.0, 0.0]);
    expect(dist1).toBe(2.0);
    expect(dist2).toBe(2.0);
    expect(dist3).toBe(2.0);
  });

  it("should return 2.0 for vectors containing NaN or Infinity without throwing errors", async () => {
    const res = await query<{ dist_nan: number; dist_inf: number; dist_neg_inf: number }>(
      `SELECT 
        public.cosine_distance(ARRAY[1.0, 'NaN'::float8]::float8[], ARRAY[1.0, 0.0]::float8[]) as dist_nan,
        public.cosine_distance(ARRAY[1.0, 'Infinity'::float8]::float8[], ARRAY[1.0, 0.0]::float8[]) as dist_inf,
        public.cosine_distance(ARRAY[1.0, '-Infinity'::float8]::float8[], ARRAY[1.0, 0.0]::float8[]) as dist_neg_inf
      `
    );
    expect(Number(res.rows[0].dist_nan)).toBe(2.0);
    expect(Number(res.rows[0].dist_inf)).toBe(2.0);
    expect(Number(res.rows[0].dist_neg_inf)).toBe(2.0);
  });

  it("should safely return 2.0 on extreme arithmetic overflow without aborting transaction", async () => {
    const res = await query<{ dist_overflow: number }>(
      `SELECT public.cosine_distance(ARRAY[1e200, 2e200]::float8[], ARRAY[1e200, 2e200]::float8[]) as dist_overflow`
    );
    expect(Number(res.rows[0].dist_overflow)).toBe(2.0);
  });

  it("should handle very small finite values accurately", async () => {
    const dist = await computeDistance([1e-150, 2e-150], [1e-150, 2e-150]);
    expect(dist).toBeCloseTo(0.0, 10);
  });
});
