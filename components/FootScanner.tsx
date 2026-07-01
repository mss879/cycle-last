"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  calibrate,
  measureMm,
  type Calibration,
  type Point,
} from "@/lib/homography";
import { computeSizes, REFERENCES, type Reference } from "@/lib/sizing";

type Step = "capture" | "calibrate" | "measure";
type InputMode = "camera" | "upload";
type DragTarget =
  | { kind: "corner"; index: number }
  | { kind: "foot"; which: "heel" | "toe" }
  | null;

/** Convert a client (screen) coordinate to the SVG's user-space coordinate. */
function clientToSvg(svg: SVGSVGElement, clientX: number, clientY: number): Point {
  const pt = svg.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const p = pt.matrixTransform(ctm.inverse());
  return { x: p.x, y: p.y };
}

/** Shoelace area of a polygon in pixel² units. */
function polygonArea(pts: Point[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    a += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(a) / 2;
}

const CORNER_LABELS = ["1", "2", "3", "4"];

export default function FootScanner() {
  const [step, setStep] = useState<Step>("capture");
  const [inputMode, setInputMode] = useState<InputMode>("camera");
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [reference, setReference] = useState<Reference>(REFERENCES[0]);
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  const [corners, setCorners] = useState<Point[]>([]);
  const [heel, setHeel] = useState<Point>({ x: 0, y: 0 });
  const [toe, setToe] = useState<Point>({ x: 0, y: 0 });

  const [activeDrag, setActiveDrag] = useState<DragTarget>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragTarget>(null);

  // ---- Camera lifecycle -------------------------------------------------
  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  useEffect(() => {
    if (step !== "capture" || inputMode !== "camera") {
      stopCamera();
      return;
    }
    let cancelled = false;
    navigator.mediaDevices
      ?.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        setCameraError(null);
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      })
      .catch((err: unknown) => {
        setCameraError(
          err instanceof Error ? err.message : "Camera unavailable on this device.",
        );
      });
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [step, inputMode, stopCamera]);

  useEffect(() => stopCamera, [stopCamera]);

  // ---- Loading an image (from camera or file) ---------------------------
  const loadImage = useCallback((src: string) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      setImageSrc(src);
      setDims({ w, h });
      // Sensible starting quad and foot markers.
      setCorners([
        { x: w * 0.3, y: h * 0.28 },
        { x: w * 0.7, y: h * 0.28 },
        { x: w * 0.7, y: h * 0.72 },
        { x: w * 0.3, y: h * 0.72 },
      ]);
      setHeel({ x: w * 0.5, y: h * 0.66 });
      setToe({ x: w * 0.5, y: h * 0.34 });
      setStep("calibrate");
    };
    img.src = src;
  }, []);

  const capturePhoto = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    loadImage(canvas.toDataURL("image/jpeg", 0.95));
    stopCamera();
  }, [loadImage, stopCamera]);

  const onFile = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => loadImage(reader.result as string);
      reader.readAsDataURL(file);
    },
    [loadImage],
  );

  const reset = useCallback(() => {
    setImageSrc(null);
    setCorners([]);
    setStep("capture");
  }, []);

  // ---- Calibration + measurement ---------------------------------------
  const calibration: Calibration | null = useMemo(() => {
    if (corners.length !== 4) return null;
    try {
      return calibrate(corners, reference.sideA, reference.sideB);
    } catch {
      return null;
    }
  }, [corners, reference]);

  const footLengthMm = useMemo(() => {
    if (!calibration) return null;
    return measureMm(calibration.H, heel, toe);
  }, [calibration, heel, toe]);

  const sizes = footLengthMm ? computeSizes(footLengthMm) : null;

  // Accuracy read-out based on how much real detail one pixel represents and
  // how large the reference is in frame.
  const quality = useMemo(() => {
    if (!calibration || dims.w === 0) return null;
    const areaFrac = polygonArea(corners) / (dims.w * dims.h);
    const mmpp = calibration.mmPerPixel;
    let rating: "Excellent" | "Good" | "Fair" | "Low" = "Low";
    if (mmpp < 0.35 && areaFrac > 0.06) rating = "Excellent";
    else if (mmpp < 0.6 && areaFrac > 0.04) rating = "Good";
    else if (mmpp < 1.0) rating = "Fair";
    return { mmpp, areaFrac, rating };
  }, [calibration, corners, dims]);

  // ---- Pointer dragging -------------------------------------------------
  const beginDrag = useCallback((e: React.PointerEvent, target: DragTarget) => {
    e.stopPropagation();
    dragRef.current = target;
    setActiveDrag(target);
    svgRef.current?.setPointerCapture(e.pointerId);
  }, []);

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const target = dragRef.current;
      const svg = svgRef.current;
      if (!target || !svg) return;
      const p = clientToSvg(svg, e.clientX, e.clientY);
      p.x = Math.max(0, Math.min(dims.w, p.x));
      p.y = Math.max(0, Math.min(dims.h, p.y));
      if (target.kind === "corner") {
        setCorners((prev) => {
          const next = [...prev];
          next[target.index] = p;
          return next;
        });
      } else if (target.which === "heel") {
        setHeel(p);
      } else {
        setToe(p);
      }
    },
    [dims],
  );

  const endDrag = useCallback((e: React.PointerEvent) => {
    dragRef.current = null;
    setActiveDrag(null);
    svgRef.current?.releasePointerCapture?.(e.pointerId);
  }, []);

  // ---- Derived drawing metrics -----------------------------------------
  const base = Math.max(dims.w, dims.h) || 1000;
  const rHandle = base * 0.014;
  const rRing = base * 0.03;
  const stroke = base * 0.004;
  const fontSize = base * 0.028;

  // Magnifier (loupe) position and geometry.
  const activePoint: Point | null = useMemo(() => {
    if (!activeDrag) return null;
    if (activeDrag.kind === "corner") return corners[activeDrag.index] ?? null;
    return activeDrag.which === "heel" ? heel : toe;
  }, [activeDrag, corners, heel, toe]);

  const loupe = useMemo(() => {
    if (!activePoint || dims.w === 0) return null;
    const R = Math.min(dims.w, dims.h) * 0.16;
    const margin = R * 0.3;
    const cx = activePoint.x < dims.w / 2 ? dims.w - R - margin : R + margin;
    const cy = R + margin;
    const zoom = 3.2;
    return { R, cx, cy, zoom };
  }, [activePoint, dims]);

  const activeColor = "#a3e635";

  // ---- Renderers --------------------------------------------------------
  const renderOverlay = () => {
    if (!imageSrc) return null;
    return (
      <svg
        ref={svgRef}
        viewBox={`0 0 ${dims.w} ${dims.h}`}
        className="w-full h-auto touch-none select-none rounded-xl"
        style={{ touchAction: "none" }}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <image href={imageSrc} x={0} y={0} width={dims.w} height={dims.h} />

        {/* Dim the area outside the reference during calibration for focus. */}
        {step === "calibrate" && corners.length === 4 && (
          <polygon
            points={corners.map((c) => `${c.x},${c.y}`).join(" ")}
            fill="rgba(163,230,53,0.10)"
            stroke={activeColor}
            strokeWidth={stroke}
            strokeLinejoin="round"
          />
        )}

        {step === "measure" && corners.length === 4 && (
          <polygon
            points={corners.map((c) => `${c.x},${c.y}`).join(" ")}
            fill="none"
            stroke="rgba(163,230,53,0.5)"
            strokeWidth={stroke * 0.7}
            strokeDasharray={`${stroke * 3} ${stroke * 3}`}
          />
        )}

        {/* Calibration corner handles. */}
        {step === "calibrate" &&
          corners.map((c, i) => (
            <g key={i} onPointerDown={(e) => beginDrag(e, { kind: "corner", index: i })}>
              <circle cx={c.x} cy={c.y} r={rRing} fill="transparent" />
              <line
                x1={c.x - rRing}
                y1={c.y}
                x2={c.x + rRing}
                y2={c.y}
                stroke={activeColor}
                strokeWidth={stroke}
              />
              <line
                x1={c.x}
                y1={c.y - rRing}
                x2={c.x}
                y2={c.y + rRing}
                stroke={activeColor}
                strokeWidth={stroke}
              />
              <circle
                cx={c.x}
                cy={c.y}
                r={rHandle}
                fill={activeColor}
                stroke="#0f172a"
                strokeWidth={stroke}
              />
              <text
                x={c.x + rRing * 1.1}
                y={c.y - rRing * 0.6}
                fill={activeColor}
                fontSize={fontSize}
                fontWeight={700}
              >
                {CORNER_LABELS[i]}
              </text>
            </g>
          ))}

        {/* Measurement (heel/toe) handles + connecting line. */}
        {step === "measure" && (
          <>
            <line
              x1={heel.x}
              y1={heel.y}
              x2={toe.x}
              y2={toe.y}
              stroke="#f97316"
              strokeWidth={stroke * 1.3}
            />
            {(
              [
                { p: heel, which: "heel" as const, label: "HEEL" },
                { p: toe, which: "toe" as const, label: "TOE" },
              ]
            ).map(({ p, which, label }) => (
              <g key={which} onPointerDown={(e) => beginDrag(e, { kind: "foot", which })}>
                <circle cx={p.x} cy={p.y} r={rRing} fill="transparent" />
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={rHandle * 1.15}
                  fill="#f97316"
                  stroke="#0f172a"
                  strokeWidth={stroke}
                />
                <text
                  x={p.x + rRing * 0.9}
                  y={p.y - rRing * 0.5}
                  fill="#f97316"
                  fontSize={fontSize}
                  fontWeight={800}
                >
                  {label}
                </text>
              </g>
            ))}
          </>
        )}

        {/* Precision magnifier. */}
        {loupe && activePoint && (
          <g>
            <defs>
              <clipPath id="loupe-clip">
                <circle cx={loupe.cx} cy={loupe.cy} r={loupe.R} />
              </clipPath>
            </defs>
            <circle
              cx={loupe.cx}
              cy={loupe.cy}
              r={loupe.R + stroke * 1.5}
              fill="#0f172a"
            />
            <g clipPath="url(#loupe-clip)">
              <g
                transform={`translate(${loupe.cx} ${loupe.cy}) scale(${loupe.zoom}) translate(${-activePoint.x} ${-activePoint.y})`}
              >
                <image href={imageSrc} x={0} y={0} width={dims.w} height={dims.h} />
              </g>
            </g>
            <line
              x1={loupe.cx - loupe.R}
              y1={loupe.cy}
              x2={loupe.cx + loupe.R}
              y2={loupe.cy}
              stroke={activeColor}
              strokeWidth={stroke}
            />
            <line
              x1={loupe.cx}
              y1={loupe.cy - loupe.R}
              x2={loupe.cx}
              y2={loupe.cy + loupe.R}
              stroke={activeColor}
              strokeWidth={stroke}
            />
            <circle
              cx={loupe.cx}
              cy={loupe.cy}
              r={loupe.R}
              fill="none"
              stroke={activeColor}
              strokeWidth={stroke * 1.5}
            />
          </g>
        )}
      </svg>
    );
  };

  // =======================================================================
  return (
    <div className="w-full">
      <StepIndicator step={step} />

      {step === "capture" && (
        <div className="mt-6 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3">
            <div className="mb-3 flex gap-2">
              <ModeButton
                active={inputMode === "camera"}
                onClick={() => setInputMode("camera")}
              >
                Live camera
              </ModeButton>
              <ModeButton
                active={inputMode === "upload"}
                onClick={() => setInputMode("upload")}
              >
                Upload photo
              </ModeButton>
            </div>

            {inputMode === "camera" ? (
              <div className="relative overflow-hidden rounded-xl bg-black">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="aspect-[4/3] w-full object-cover"
                />
                {/* Framing guide */}
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="m-6 flex-1 rounded-lg border-2 border-dashed border-lime-400/60" style={{ aspectRatio: "297 / 210", maxHeight: "70%" }} />
                </div>
                {cameraError && (
                  <div className="absolute inset-0 flex items-center justify-center bg-slate-950/80 p-6 text-center text-sm text-slate-300">
                    {cameraError}
                    <br />
                    Use “Upload photo” instead.
                  </div>
                )}
                <button
                  onClick={capturePhoto}
                  disabled={!!cameraError}
                  className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-lime-400 px-8 py-3 font-semibold text-slate-950 shadow-lg transition hover:bg-lime-300 disabled:opacity-40"
                >
                  Capture
                </button>
              </div>
            ) : (
              <label className="flex aspect-[4/3] w-full cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-slate-700 bg-slate-950/40 text-slate-400 transition hover:border-lime-400/60 hover:text-slate-200">
                <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <path d="M12 16V4m0 0L8 8m4-4 4 4" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" strokeLinecap="round" />
                </svg>
                <span className="text-sm font-medium">Tap to upload a photo</span>
                <input type="file" accept="image/*" className="hidden" onChange={onFile} />
              </label>
            )}
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-lime-400">
              How to get an accurate scan
            </h3>
            <ol className="mt-4 space-y-3 text-sm text-slate-300">
              <Tip n={1}>
                Put a <b>{reference.short}</b> flat on a hard floor.
              </Tip>
              <Tip n={2}>
                Place your <b>bare foot</b> flat on the floor right next to it, in
                the same flat plane.
              </Tip>
              <Tip n={3}>
                Hold the camera roughly <b>above</b> the foot so both the whole
                foot and the whole reference are in frame.
              </Tip>
              <Tip n={4}>
                Keep the reference <b>fully visible</b> and as large in the frame as
                you can.
              </Tip>
            </ol>

            <div className="mt-5">
              <label className="mb-2 block text-xs font-medium uppercase tracking-wide text-slate-400">
                Reference object
              </label>
              <select
                value={reference.key}
                onChange={(e) =>
                  setReference(
                    REFERENCES.find((r) => r.key === e.target.value) ?? REFERENCES[0],
                  )
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-200 outline-none focus:border-lime-400"
              >
                {REFERENCES.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.label}
                  </option>
                ))}
              </select>
              <p className="mt-2 text-xs text-slate-500">
                Perspective is corrected mathematically from the reference’s four
                corners, so the camera does not need to be perfectly overhead.
              </p>
            </div>
          </div>
        </div>
      )}

      {step !== "capture" && imageSrc && (
        <div className="mt-6 grid gap-6 lg:grid-cols-[1.5fr_1fr]">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3">
            {renderOverlay()}
          </div>

          <div className="flex flex-col gap-4">
            {step === "calibrate" && (
              <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
                <h3 className="text-sm font-semibold uppercase tracking-wide text-lime-400">
                  Step 1 · Align the reference
                </h3>
                <p className="mt-3 text-sm text-slate-300">
                  Drag the four <span className="text-lime-400 font-semibold">green</span>{" "}
                  corners onto the corners of your <b>{reference.short}</b>. Go around
                  in order (any starting corner) — a magnifier appears while you drag
                  for pixel-precise placement.
                </p>
                {quality && (
                  <div className="mt-4 rounded-lg bg-slate-950/60 p-3 text-xs text-slate-400">
                    <div className="flex justify-between">
                      <span>Resolution</span>
                      <span className="text-slate-200">
                        {quality.mmpp.toFixed(2)} mm / pixel
                      </span>
                    </div>
                    <div className="mt-1 flex justify-between">
                      <span>Reference in frame</span>
                      <span className="text-slate-200">
                        {(quality.areaFrac * 100).toFixed(0)}%
                      </span>
                    </div>
                    <div className="mt-1 flex justify-between">
                      <span>Expected accuracy</span>
                      <RatingBadge rating={quality.rating} />
                    </div>
                  </div>
                )}
                {!calibration && (
                  <p className="mt-3 rounded-lg bg-red-500/10 p-3 text-xs text-red-300">
                    The four corners must form a proper (non-crossed) quadrilateral.
                  </p>
                )}
                <div className="mt-5 flex gap-3">
                  <button
                    onClick={() => setStep("measure")}
                    disabled={!calibration}
                    className="flex-1 rounded-lg bg-lime-400 px-4 py-2.5 font-semibold text-slate-950 transition hover:bg-lime-300 disabled:opacity-40"
                  >
                    Next: measure foot
                  </button>
                  <button
                    onClick={reset}
                    className="rounded-lg border border-slate-700 px-4 py-2.5 text-sm text-slate-300 transition hover:bg-slate-800"
                  >
                    Retake
                  </button>
                </div>
              </div>
            )}

            {step === "measure" && sizes && (
              <>
                <div className="rounded-2xl border border-orange-500/30 bg-slate-900/60 p-5">
                  <h3 className="text-sm font-semibold uppercase tracking-wide text-orange-400">
                    Step 2 · Mark heel &amp; toe
                  </h3>
                  <p className="mt-3 text-sm text-slate-300">
                    Drag the two{" "}
                    <span className="font-semibold text-orange-400">orange</span> markers
                    to the back of the heel and the tip of the longest toe.
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-800 bg-gradient-to-b from-slate-900 to-slate-950 p-6 text-center">
                  <div className="text-xs font-medium uppercase tracking-widest text-slate-400">
                    Foot length
                  </div>
                  <div className="mt-1 text-5xl font-bold tabular-nums text-white">
                    {sizes.footLengthMm.toFixed(1)}
                    <span className="ml-1 text-2xl font-medium text-slate-400">mm</span>
                  </div>
                  <div className="text-sm text-slate-400">
                    {sizes.footLengthCm.toFixed(1)} cm
                  </div>

                  <div className="my-5 h-px bg-slate-800" />

                  <div className="text-xs font-medium uppercase tracking-widest text-lime-400">
                    Recommended cycling shoe (EU)
                  </div>
                  <div className="mt-1 text-6xl font-black tabular-nums text-lime-400">
                    {sizes.eu}
                  </div>

                  <div className="mt-6 grid grid-cols-3 gap-2 text-center">
                    <SizePill label="UK" value={sizes.ukMen} />
                    <SizePill label="US (M)" value={sizes.usMen} />
                    <SizePill label="US (W)" value={sizes.usWomen} />
                  </div>

                  <p className="mt-5 text-left text-xs leading-relaxed text-slate-500">
                    Cycling brands (Shimano, Sidi, Fizik, Specialized, Giro) use EU
                    sizing. Measure both feet and use the larger. If between sizes, or
                    for winter/thick socks, size up ½.
                  </p>
                </div>

                <div className="flex gap-3">
                  <button
                    onClick={() => setStep("calibrate")}
                    className="flex-1 rounded-lg border border-slate-700 px-4 py-2.5 text-sm text-slate-300 transition hover:bg-slate-800"
                  >
                    ← Re-align
                  </button>
                  <button
                    onClick={reset}
                    className="flex-1 rounded-lg bg-lime-400 px-4 py-2.5 font-semibold text-slate-950 transition hover:bg-lime-300"
                  >
                    New scan
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---- Small presentational helpers --------------------------------------

function StepIndicator({ step }: { step: Step }) {
  const steps: { key: Step; label: string }[] = [
    { key: "capture", label: "Capture" },
    { key: "calibrate", label: "Align reference" },
    { key: "measure", label: "Measure" },
  ];
  const idx = steps.findIndex((s) => s.key === step);
  return (
    <div className="flex items-center gap-2 text-sm">
      {steps.map((s, i) => (
        <div key={s.key} className="flex items-center gap-2">
          <div
            className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${
              i <= idx ? "bg-lime-400 text-slate-950" : "bg-slate-800 text-slate-500"
            }`}
          >
            {i + 1}
          </div>
          <span className={i <= idx ? "text-slate-200" : "text-slate-500"}>
            {s.label}
          </span>
          {i < steps.length - 1 && <div className="mx-1 h-px w-6 bg-slate-700" />}
        </div>
      ))}
    </div>
  );
}

function ModeButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
        active
          ? "bg-lime-400 text-slate-950"
          : "bg-slate-800 text-slate-300 hover:bg-slate-700"
      }`}
    >
      {children}
    </button>
  );
}

function Tip({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full bg-lime-400/20 text-xs font-bold text-lime-400">
        {n}
      </span>
      <span>{children}</span>
    </li>
  );
}

function RatingBadge({ rating }: { rating: string }) {
  const color =
    rating === "Excellent"
      ? "text-lime-400"
      : rating === "Good"
        ? "text-emerald-400"
        : rating === "Fair"
          ? "text-amber-400"
          : "text-red-400";
  return <span className={`font-semibold ${color}`}>{rating}</span>;
}

function SizePill({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-slate-800/70 py-2">
      <div className="text-[10px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className="text-lg font-bold tabular-nums text-slate-100">{value}</div>
    </div>
  );
}
