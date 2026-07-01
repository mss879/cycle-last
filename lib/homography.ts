// Planar homography utilities.
//
// The measurement principle: a foot resting flat on the floor is (very nearly)
// coplanar with a reference object of known dimensions resting on the same floor.
// A single camera image of a plane is related to the real plane by a projective
// transform (a homography). If we know the real-world coordinates of four points
// on that plane (the corners of the reference), we can recover the homography and
// then map ANY image point to real-world millimetres — automatically correcting
// for camera tilt / perspective, which is the single largest source of error in
// naive "pixels x scale" measurement.

export type Point = { x: number; y: number };

// A 3x3 homography flattened row-major: [h11,h12,h13,h21,h22,h23,h31,h32,h33].
export type Homography = number[];

/**
 * Solve a dense linear system A·x = b using Gaussian elimination with partial
 * pivoting. `A` is an n×n row-major matrix, `b` has length n.
 */
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  // Augmented matrix [A | b].
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    // Partial pivot: find the row with the largest magnitude in this column.
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) {
      throw new Error(
        "Singular system — the four reference corners do not form a valid quadrilateral.",
      );
    }
    [M[col], M[pivot]] = [M[pivot], M[col]];

    // Eliminate this column from every other row.
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col] / M[col][col];
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }

  return M.map((row, i) => row[n] / row[i]);
}

/**
 * Compute the homography mapping four source points to four destination points.
 * With exactly four correspondences and the convention h33 = 1, this reduces to
 * an 8×8 linear system (the Direct Linear Transform).
 */
export function computeHomography(src: Point[], dst: Point[]): Homography {
  if (src.length !== 4 || dst.length !== 4) {
    throw new Error("computeHomography requires exactly 4 correspondences.");
  }

  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: X, y: Y } = dst[i];
    // X = (h11 x + h12 y + h13) / (h31 x + h32 y + 1)
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]);
    b.push(X);
    // Y = (h21 x + h22 y + h23) / (h31 x + h32 y + 1)
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]);
    b.push(Y);
  }

  const h = solveLinearSystem(A, b); // 8 unknowns; h33 fixed to 1.
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/** Map a point through a homography. */
export function applyHomography(H: Homography, p: Point): Point {
  const denom = H[6] * p.x + H[7] * p.y + H[8];
  return {
    x: (H[0] * p.x + H[1] * p.y + H[2]) / denom,
    y: (H[3] * p.x + H[4] * p.y + H[5]) / denom,
  };
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Build the real-world (millimetre) coordinates for the four reference corners,
 * given the corners as placed in the image (cyclic order c0→c1→c2→c3) and the
 * reference's two physical side lengths.
 *
 * The orientation is inferred automatically: whichever pair of opposite edges is
 * longer in pixels is assigned the longer physical side. This makes the tool
 * indifferent to whether the sheet is portrait or landscape, or which corner the
 * user started from — a big usability win, and measured length is invariant to
 * the rigid orientation of the world frame anyway.
 */
export function referenceWorldPoints(
  corners: Point[],
  sideA: number,
  sideB: number,
): Point[] {
  const e01 = distance(corners[0], corners[1]);
  const e12 = distance(corners[1], corners[2]);
  const e23 = distance(corners[2], corners[3]);
  const e30 = distance(corners[3], corners[0]);

  const dir1 = (e01 + e23) / 2; // edges c0-c1 and c2-c3
  const dir2 = (e12 + e30) / 2; // edges c1-c2 and c3-c0

  const longSide = Math.max(sideA, sideB);
  const shortSide = Math.min(sideA, sideB);

  let w: number, h: number;
  if (dir1 >= dir2) {
    w = longSide;
    h = shortSide;
  } else {
    w = shortSide;
    h = longSide;
  }

  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
}

export type Calibration = {
  H: Homography;
  /** Real-world size of the reference rectangle actually used, in mm. */
  world: { w: number; h: number };
  /** Approx. real millimetres represented by one image pixel near the reference. */
  mmPerPixel: number;
};

/**
 * Produce a full calibration from the image-space corners and the reference's
 * physical dimensions.
 */
export function calibrate(
  corners: Point[],
  sideA: number,
  sideB: number,
): Calibration {
  const world = referenceWorldPoints(corners, sideA, sideB);
  const H = computeHomography(corners, world);

  const pixelPerimeter =
    distance(corners[0], corners[1]) +
    distance(corners[1], corners[2]) +
    distance(corners[2], corners[3]) +
    distance(corners[3], corners[0]);
  const realPerimeter = 2 * (world[1].x + world[2].y);

  return {
    H,
    world: { w: world[1].x, h: world[2].y },
    mmPerPixel: realPerimeter / pixelPerimeter,
  };
}

/** Measure the real-world distance (mm) between two image points. */
export function measureMm(H: Homography, a: Point, b: Point): number {
  return distance(applyHomography(H, a), applyHomography(H, b));
}
